import AppKit
import WebKit

// A plain browser beside the workspace. It uses its own website data store and
// never receives the desktop credential or workspace messages.
@MainActor
final class BrowserPane: NSView, WKNavigationDelegate, WKUIDelegate {
    private final class Page {
        let view: WKWebView
        let tab: NSButton
        let close: NSButton
        let item: NSStackView
        var observers: [NSKeyValueObservation] = []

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

    var onEmpty: (() -> Void)?
    var onEnter: (() -> Void)?
    private let translate: (String, String) -> String
    private let tabs = NSStackView()
    private let content = NSView()
    private let header = NSView()
    private let blank = NSView()
    private let hint = NSTextField(labelWithString: "")
    private let address = NSTextField()
    private var back: NSButton!
    private var forward: NSButton!
    private var reload: NSButton!
    private var pages: [Page] = []
    private weak var current: WKWebView?

    init(translate: @escaping (String, String) -> String) {
        self.translate = translate
        super.init(frame: .zero)
        back = button("chevron.left", translate("后退", "Back"), #selector(goBack))
        forward = button("chevron.right", translate("前进", "Forward"), #selector(goForward))
        reload = button("arrow.clockwise", translate("刷新", "Reload"), #selector(reloadPage))
        let add = button("plus", translate("新标签页", "New tab"), #selector(newTab))
        address.placeholderString = translate("搜索或输入网址", "Search or enter address")
        address.setAccessibilityLabel(address.placeholderString)
        address.lineBreakMode = .byTruncatingTail
        address.usesSingleLineMode = true
        address.bezelStyle = .roundedBezel
        address.controlSize = .large
        address.font = .systemFont(ofSize: 13)
        address.cell?.sendsActionOnEndEditing = false
        address.target = self
        address.action = #selector(submit)
        tabs.spacing = 4
        tabs.setClippingResistancePriority(.defaultLow, for: .horizontal)
        let strip = NSStackView(views: [tabs, add])
        let bar = NSStackView(views: [back, forward, reload, address])
        let line = NSBox()
        line.boxType = .separator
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
            strip.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor),
            header.trailingAnchor.constraint(equalTo: trailingAnchor),
            header.topAnchor.constraint(equalTo: topAnchor),
            header.heightAnchor.constraint(equalToConstant: 42),
            strip.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            strip.heightAnchor.constraint(equalToConstant: 30),
            bar.trailingAnchor.constraint(equalTo: trailingAnchor),
            bar.topAnchor.constraint(equalTo: header.bottomAnchor),
            bar.heightAnchor.constraint(equalToConstant: 46),
            line.trailingAnchor.constraint(equalTo: trailingAnchor),
            line.topAnchor.constraint(equalTo: bar.bottomAnchor),
            line.heightAnchor.constraint(equalToConstant: 1),
            prompt.centerXAnchor.constraint(equalTo: blank.centerXAnchor),
            prompt.centerYAnchor.constraint(equalTo: blank.centerYAnchor, constant: -40),
            content.trailingAnchor.constraint(equalTo: trailingAnchor),
            content.topAnchor.constraint(equalTo: line.bottomAnchor),
            content.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
        refresh()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    var isEmpty: Bool { pages.isEmpty }

    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage()
        let button = NSButton(image: image, target: self, action: action)
        button.isBordered = false
        button.contentTintColor = .secondaryLabelColor
        let size: CGFloat = symbol == "xmark" ? 18 : 28
        if symbol == "xmark" { button.symbolConfiguration = .init(pointSize: 9, weight: .semibold) }
        button.widthAnchor.constraint(equalToConstant: size).isActive = true
        button.heightAnchor.constraint(equalToConstant: size).isActive = true
        button.toolTip = label
        button.setAccessibilityLabel(label)
        return button
    }

    // Match the workspace's external link policy. Local services stay out of reach.
    static func allowed(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" || url.absoluteString.hasPrefix("blob:https://") { return true }
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.user == nil, url.password == nil,
              let host = url.host?.lowercased() else { return false }
        return !host.hasPrefix("127.") && !["localhost", "::1", "[::1]"].contains(host)
    }

    static func resolve(_ value: String) -> URL? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if text.contains("://") { return URL(string: text).flatMap { allowed($0) ? $0 : nil } }
        if !text.contains(" "), let dot = text.firstIndex(of: "."), dot != text.startIndex,
           let url = URL(string: "https://" + text) { return allowed(url) ? url : nil }
        var search = URLComponents(string: "https://www.google.com/search")
        search?.queryItems = [URLQueryItem(name: "q", value: text)]
        return search?.url
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        paint()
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
        // Fill an unused tab first. Otherwise keep pages that may still be answering.
        if let url = url, let view = current, view.url == nil, !view.isLoading {
            view.load(URLRequest(url: url))
            return
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "6D0C9B1E-3B53-4B62-9A0C-5E7D2B6C41F8")!)
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = create(configuration)
        if let url = url { view.load(URLRequest(url: url)) }
        else { window?.makeFirstResponder(address) }
    }

    private func create(_ configuration: WKWebViewConfiguration) -> WKWebView {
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
        let page = Page(view: view, tab: tab, close: button("xmark", translate("关闭标签页", "Close tab"), #selector(closeTab(_:))))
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
        current = view
        for page in pages { page.view.isHidden = page.view !== view }
        // A focused address belongs to the tab that was just left.
        if address.currentEditor() != nil { window?.makeFirstResponder(nil) }
        refresh()
    }

    private func remove(_ view: WKWebView) {
        guard let index = pages.firstIndex(where: { $0.view === view }) else { return }
        let page = pages.remove(at: index)
        page.observers.forEach { $0.invalidate() }
        page.item.removeFromSuperview()
        view.stopLoading()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.removeFromSuperview()
        guard current == nil || current === view else { return }
        if pages.isEmpty {
            current = nil
            refresh()
            onEmpty?()
        } else { select(pages[min(index, pages.count - 1)].view) }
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
        reload.isEnabled = !unused
        blank.isHidden = !unused
        blank.frame = content.bounds
        hint.stringValue = current?.isLoading == true ? translate("正在打开…", "Opening…")
            : translate("在上方搜索或输入网址", "Search or enter an address above")
        paint()
        if address.currentEditor() == nil {
            let value = current?.url?.absoluteString ?? ""
            address.stringValue = value == "about:blank" ? "" : value
        }
    }

    func shutdown() {
        onEmpty = nil
        for page in pages { remove(page.view) }
    }

    @objc private func goBack() { current?.goBack() }
    @objc private func goForward() { current?.goForward() }
    @objc private func reloadPage() { current?.reload() }
    @objc private func newTab() { open(nil) }
    @objc private func selectTab(_ sender: NSButton) {
        if let page = pages.first(where: { $0.tab === sender }) { select(page.view) }
    }
    @objc private func closeTab(_ sender: NSButton) {
        if let page = pages.first(where: { $0.close === sender }) { remove(page.view) }
    }
    @objc private func submit() {
        guard let url = Self.resolve(address.stringValue), let view = current else { return }
        window?.makeFirstResponder(view)
        view.load(URLRequest(url: url))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Frames follow normal web rules. Only top-level addresses use this policy.
        guard action.targetFrame?.isMainFrame != false, let url = action.request.url else {
            decisionHandler(action.request.url == nil ? .cancel : .allow)
            return
        }
        decisionHandler(Self.allowed(url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.canShowMIMEType { decisionHandler(.allow); return }
        // Downloads continue in the default browser.
        decisionHandler(.cancel)
        if response.isForMainFrame, let url = response.response.url, Self.allowed(url), url.scheme != "blob" {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Return the supplied configuration so sign-in pop-ups keep their opener.
        if let url = action.request.url, !url.absoluteString.isEmpty, !Self.allowed(url) { return nil }
        return create(configuration)
    }

    func webViewDidClose(_ webView: WKWebView) { remove(webView) }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let window = window else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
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
}
