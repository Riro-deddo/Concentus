import AppKit
import Darwin
import WebKit

// The launcher is a local document, never a website tab or pop-up. Its
// content controller must not retain the pane through the message handler.
@MainActor
private final class HomeMessages: NSObject, WKScriptMessageHandler {
    let receive: (WKScriptMessage) -> Void
    init(_ receive: @escaping (WKScriptMessage) -> Void) { self.receive = receive }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        receive(message)
    }
}

// Website tabs have their own data store and never receive the desktop
// credential, workspace messages or the launcher's content controller.
@MainActor
final class BrowserPane: NSView, WKNavigationDelegate, WKUIDelegate {
    private final class Page {
        let view: WKWebView
        let tab: NSButton
        let close: NSButton
        let item: NSStackView
        var observers: [NSKeyValueObservation] = []
        var preview: URL?
        var homeKey: String?

        @MainActor init(view: WKWebView, tab: NSButton, close: NSButton) {
            self.view = view
            self.tab = tab
            self.close = close
            item = NSStackView(views: [tab, close])
            item.spacing = 4
            item.edgeInsets = NSEdgeInsets(top: 0, left: 9, bottom: 0, right: 5)
            item.wantsLayer = true
            item.layer?.cornerRadius = 7
            item.heightAnchor.constraint(equalToConstant: 28).isActive = true
        }
    }

    var onHide: (() -> Void)?
    var onEnter: (() -> Void)?
    var onQuote: ((String, String) -> Void)?
    var onHome: ((String, String, String) -> Void)?
    var onFiles: ((String, @escaping (String, [String], Bool) -> Void) -> Void)?
    private let servicePort: Int
    private func translate(_ zh: String, _ en: String) -> String { english ? en : zh }
    private let tabs = NSStackView()
    private let content = NSView()
    private let header = NSView()
    private let bar = NSStackView()
    private var linePosition: NSLayoutConstraint!
    private let blank = NSView()
    private var launcher: WKWebView?
    private var homeReady = false
    private var english = false
    private var fileRequest: UUID?
    // Match the launcher's one active file list, including its owner and revision.
    private var listing: (key: String, revision: String, paths: Set<String>)?
    private let hint = NSTextField(labelWithString: "")
    private let address = NSTextField()
    private let notice = NSTextField(labelWithString: "")
    private var noticeTimer: Timer?
    private var back: NSButton!
    private var forward: NSButton!
    private var reload: NSButton!
    private var quote: NSButton!
    private var list: NSButton!
    private var add: NSButton!
    private var hide: NSButton!
    private var pages: [Page] = []
    private weak var current: WKWebView?

    init(english: Bool, servicePort: Int) {
        self.servicePort = servicePort
        self.english = english
        super.init(frame: .zero)
        back = button("chevron.left", #selector(goBack))
        forward = button("chevron.right", #selector(goForward))
        reload = button("arrow.clockwise", #selector(reloadPage))
        quote = button("text.quote", #selector(quoteSelection))
        list = button("chevron.down", #selector(showTabs))
        hide = button("sidebar.right", #selector(hidePane))
        add = button("plus", #selector(newTab))
        localize()
        address.lineBreakMode = .byTruncatingTail
        address.usesSingleLineMode = true
        address.bezelStyle = .roundedBezel
        address.controlSize = .large
        address.font = .systemFont(ofSize: 13)
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        address.cell?.sendsActionOnEndEditing = false
        address.target = self
        address.action = #selector(submit)
        tabs.spacing = 4
        tabs.setClippingResistancePriority(.defaultLow, for: .horizontal)
        let spacer = NSView()
        spacer.setContentHuggingPriority(.init(rawValue: 1), for: .horizontal)
        let strip = NSStackView(views: [tabs, add, spacer, list, hide])
        let controls: [NSView] = [back, forward, reload, address, quote]
        for control in controls { bar.addArrangedSubview(control) }
        let line = NSBox()
        line.boxType = .separator
        linePosition = line.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 46)
        let globe = NSImageView(image: NSImage(systemSymbolName: "globe", accessibilityDescription: nil) ?? NSImage())
        globe.symbolConfiguration = .init(pointSize: 38, weight: .light)
        globe.contentTintColor = .quaternaryLabelColor
        hint.textColor = .secondaryLabelColor
        let prompt = NSStackView(views: [globe, hint])
        prompt.orientation = .vertical
        prompt.spacing = 14
        prompt.translatesAutoresizingMaskIntoConstraints = false
        blank.addSubview(prompt)
        blank.autoresizingMask = [.width, .height]
        content.addSubview(blank)
        notice.isHidden = true
        notice.translatesAutoresizingMaskIntoConstraints = false
        notice.alignment = .center
        notice.maximumNumberOfLines = 0
        notice.lineBreakMode = .byWordWrapping
        notice.font = .systemFont(ofSize: 12, weight: .medium)
        notice.drawsBackground = true
        notice.backgroundColor = .controlBackgroundColor
        content.addSubview(notice)
        for area in [self, header, blank] { area.wantsLayer = true }
        for row in [strip, bar] {
            row.spacing = 4
            row.edgeInsets = NSEdgeInsets(top: 0, left: 8, bottom: 0, right: 8)
        }
        for item in [header, strip, bar, line, content] {
            item.translatesAutoresizingMaskIntoConstraints = false
            addSubview(item)
            item.leadingAnchor.constraint(equalTo: leadingAnchor).isActive = true
        }
        NSLayoutConstraint.activate([
            strip.trailingAnchor.constraint(equalTo: trailingAnchor),
            header.trailingAnchor.constraint(equalTo: trailingAnchor),
            header.topAnchor.constraint(equalTo: topAnchor),
            header.heightAnchor.constraint(equalToConstant: 42),
            strip.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            strip.heightAnchor.constraint(equalToConstant: 30),
            bar.trailingAnchor.constraint(equalTo: trailingAnchor),
            bar.topAnchor.constraint(equalTo: header.bottomAnchor),
            bar.heightAnchor.constraint(equalToConstant: 46),
            line.trailingAnchor.constraint(equalTo: trailingAnchor),
            linePosition,
            line.heightAnchor.constraint(equalToConstant: 1),
            prompt.centerXAnchor.constraint(equalTo: blank.centerXAnchor),
            prompt.centerYAnchor.constraint(equalTo: blank.centerYAnchor, constant: -40),
            notice.topAnchor.constraint(equalTo: content.topAnchor, constant: 8),
            notice.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            notice.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, constant: -16),
            content.trailingAnchor.constraint(equalTo: trailingAnchor),
            content.topAnchor.constraint(equalTo: line.bottomAnchor),
            content.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
        refresh()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    var isEmpty: Bool { pages.isEmpty }

    private var homeKey: String? {
        pages.first(where: { $0.view === current })?.homeKey
    }

    // Only a user-created blank tab gets a launcher. An about:blank opened
    // by a site can retain its opener and must never acquire this capability.
    private func prepareHome() {
        guard launcher == nil,
              let file = Bundle.main.resourceURL?.appendingPathComponent("app/dist/browser-home.html"),
              let html = try? String(contentsOf: file, encoding: .utf8) else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(HomeMessages { [weak self] in self?.receiveHome($0) }, name: "home")
        let web = WKWebView(frame: blank.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isHidden = true
        launcher = web
        blank.addSubview(web)
        web.loadHTMLString(html, baseURL: nil)
    }

    private func discardHome() {
        launcher?.configuration.userContentController.removeScriptMessageHandler(forName: "home")
        launcher?.navigationDelegate = nil
        launcher?.uiDelegate = nil
        launcher?.removeFromSuperview()
        launcher = nil
        homeReady = false
        fileRequest = nil
        listing = nil
    }

    private func leaveHome(_ page: Page) {
        guard let key = page.homeKey else { return }
        page.homeKey = nil
        if current === page.view { fileRequest = nil }
        if listing?.key == key { listing = nil }
        launcher?.callAsyncJavaScript("window.homeDrop?.(key)", arguments: ["key": key],
                                      in: nil, in: .page, completionHandler: nil)
    }

    func syncHome(english: Bool, focus: Bool = false) {
        if self.english != english {
            self.english = english
            localize()
            refresh()
        }
        guard !isHidden, homeReady, let web = launcher, let key = homeKey else { return }
        let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        if focus { window?.makeFirstResponder(web) }
        web.callAsyncJavaScript("window.homeSetup({dark, en, key, focus})",
                                arguments: ["dark": dark, "en": english, "key": key, "focus": focus],
                                in: nil, in: .page, completionHandler: nil)
    }

    private func receiveHome(_ message: WKScriptMessage) {
        guard let web = launcher, message.webView === web, message.frameInfo.isMainFrame,
              let raw = message.body as? String, raw.utf8.count <= 32768,
              let body = try? JSONDecoder().decode([String: String].self, from: Data(raw.utf8)),
              let action = body["action"] else { return }
        if action == "ready" {
            guard !homeReady else { return }
            homeReady = true
            refresh()
            syncHome(english: english, focus: true)
            return
        }
        guard !isHidden, !web.isHidden, let key = homeKey, body["key"] == key else { return }
        let value = body["value"] ?? ""
        let revision = body["revision"] ?? ""
        guard revision.utf16.count <= 80, value.utf16.count <= 4096,
              value.rangeOfCharacter(from: .controlCharacters) == nil else { return }
        switch action {
        case "navigate":
            submitAddress(value)
        case "files":
            let request = UUID()
            fileRequest = request
            // The page can still hold a revision after switching tabs. Only
            // negotiate an incremental response if we can validate that list.
            let known = listing?.key == key && listing?.revision == revision ? revision : ""
            onFiles?(known) { [weak self, weak web] stamp, names, truncated in
                guard let self, let web, self.launcher === web, !self.isHidden,
                      self.fileRequest == request, self.homeKey == key,
                      (stamp != revision || known != revision), stamp.utf16.count <= 80 else { return }
                let paths = names.prefix(500).filter { path in
                    !path.isEmpty && path.utf16.count <= 240 && !path.hasPrefix("/") &&
                    !path.contains("\\") && !path.contains(":") && !path.split(separator: "/").contains("..")
                }
                self.listing = (key, stamp, Set(paths))
                web.callAsyncJavaScript("window.homeFiles({revision, paths, truncated}, key)",
                                        arguments: ["revision": stamp, "paths": paths, "truncated": truncated, "key": key],
                                        in: nil, in: .page, completionHandler: nil)
            }
        case "chat", "workspace", "search": onHome?(action, value, "")
        case "file", "matches":
            guard let listing, listing.key == key, !revision.isEmpty, listing.revision == revision,
                  !value.isEmpty, action == "matches" || listing.paths.contains(value) else { return }
            onHome?(action, value, revision)
        default: break
        }
    }

    private func showNotice(_ message: String) {
        noticeTimer?.invalidate()
        notice.stringValue = "  " + message + "  "
        notice.isHidden = false
        noticeTimer = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.notice.isHidden = true }
        }
    }

    private func button(_ symbol: String, _ action: Selector) -> NSButton {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage()
        let button = NSButton(image: image, target: self, action: action)
        button.isBordered = false
        button.contentTintColor = .secondaryLabelColor
        let size: CGFloat = symbol == "xmark" ? 18 : 28
        if symbol == "xmark" { button.symbolConfiguration = .init(pointSize: 9, weight: .semibold) }
        button.widthAnchor.constraint(equalToConstant: size).isActive = true
        button.heightAnchor.constraint(equalToConstant: size).isActive = true
        return button
    }

    private func describe(_ button: NSButton, _ label: String) {
        guard button.toolTip != label else { return }
        button.toolTip = label
        button.setAccessibilityLabel(label)
    }

    private func localize() {
        describe(back, translate("后退", "Back"))
        describe(forward, translate("前进", "Forward"))
        describe(quote, translate("引用选中文字", "Quote selection"))
        describe(hide, translate("收起浏览器，保留标签页", "Hide browser and keep tabs"))
        describe(add, translate("新标签页", "New tab"))
        address.placeholderString = translate("搜索或输入网址", "Search or enter address")
        address.setAccessibilityLabel(address.placeholderString)
        notice.isHidden = true
        for page in pages { describe(page.close, translate("关闭标签页", "Close tab")) }
    }

    private static func isLocal(_ host: String) -> Bool {
        let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[] ."))
        if name == "localhost" || name.hasSuffix(".localhost") || name.hasPrefix("127.") ||
            name == "::1" || name == "::" || name.hasPrefix("::ffff:") { return true }
        // WebKit also understands abbreviated and numeric IPv4 loopback aliases.
        var ipv4 = in_addr()
        if inet_aton(name, &ipv4) != 0 {
            let first = UInt32(bigEndian: ipv4.s_addr) >> 24
            return first == 0 || first == 127
        }
        return false
    }

    // Links from pages, pop-ups and the workspace cannot start a local preview.
    static func allowed(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" { return true }
        if url.absoluteString.hasPrefix("blob:https://") {
            guard let origin = URL(string: String(url.absoluteString.dropFirst(5))) else { return false }
            return allowed(origin)
        }
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.user == nil, url.password == nil,
              let host = url.host, !host.isEmpty else { return false }
        return !isLocal(host)
    }

    private func resolve(_ value: String) -> URL? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        // Never send a pasted file path or unsupported URI to a search engine.
        guard !text.isEmpty, !text.hasPrefix("/"), !text.hasPrefix("~/"), !text.hasPrefix("./"),
              !text.hasPrefix("../"), !text.contains("\\") else { return nil }
        let lower = text.lowercased()
        let bare = lower.hasPrefix("localhost:") || lower.hasPrefix("127.0.0.1:")
        if bare || lower.hasPrefix("http://") || lower.hasPrefix("https://") {
            guard let url = URL(string: bare ? "http://" + text : text), let host = url.host else { return nil }
            if Self.allowed(url) { return bare ? nil : url }
            guard ["127.0.0.1", "localhost"].contains(host.lowercased()),
                  url.user == nil, url.password == nil, let port = url.port,
                  (1...65535).contains(port), port != servicePort else { return nil }
            return url
        }
        // Don't send malformed local addresses, including their paths, to search.
        if lower.hasPrefix("localhost") || lower.hasPrefix("127.") || lower.hasPrefix("[::") ||
            lower.hasPrefix("::") { return nil }
        if text.contains("://") || lower.hasPrefix("javascript:") || lower.hasPrefix("data:") ||
            lower.hasPrefix("file:") || lower.range(of: "^[a-z][a-z0-9+.-]*:(?![0-9])", options: .regularExpression) != nil { return nil }
        if !text.contains(" "), let dot = text.firstIndex(of: "."), dot != text.startIndex,
           let url = URL(string: "https://" + text) { return Self.allowed(url) ? url : nil }
        var search = URLComponents(string: "https://www.google.com/search")
        search?.queryItems = [URLQueryItem(name: "q", value: text)]
        return search?.url
    }

    private static func sameOrigin(_ url: URL, _ preview: URL?) -> Bool {
        guard let preview = preview, url.user == nil, url.password == nil, url.scheme == preview.scheme,
              url.host?.lowercased() == preview.host?.lowercased() else { return false }
        return (url.port ?? (url.scheme == "https" ? 443 : 80)) == preview.port
    }

    private func permitted(_ url: URL, in view: WKWebView) -> Bool {
        Self.allowed(url) || Self.sameOrigin(url, pages.first(where: { $0.view === view })?.preview)
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        paint()
        syncHome(english: english)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    override func mouseEntered(with event: NSEvent) { onEnter?() }

    // Layer colors do not follow the appearance on their own.
    private func paint() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let paper = NSColor.textBackgroundColor
            layer?.backgroundColor = paper.cgColor
            blank.layer?.backgroundColor = paper.cgColor
            header.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
            for page in pages {
                page.item.layer?.backgroundColor = page.view === current ? paper.cgColor : NSColor.clear.cgColor
            }
        }
    }

    func open(_ url: URL?) {
        if let url = url, !Self.allowed(url) { return }
        // Fill an unused tab first. Otherwise keep pages that may still be answering.
        if let url = url, let view = current, view.url == nil, !view.isLoading,
           let page = pages.first(where: { $0.view === view }), page.homeKey != nil {
            leaveHome(page)
            view.load(URLRequest(url: url))
            return
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "6D0C9B1E-3B53-4B62-9A0C-5E7D2B6C41F8")!)
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        if url == nil { prepareHome() }
        let view = create(configuration, fresh: url == nil)
        if let url = url { view.load(URLRequest(url: url)) }
    }

    private func create(_ configuration: WKWebViewConfiguration, fresh: Bool = false) -> WKWebView {
        let view = WKWebView(frame: content.bounds, configuration: configuration)
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        let tab = NSButton(title: translate("新标签页", "New tab"), target: self, action: #selector(selectTab(_:)))
        tab.isBordered = false
        tab.alignment = .left
        tab.font = .systemFont(ofSize: 12)
        tab.image = NSImage(systemSymbolName: "globe", accessibilityDescription: nil)
        tab.imagePosition = .imageLeading
        tab.imageHugsTitle = true
        tab.lineBreakMode = .byTruncatingTail
        tab.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tab.widthAnchor.constraint(lessThanOrEqualToConstant: 160).isActive = true
        let page = Page(view: view, tab: tab, close: button("xmark", #selector(closeTab(_:))))
        describe(page.close, translate("关闭标签页", "Close tab"))
        if fresh { page.homeKey = UUID().uuidString }
        // WebKit delivers these changes on the main thread.
        let update: @Sendable () -> Void = { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
        page.observers = [
            view.observe(\.title) { _, _ in update() },
            view.observe(\.url) { _, _ in update() },
            view.observe(\.canGoBack) { _, _ in update() },
            view.observe(\.canGoForward) { _, _ in update() },
            view.observe(\.isLoading) { _, _ in update() }
        ]
        pages.append(page)
        tabs.addArrangedSubview(page.item)
        content.addSubview(view, positioned: .below, relativeTo: blank)
        select(view)
        return view
    }

    private func select(_ view: WKWebView) {
        fileRequest = nil
        // A website does not change the launcher's selected home key.
        // Keep its validated paths for a same-key return or a repeated click.
        if let key = pages.first(where: { $0.view === view })?.homeKey, key != listing?.key { listing = nil }
        current = view
        notice.isHidden = true
        for page in pages { page.view.isHidden = page.view !== view }
        // A focused address belongs to the tab that was just left.
        if address.currentEditor() != nil { window?.makeFirstResponder(nil) }
        refresh()
        if homeReady && homeKey != nil { syncHome(english: english, focus: true) }
        else { window?.makeFirstResponder(view.url == nil ? address : view) }
    }

    private func remove(_ view: WKWebView) {
        guard let index = pages.firstIndex(where: { $0.view === view }) else { return }
        let page = pages.remove(at: index)
        leaveHome(page)
        page.observers.forEach { $0.invalidate() }
        page.item.removeFromSuperview()
        view.stopLoading()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.removeFromSuperview()
        guard current == nil || current === view else { arrangeTabs(); return }
        if pages.isEmpty {
            current = nil
            refresh()
            onHide?()
        } else { select(pages[min(index, pages.count - 1)].view) }
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        arrangeTabs()
    }

    private func arrangeTabs() {
        guard let selected = pages.firstIndex(where: { $0.view === current }) else { return }
        arrangeTabs(width: bounds.width, selected: selected)
    }

    private func arrangeTabs(width: CGFloat, selected: Int) {
        back.isHidden = width < 244
        forward.isHidden = width < 244
        let capacity = max(1, Int((width - 122) / 98))
        let first = max(0, min(pages.count - capacity, selected - capacity / 2))
        for (index, page) in pages.enumerated() {
            page.item.isHidden = index < first || index >= first + capacity
        }
        let navigation = back.isHidden && !bar.isHidden
        list.isHidden = !navigation && pages.count <= capacity
        describe(list, navigation ? translate("标签页与导航", "Tabs and navigation") : translate("所有标签页", "All tabs"))
    }

    private func tabMenu() -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        if back.isHidden && !bar.isHidden {
            let actions: [NSButton] = [back, forward]
            for control in actions {
                let item = menu.addItem(withTitle: control.toolTip ?? "", action: control.action, keyEquivalent: "")
                item.target = self
                item.isEnabled = control.isEnabled
            }
            menu.addItem(.separator())
        }
        for (index, page) in pages.enumerated() {
            let item = menu.addItem(withTitle: String(page.tab.title.prefix(72)), action: #selector(choose(_:)), keyEquivalent: "")
            item.target = self
            item.tag = index
            if page.view === current { item.state = .on }
        }
        return menu
    }

    @objc private func showTabs() {
        tabMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: list.bounds.minY), in: list)
    }

    @objc private func choose(_ item: NSMenuItem) {
        if pages.indices.contains(item.tag) { select(pages[item.tag].view) }
    }

    private func refresh() {
        for page in pages {
            let blank = page.view.url == nil || page.view.url?.absoluteString == "about:blank"
            let title = blank || page.view.title?.isEmpty != false ? translate("新标签页", "New tab") : page.view.title!
            page.tab.title = title
            page.tab.toolTip = title
            page.tab.contentTintColor = page.view === current ? .labelColor : .secondaryLabelColor
            page.tab.setAccessibilitySelected(page.view === current)
        }
        back.isEnabled = current?.canGoBack == true
        forward.isEnabled = current?.canGoForward == true
        let unused = current?.url == nil || current?.url?.absoluteString == "about:blank"
        let loading = current?.isLoading == true
        let label = loading ? translate("停止加载", "Stop loading") : translate("刷新", "Reload")
        reload.image = NSImage(systemSymbolName: loading ? "xmark" : "arrow.clockwise", accessibilityDescription: label)
        reload.setAccessibilityLabel(label)
        reload.toolTip = label
        reload.isEnabled = loading || !unused
        quote.isEnabled = current?.url?.host != nil && !loading
        blank.isHidden = !unused
        blank.frame = content.bounds
        let showingHome = unused && homeReady && homeKey != nil
        launcher?.isHidden = !showingHome
        bar.isHidden = showingHome
        arrangeTabs()
        linePosition.constant = showingHome ? 0 : 46
        hint.stringValue = current?.isLoading == true ? translate("正在打开…", "Opening…")
            : translate("在上方搜索或输入网址", "Search or enter an address above")
        paint()
        if address.currentEditor() == nil {
            let value = current?.url?.absoluteString ?? ""
            address.stringValue = value == "about:blank" ? "" : value
        }
    }

    func shutdown() {
        noticeTimer?.invalidate()
        onHide = nil
        onQuote = nil
        onHome = nil
        onFiles = nil
        discardHome()
        for page in pages { remove(page.view) }
    }

    // Don't intercept workspace shortcuts. The address field's editor belongs
    // to the window and may not be a descendant of the pane.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if !isHidden, let focus = window?.firstResponder as? NSView,
           (focus.isDescendant(of: self) || focus === address.currentEditor()),
           event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command {
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "l":
                if let web = launcher, !web.isHidden, homeKey != nil {
                    window?.makeFirstResponder(web)
                    web.evaluateJavaScript("window.homeFocus()", completionHandler: nil)
                } else { address.selectText(nil) }
            case "t": newTab()
            case "w": if let view = current { remove(view) }
            case "r": current?.reload()
            default: return super.performKeyEquivalent(with: event)
            }
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    @objc private func hidePane() { onHide?() }
    @objc private func goBack() { current?.goBack() }
    @objc private func goForward() { current?.goForward() }
    @objc private func reloadPage() {
        if current?.isLoading == true { current?.stopLoading() }
        else { current?.reload() }
    }
    @objc private func newTab() { open(nil) }
    @objc private func selectTab(_ sender: NSButton) {
        if let page = pages.first(where: { $0.tab === sender }) { select(page.view) }
    }
    @objc private func closeTab(_ sender: NSButton) {
        if let page = pages.first(where: { $0.close === sender }) { remove(page.view) }
    }

    // Isolated world: the page cannot supply a replacement getSelection or
    // call into the workspace. Read only after a native button click.
    @objc private func quoteSelection() {
        guard let view = current, !view.isLoading, let url = view.url,
              let host = url.host, permitted(url, in: view) else { return }
        let script = """
        const s = window.getSelection()
        if (!s || s.isCollapsed || s.rangeCount !== 1) return ''
        const blocked = 'input, textarea, select, [contenteditable], [role="textbox"]'
        const editable = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest(blocked)
        if (editable(document.activeElement) || editable(s.anchorNode) || editable(s.focusNode)) return ''
        const text = s.toString().trim()
        if (text.length > 4000) return false
        if (s.getRangeAt(0).cloneContents().querySelector(blocked)) return ''
        return text
        """
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .defaultClient) { [weak self, weak view] result in
            guard let self = self, !self.isHidden, let view = view, self.current === view,
                  view.url == url, !view.isLoading else { return }
            if case let .success(value) = result, value is Bool {
                self.showNotice(self.translate("请选取不超过 4000 个字符。", "Select up to 4,000 characters."))
            } else if case let .success(value) = result, let text = value as? String, !text.isEmpty, text.utf16.count <= 4000 {
                self.onQuote?(host, text)
            } else {
                self.showNotice(self.translate("请先选中网页正文。", "Select text outside a form first."))
            }
        }
    }

    @objc private func submit() {
        submitAddress(address.stringValue)
    }

    private func submitAddress(_ text: String) {
        guard let url = resolve(text), var view = current else {
            let zh = "地址不可用。预览请输入 localhost:端口。"
            let en = "Invalid address. For previews use localhost:port."
            if let web = launcher, !web.isHidden, let key = homeKey {
                web.callAsyncJavaScript("window.homeError(message, key)", arguments: ["message": english ? en : zh, "key": key],
                                        in: nil, in: .page, completionHandler: nil)
            } else { showNotice(translate(zh, en)) }
            return
        }
        if !Self.allowed(url) {
            // Never arm a remote page for local navigation, even briefly.
            if homeKey == nil || view.url != nil || view.isLoading {
                open(nil)
                guard let fresh = current else { return }
                view = fresh
            }
            pages.first(where: { $0.view === view })?.preview = url
        }
        notice.isHidden = true
        if let page = pages.first(where: { $0.view === view }) { leaveHome(page) }
        window?.makeFirstResponder(view)
        view.load(URLRequest(url: url))
    }

    // loadHTMLString has no base URL. Depending on WebKit's load phase
    // the in-memory document can be identified by either of these URLs.
    private func initialHomeURL(_ url: URL?) -> Bool {
        !homeReady && (url?.absoluteString == "about:blank" || url?.scheme == "applewebdata")
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if webView === launcher {
            // Only the initial, in-memory loadHTMLString document is allowed.
            let initial = action.navigationType == .other &&
                action.targetFrame?.isMainFrame == true && initialHomeURL(action.request.url)
            decisionHandler(initial ? .allow : .cancel)
            return
        }
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == false {
            let blocked = url.host.map(Self.isLocal) == true && !permitted(url, in: webView)
            decisionHandler(blocked ? .cancel : .allow)
            return
        }
        guard permitted(url, in: webView) else { decisionHandler(.cancel); return }
        if action.targetFrame != nil, Self.allowed(url) {
            pages.first(where: { $0.view === webView })?.preview = nil
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if webView === launcher {
            let initial = response.isForMainFrame && initialHomeURL(response.response.url)
            decisionHandler(initial ? .allow : .cancel)
            return
        }
        if response.isForMainFrame, let url = response.response.url {
            guard permitted(url, in: webView) else { decisionHandler(.cancel); return }
            if Self.allowed(url) { pages.first(where: { $0.view === webView })?.preview = nil }
        }
        if response.canShowMIMEType { decisionHandler(.allow); return }
        // Downloads continue in the default browser.
        decisionHandler(.cancel)
        if response.isForMainFrame, let url = response.response.url, Self.allowed(url), url.scheme != "blob" {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard webView !== launcher else { return nil }
        // Return the supplied configuration so sign-in pop-ups keep their opener.
        if let url = action.request.url, !url.absoluteString.isEmpty, !Self.allowed(url) { return nil }
        return create(configuration)
    }

    func webViewDidClose(_ webView: WKWebView) { remove(webView) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === launcher else { return }
        discardHome()
        refresh()
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let window = window else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        let local = webView === launcher
        let key = homeKey
        if local && (!frame.isMainFrame || isHidden || webView.isHidden || key == nil) {
            completionHandler(nil)
            return
        }
        panel.canChooseDirectories = !local && parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { [weak self] response in
            let valid = !local || (self?.launcher === webView && self?.homeKey == key && self?.isHidden == false)
            completionHandler(response == .OK && valid ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        ask(message, frame, cancel: false) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        ask(message, frame, cancel: true, done: completionHandler)
    }

    private func ask(_ message: String, _ frame: WKFrameInfo, cancel: Bool, done: @escaping (Bool) -> Void) {
        guard let window = window else { done(false); return }
        let alert = NSAlert()
        alert.messageText = frame.securityOrigin.host
        alert.informativeText = message
        alert.addButton(withTitle: translate("确认", "OK"))
        if cancel { alert.addButton(withTitle: translate("取消", "Cancel")) }
        alert.beginSheetModal(for: window) { done($0 == .alertFirstButtonReturn) }
    }

    // Only run in the disposable offline smoke profile, using the loopback
    // fixture from check.sh. The file lookup fixture never opens a user file.
    func verifySelection(_ port: Int, workspace: WKWebView) async throws {
        enum Failure: Error { case policy, startPage, reselect, preview, controls, selection, draft }
        func run(_ script: String, in web: WKWebView) async throws -> Bool {
            try await withCheckedThrowingContinuation { continuation in
                web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                    continuation.resume(with: result.map { $0 as? Bool == true })
                }
            }
        }
        guard let view = current, port != servicePort,
              resolve("localhost:\(servicePort)") == nil, resolve("127.0.0.1:bad") == nil,
              resolve("/Users/test/project.txt") == nil, resolve("file:///tmp/notes.txt") == nil,
              let addressURL = resolve("127.0.0.1:\(port)/preview?private=fixture"),
              !Self.allowed(addressURL), !permitted(addressURL, in: view) else { throw Failure.policy }
        for _ in 0..<100 {
            if homeReady { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard let web = launcher, homeReady, !web.isHidden, bar.isHidden,
              web !== view, web.configuration.userContentController !== view.configuration.userContentController
        else { throw Failure.startPage }
        syncHome(english: english, focus: true)
        guard try await run(recoveryCheck + "\nreturn installLauncherFixture()", in: workspace),
              try await run("window.homeFocus(); return true", in: web)
        else { throw Failure.startPage }
        for _ in 0..<80 {
            if listing?.revision == "first:list" { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        guard let page = pages.first(where: { $0.view === view }), listing?.revision == "first:list"
        else { throw Failure.reselect }
        // A repeated click and a return from a non-launcher tab keep the
        // same JS key. The real file click below must still reach the workspace.
        selectTab(page.tab)
        let transient = WKWebViewConfiguration()
        transient.websiteDataStore = .nonPersistent()
        let other = create(transient)
        selectTab(page.tab)
        remove(other)
        guard current === view, listing?.key == page.homeKey,
              try await run(recoveryCheck + "\nreturn await checkLauncher()", in: web),
              try await run(recoveryCheck + "\nreturn finishLauncherFixture()", in: workspace)
        else { throw Failure.reselect }
        let launch = """
        const query = document.querySelector('#query'), form = document.querySelector('#lookup')
        if (!query || !form || !document.querySelector('[data-action="chat"]') ||
            !document.querySelector('[data-action="workspace"]') || !document.querySelector('[data-action="open"]')) return false
        query.value = 'http://127.0.0.1:\(port)/preview?private=fixture'
        query.dispatchEvent(new Event('input', {bubbles:true}))
        form.requestSubmit()
        return true
        """
        guard try await run(launch, in: web) else { throw Failure.startPage }
        for _ in 0..<150 {
            if view.url == addressURL && !view.isLoading && view.title == "Preview" { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard view.url == addressURL, view.title == "Preview", !view.isLoading, quote.isEnabled,
              web.isHidden, !bar.isHidden, homeKey == nil,
              permitted(addressURL, in: view),
              !permitted(URL(string: "http://localhost:\(port)/")!, in: view) else { throw Failure.preview }
        let original = english
        for en in [true, false] {
            syncHome(english: en)
            arrangeTabs(width: 240, selected: 0)
            let menu = tabMenu()
            guard back.isHidden, forward.isHidden, !list.isHidden,
                  menu.items.count >= 2,
                  menu.items[0].title == (en ? "Back" : "后退"),
                  menu.items[1].title == (en ? "Forward" : "前进"),
                  menu.items[0].action == #selector(goBack), menu.items[1].action == #selector(goForward),
                  menu.items[0].isEnabled == view.canGoBack, menu.items[1].isEnabled == view.canGoForward,
                  quote.toolTip == (en ? "Quote selection" : "引用选中文字"),
                  page.close.toolTip == (en ? "Close tab" : "关闭标签页"),
                  address.placeholderString == (en ? "Search or enter address" : "搜索或输入网址")
            else { throw Failure.controls }
            arrangeTabs(width: 244, selected: 0)
            guard !back.isHidden, !forward.isHidden, list.isHidden else { throw Failure.controls }
        }
        syncHome(english: original)
        arrangeTabs()
        let select = """
        if (window.webkit?.messageHandlers?.home) return false
        const selection = getSelection()
        selection.selectAllChildren(document.querySelector('p'))
        return selection.toString() === 'Review spacing: <paper> & text.'
        """
        guard try await run(select, in: view) else { throw Failure.selection }
        quote.performClick(nil)
        let check = recoveryCheck + "\nreturn await checkPrivateQuote('Review spacing: <paper> & text.')"
        guard try await run(check, in: workspace) else { throw Failure.draft }
    }
}
