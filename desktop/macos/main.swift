import AppKit
import WebKit

private func t(_ zh: String, _ en: String) -> String {
    Locale.preferredLanguages.first?.hasPrefix("zh") == true ? zh : en
}

// The workspace header links here. This reserved address is never requested.
private let browserToggle = "https://side-browser.concentus.invalid/"

private struct LaunchReply: Decodable {
    let port: Int?
    let secret: String?
    let error: String?
}

@MainActor
final class Workspace: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let service = Process()
    private let input = Pipe()
    private var window: NSWindow!
    private var view: WKWebView!
    private let split = NSSplitView()
    private var workspaceWidth: NSLayoutConstraint?
    private var browserWidth: NSLayoutConstraint?
    private var browser: BrowserPane?
    private var workspaceTitle: NSKeyValueObservation?
    private var home: URL?
    private var ready = false
    private var quitRequest: UUID?
    private var checking: Bool { quitRequest != nil }
    private var stopping = false
    private var installing = false
    private var dataDirectory: URL!
    private var restartID = ProcessInfo.processInfo.environment["CONCENTUS_RESTART_ID"]
        .flatMap { UUID(uuidString: $0) }
    private let installCheck = ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true"
        && ProcessInfo.processInfo.environment["CONCENTUS_OFFLINE"] == "1"
        && CommandLine.arguments.contains("--desktop-update-smoke")
    private let smoke = ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true"
        && ProcessInfo.processInfo.environment["CONCENTUS_OFFLINE"] == "1"
        && CommandLine.arguments.contains("--desktop-smoke")

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1320, height: 910)
        let bounds = NSRect(x: 0, y: 0, width: min(1380, screen.width * 0.9), height: min(900, screen.height * 0.88))
        window = NSWindow(contentRect: bounds, styleMask: [.titled, .resizable, .miniaturizable, .closable],
                          backing: .buffered, defer: false)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.minSize = WindowLayout.minimum(in: CGRect(origin: .zero, size: screen))
        window.title = t("正在启动和声…", "Starting Concentus…")
        window.center()
        window.setFrameAutosaveName("Concentus")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        view = WKWebView(frame: bounds, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        // The workspace updates its document title and lang together. Sync
        // an open pane even when the pointer never crosses the divider.
        workspaceTitle = view.observe(\.title) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.syncTheme() }
        }
        split.isVertical = true
        split.dividerStyle = .thin
        split.addArrangedSubview(view)
        workspaceWidth = view.widthAnchor.constraint(greaterThanOrEqualToConstant: 260)
        workspaceWidth?.priority = .defaultHigh
        workspaceWidth?.isActive = true
        window.contentView = split
        fitDisplay()
        window.ignoresMouseEvents = restartID != nil
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        do { try launch() }
        catch { fail(t("无法启动本地服务。请重新安装完整的应用。", "Could not start the local service. Reinstall the complete app.")) }
    }

    private func fitDisplay() {
        guard let window = window, !window.isMiniaturized, !window.inLiveResize,
              !window.styleMask.contains(.fullScreen),
              let area = (window.screen ?? NSScreen.main)?.visibleFrame, !area.isEmpty else { return }
        let minimum = WindowLayout.minimum(in: area)
        if window.minSize != minimum { window.minSize = minimum }
        // Clamp the full frame, including the title bar, after AppKit restores a saved position.
        let frame = WindowLayout.fit(window.frame, in: area)
        if frame != window.frame { window.setFrame(frame, display: true) }
        fitPanels()
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) { fitDisplay() }
    func windowDidChangeScreen(_ notification: Notification) { fitDisplay() }
    func windowDidDeminiaturize(_ notification: Notification) { fitDisplay() }
    func windowDidExitFullScreen(_ notification: Notification) { fitDisplay() }
    func windowDidEndLiveResize(_ notification: Notification) { fitDisplay() }
    func windowDidResize(_ notification: Notification) { fitPanels() }

    private func fitPanels() {
        guard let browser = browser, !browser.isHidden else { return }
        let sizes = WindowLayout.panes(in: split.bounds.width - split.dividerThickness)
        workspaceWidth?.constant = sizes.left
        browserWidth?.constant = sizes.right
    }

    private func installMenu() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            bar.addItem(item)
            let submenu = NSMenu(title: title)
            item.submenu = submenu
            return submenu
        }
        let app = menu("Concentus")
        app.addItem(withTitle: t("关于和声", "About Concentus"), action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: t("隐藏和声", "Hide Concentus"), action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: t("退出和声", "Quit Concentus"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu(t("编辑", "Edit"))
        for (title, action, key) in [(t("撤销", "Undo"), "undo:", "z"), (t("重做", "Redo"), "redo:", "Z"),
                                     (t("剪切", "Cut"), "cut:", "x"), (t("拷贝", "Copy"), "copy:", "c"),
                                     (t("粘贴", "Paste"), "paste:", "v"), (t("全选", "Select All"), "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let windows = menu(t("窗口", "Window"))
        windows.addItem(withTitle: t("最小化", "Minimize"), action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: t("关闭", "Close"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    private func launch() throws {
        let fm = FileManager.default
        let data = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Concentus/Data", isDirectory: true)
        try fm.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        dataDirectory = data
        guard let resources = Bundle.main.resourceURL, let bin = Bundle.main.executableURL?.deletingLastPathComponent()
        else { throw CocoaError(.fileNoSuchFile) }
        let folder = fm.homeDirectoryForCurrentUser.path
        var env = ProcessInfo.processInfo.environment
        env["NODE_OPTIONS"] = nil
        env["NODE_PATH"] = nil
        env["CONCENTUS_DESKTOP_DATA"] = data.path
        env["CONCENTUS_MAC_APP"] = "1"
        if smoke && CommandLine.arguments.contains("--verify-recovery") {
            env["CONCENTUS_RECOVERY_PASS"] = CommandLine.arguments.contains("--verify-final") ? "third" :
                (CommandLine.arguments.contains("--verify-relaunch") ? "second" : "first")
        }
        env["CONCENTUS_RESTART_ID"] = nil
        env["CONCENTUS_UPDATE_TARGET"] = MacUpdate.canReplace ? "macos" : "macos-readonly"
        // Finder does not run login-shell initializers. Don't source arbitrary user scripts.
        let search = ["/usr/bin", "/bin", "/usr/sbin", "/sbin",
                      "/opt/homebrew/bin", "/usr/local/bin", folder + "/.local/bin", folder + "/.volta/bin",
                      folder + "/.npm-global/bin", "/Applications/Codex.app/Contents/Resources", bin.path]
        var paths = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        for path in search where !path.contains(":") && !paths.contains(path) { paths.append(path) }
        env["PATH"] = paths.joined(separator: ":")
        let output = Pipe()
        service.executableURL = bin.appendingPathComponent("node")
        service.currentDirectoryURL = resources.appendingPathComponent("app")
        service.arguments = ["server/desktop.mjs"]
        service.environment = env
        service.standardInput = input
        service.standardOutput = output
        service.standardError = FileHandle.nullDevice
        service.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                if let self = self, self.home != nil && !self.stopping {
                    self.fail(t("本地服务已停止，请重新打开和声。", "The local service stopped. Reopen Concentus."))
                }
            }
        }
        try service.run()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data(), started = false
            let updatePrefix = Data("UPDATE ".utf8)
            while buffer.count < 16384 {
                let chunk = output.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                while let end = buffer.firstIndex(of: 10) {
                    let line = Data(buffer[..<end])
                    buffer.removeSubrange(...end)
                    if !started {
                        let result = try? JSONDecoder().decode(LaunchReply.self, from: line.prefix(1024))
                        started = true
                        DispatchQueue.main.async { self?.openWorkspace(result) }
                    } else if line.starts(with: updatePrefix) {
                        let update = try? JSONDecoder().decode(MacUpdate.self, from: line.dropFirst(updatePrefix.count))
                        DispatchQueue.main.async { self?.install(update) }
                    }
                }
            }
            if !started { DispatchQueue.main.async { self?.openWorkspace(nil) } }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 40) { [weak self] in
            if let self = self, !self.ready { self.fail(t("启动超时，请重新打开和声。", "Startup timed out. Reopen Concentus.")) }
        }
    }

    private func openWorkspace(_ result: LaunchReply?) {
        guard !stopping else { return }
        if result?.error == "PORT_IN_USE" {
            fail(t("客户端的本地端口被占用。请关闭其他实例后重试。", "The local port is busy. Quit any other copy and try again."))
            return
        }
        guard let port = result?.port, (1...65535).contains(port), let secret = result?.secret,
              secret.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil, service.isRunning,
              let url = URL(string: "http://127.0.0.1:\(port)/") else {
            fail(t("无法启动本地工作台。请检查应用和数据目录。", "Cannot start the workspace. Check the app and its data folder."))
            return
        }
        home = url
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(secret, forHTTPHeaderField: "X-Concentus-Desktop")
        view.load(request)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard !stopping, service.isRunning, let base = home, let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame?.isMainFrame == true && url == base {
            decisionHandler(.allow)
        } else if action.shouldPerformDownload && url.absoluteString.hasPrefix("blob:" + base.absoluteString) {
            decisionHandler(.download)
        } else {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
               ["https", "http"].contains(url.scheme ?? ""), BrowserPane.allowed(url) {
                if url.absoluteString == browserToggle { toggleBrowser() }
                else if url.absoluteString.hasPrefix(browserToggle + "?open=") {
                    // Web model steps ask for the browser even when it is hidden.
                    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                    if let value = query?.first(where: { $0.name == "open" })?.value,
                       let target = URL(string: value), BrowserPane.allowed(target) {
                        showBrowser()
                        browser?.open(target)
                    }
                }
                else if let browser = browser, !browser.isHidden { browser.open(url) }
                else { NSWorkspace.shared.open(url) }
            }
        }
    }

    private func toggleBrowser() {
        if let browser = browser, !browser.isHidden { hideBrowser(); return }
        showBrowser()
        if browser?.isEmpty == true { browser?.open(nil) }
    }

    private func showBrowser() {
        if let browser = browser, !browser.isHidden { return }
        guard let port = home?.port else { return }
        let first = browser == nil
        let pane = browser ?? BrowserPane(english: t("zh", "en") == "en", servicePort: port)
        if first {
            browser = pane
            pane.onHide = { [weak self] in self?.hideBrowser() }
            pane.onEnter = { [weak self] in self?.syncTheme() }
            pane.onHome = { [weak self] action, value, revision in
                guard let self, self.canUseHome, let base = self.home else { return }
                self.window.makeFirstResponder(self.view)
                self.view.callAsyncJavaScript(
                    "if (location.href === base) window.dispatchEvent(new CustomEvent('concentus:home', {detail: {action, value, revision}}))",
                    arguments: ["base": base.absoluteString, "action": action, "value": value, "revision": revision],
                    in: nil, in: .page, completionHandler: nil)
            }
            pane.onFiles = { [weak self] revision, reply in
                guard let self, self.canUseHome, let base = self.home else { reply("", [], false); return }
                self.view.callAsyncJavaScript(
                    "return location.href === base ? window.concentusHomeFiles?.(revision) : null",
                    arguments: ["base": base.absoluteString, "revision": revision], in: nil, in: .page) { [weak self] result in
                        guard self?.canUseHome == true, case let .success(value) = result,
                              let data = value as? [String: Any], let stamp = data["revision"] as? String,
                              let names = data["paths"] as? [String], let truncated = data["truncated"] as? Bool
                        else { reply("", [], false); return }
                        reply(stamp, names, truncated)
                    }
            }
            pane.onQuote = { [weak self] host, text in
                guard let self = self, self.ready, !self.stopping, !self.installing,
                      self.service.isRunning, self.view.url == self.home else { return }
                self.window.makeFirstResponder(self.view)
                self.view.callAsyncJavaScript(
                    "window.dispatchEvent(new CustomEvent('concentus:quote', { detail: { host, text } }))",
                    arguments: ["host": host, "text": text], in: nil, in: .page, completionHandler: nil)
            }
            split.addArrangedSubview(pane)
            browserWidth = pane.widthAnchor.constraint(greaterThanOrEqualToConstant: 240)
            browserWidth?.priority = .defaultHigh
        }
        pane.isHidden = false
        browserVisibility(true)
        fitPanels()
        browserWidth?.isActive = true
        split.adjustSubviews()
        split.layoutSubtreeIfNeeded()
        if first { split.setPosition(split.bounds.width * 0.55, ofDividerAt: 0) }
        syncTheme(focusHome: !first)
    }

    private var canUseHome: Bool {
        ready && !stopping && !installing && service.isRunning && view.url == home && browser?.isHidden == false
    }

    // Follow the workspace's own light or dark setting, including on websites.
    private func syncTheme(focusHome: Bool = false) {
        guard canUseHome else { return }
        let script = "[!!document.querySelector('.shell.dark'), document.documentElement.lang.startsWith('en')]"
        view.evaluateJavaScript(script) { [weak self] result, _ in
            guard self?.canUseHome == true, let state = result as? [Bool], state.count == 2 else { return }
            self?.browser?.appearance = NSAppearance(named: state[0] ? .darkAqua : .aqua)
            self?.browser?.syncHome(english: state[1], focus: focusHome)
        }
    }

    private func browserVisibility(_ visible: Bool) {
        // Do not inspect web content, page titles, forms or URLs.
        let value = visible ? "open" : "closed"
        view.evaluateJavaScript("document.documentElement.dataset.concentusBrowser='\(value)';window.dispatchEvent(new Event('concentus:browser'))", completionHandler: nil)
    }

    private func hideBrowser() {
        browserWidth?.isActive = false
        browser?.isHidden = true
        browserVisibility(false)
        split.adjustSubviews()
        window.makeFirstResponder(view)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !stopping, webView.url == home else { return }
        window.title = t("Concentus · 和声", "Concentus")
        window.makeFirstResponder(view)
        ready = true
        if restartID != nil { verifyRestart() }
        else if smoke { runCheck() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if !ready && (error as NSError).code != NSURLErrorCancelled {
            fail(t("无法打开工作台。请重新启动和声。", "Cannot load the workspace. Restart Concentus."))
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail(t("界面进程已停止，请重新打开和声。", "The window stopped responding. Reopen Concentus."))
    }

    // Text attachments stay inside WebKit's normal file input flow.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, frame.request.url == home else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let base = home, response.url?.absoluteString.hasPrefix("blob:" + base.absoluteString) == true else {
            completionHandler(nil)
            return
        }
        let panel = NSSavePanel()
        let name = (suggestedFilename as NSString).lastPathComponent
        let backup = name.hasPrefix("Concentus-") && name.hasSuffix(".json")
        panel.nameFieldStringValue = name.hasSuffix(".md") || backup ? name : "Concentus.md"
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, frame.request.url == home else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: t("确认", "Confirm"))
        alert.addButton(withTitle: t("取消", "Cancel"))
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if installing { return .terminateCancel }
        if !ready || stopping { return .terminateNow }
        if checking { return .terminateCancel }
        let request = UUID()
        quitRequest = request
        view.evaluateJavaScript("document.querySelector('[data-review-pending]') ? 2 : document.querySelector('[data-task-active]') ? 1 : document.querySelector('[data-result-unsaved]') ? 3 : 0") { [weak self] result, _ in
            let state = result as? Int ?? 1
            if state == 3 {
                self?.finishQuit(request, saved: false)
                return
            }
            self?.confirmQuit(request, busy: state != 0, review: state == 2)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.confirmQuit(request, busy: true) }
        return .terminateLater
    }

    private func flushHistory(_ completion: @escaping (Bool) -> Void) {
        let script = """
        if (typeof window.concentusFlushHistory !== 'function') return true
        return (await window.concentusFlushHistory(true)) === true
        """
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            guard case let .success(value) = result else { completion(false); return }
            completion(value as? Bool == true)
        }
    }

    private func confirmQuit(_ request: UUID, busy: Bool, review: Bool = false) {
        guard quitRequest == request else { return }
        // Invalidate previous deadlines before entering a nested modal run loop.
        let ticket = UUID()
        quitRequest = ticket
        if busy {
            let alert = NSAlert()
            alert.messageText = review ? t("退出会丢弃未暂存的修改方案并停止任务。可先返回工作区暂存或处理修改。", "Quitting discards unsaved reviews and stops tasks. Return to the workspace to save or resolve the review.") : t("退出会停止正在执行的任务。", "Quitting will stop the running task.")
            alert.addButton(withTitle: review ? t("返回工作区", "Review changes") : t("继续运行", "Keep Running"))
            alert.addButton(withTitle: review ? t("放弃并退出", "Discard and quit") : t("退出", "Quit"))
            if alert.runModal() != .alertSecondButtonReturn {
                quitRequest = nil
                if review { view.evaluateJavaScript("window.dispatchEvent(new Event('concentus:review-open'))", completionHandler: nil) }
                NSApp.reply(toApplicationShouldTerminate: false)
                return
            }
            flushHistory { [weak self] saved in self?.finishQuit(ticket, saved: saved) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.finishQuit(ticket, saved: false) }
        } else {
            finishQuit(ticket, saved: true)
        }
    }

    private func finishQuit(_ ticket: UUID, saved: Bool) {
        guard quitRequest == ticket else { return }
        if !saved {
            quitRequest = UUID()
            let alert = NSAlert()
            alert.messageText = t("无法确认最新进度已保存。", "Could not confirm that the latest progress was saved.")
            alert.informativeText = t("可以保留窗口，先导出结果。", "Keep the window open to export results before quitting.")
            alert.addButton(withTitle: t("保留窗口", "Keep Window Open"))
            alert.addButton(withTitle: t("仍然退出", "Quit Anyway"))
            if alert.runModal() != .alertSecondButtonReturn {
                quitRequest = nil
                NSApp.reply(toApplicationShouldTerminate: false)
                return
            }
        }
        stopping = true
        NSApp.reply(toApplicationShouldTerminate: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        view?.stopLoading()
        stopService()
    }

    @discardableResult
    private func stopService() -> Bool {
        guard service.isRunning else { return true }
        try? input.fileHandleForWriting.close()
        let deadline = ProcessInfo.processInfo.systemUptime + 4
        while service.isRunning && ProcessInfo.processInfo.systemUptime < deadline { Thread.sleep(forTimeInterval: 0.04) }
        if service.isRunning {
            service.terminate()
            let grace = ProcessInfo.processInfo.systemUptime + 2
            while service.isRunning && ProcessInfo.processInfo.systemUptime < grace { Thread.sleep(forTimeInterval: 0.04) }
        }
        return !service.isRunning
    }

    private func fail(_ message: String) {
        guard !stopping else { return }
        stopping = true
        if smoke || installCheck || restartID != nil {
            FileHandle.standardError.write(Data((message + "\n").utf8))
            stopService()
            exit(1)
        }
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Concentus"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func verifyRestart() {
        let script = """
        // Probe the real session and a mounted shell. A slow optional CLI
        // should not cause rollback of a working installation.
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 10000)
        try {
            const response = await fetch('/api/health', {cache: 'no-store', signal: controller.signal, headers: {'X-Local-Client': '1'}})
            if (!response.ok) return false
            const health = await response.json()
            if (health.desktop !== true || health.status !== 'ok') return false
        } finally { clearTimeout(timeout) }
        for (let i = 0; i < 150; i++) {
            if (document.querySelector('[data-workbench-mounted=true]')) return true
            await new Promise(done => setTimeout(done, 100))
        }
        return false
        """
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self = self, self.restartID != nil else { return }
            guard case let .success(value) = result, value as? Bool == true else {
                self.fail("The updated workspace could not connect.")
                return
            }
            if self.smoke { self.runCheck() }
            else { self.acknowledgeRestart() }
        }
    }

    private func acknowledgeRestart() {
        guard let id = restartID,
              let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        else { return }
        let receipt = dataDirectory.appendingPathComponent(".restart-" + id.uuidString)
        do { try Data("\(getpid()) \(version)".utf8).write(to: receipt, options: .atomic) }
        catch { fail("Restart confirmation failed."); return }
        try? input.fileHandleForWriting.write(contentsOf: Data("UPDATE_CONFIRMED\n".utf8))
        restartID = nil
        window.ignoresMouseEvents = false
    }

    private func updateMessage(_ message: String) {
        if installCheck { print(message); return }
        let alert = NSAlert()
        alert.messageText = t("无法完成更新", "Could not finish the update")
        alert.informativeText = message
        alert.runModal()
    }

    private func install(_ request: MacUpdate?) {
        guard !installing && !stopping else { return }
        if browser?.isHidden == false {
            try? input.fileHandleForWriting.write(contentsOf: Data("UPDATE_PAUSED\n".utf8))
            return
        }
        guard ready, !checking, restartID == nil, let request = request,
              let data = dataDirectory,
              let previous = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else {
            try? input.fileHandleForWriting.write(contentsOf: Data("UPDATE_FAILED\n".utf8))
            if installCheck { fail("Unexpected handoff") }
            return
        }
        installing = true
        window.ignoresMouseEvents = true
        window.title = t("正在验证更新…", "Checking the update…")
        Task {
            let prepared: StagedUpdate
            do {
                let progress = input.fileHandleForWriting
                try? progress.write(contentsOf: Data("UPDATE_STAGE verify\n".utf8))
                prepared = try await Task.detached(priority: .userInitiated) {
                    try request.prepare(in: data) { phase in
                        try? progress.write(contentsOf: Data("UPDATE_STAGE \(phase)\n".utf8))
                    }
                }.value
            } catch {
                installing = false
                window.ignoresMouseEvents = false
                window.title = t("Concentus · 和声", "Concentus")
                try? input.fileHandleForWriting.write(contentsOf: Data("UPDATE_FAILED\n".utf8))
                if installCheck { print("Update refused: \(error)"); NSApp.terminate(nil); return }
                updateMessage(t("更新包验证失败或应用目录不可写。原版本未更改。请从“应用程序”打开和声后重试。",
                                "Verification or staging failed. The current version is unchanged. Open Concentus from Applications and try again."))
                return
            }
            // The original app supervises relaunch. Stop its local service first
            // so the new process can reclaim the same port and WebKit profile.
            stopping = true
            window.orderOut(nil)
            view.stopLoading()
            window.contentView = nil
            browser?.shutdown()
            browser = nil
            workspaceTitle = nil
            view = nil
            try? input.fileHandleForWriting.write(contentsOf: Data("UPDATE_STAGE restart\n".utf8))
            guard stopService() else {
                prepared.discard()
                updateMessage(t("本地服务尚未退出，未替换应用。请稍后重新打开和声。",
                                "The service is still stopping. The app is unchanged. Reopen it later."))
                installing = false
                NSApp.terminate(nil)
                return
            }
            var exchanged = false
            do {
                try prepared.exchange()
                exchanged = true
                try await prepared.relaunch(in: data, expecting: request.version, smoke: installCheck)
                prepared.discard()
                if installCheck { print("Update health confirmed \(request.version)") }
            } catch UpdateFailure.uncertainLaunch {
                // Launch Services has not confirmed exit. Leave both copies
                // intact instead of swapping over a potentially live writer.
                updateMessage(t("无法确认新版本是否已启动。已保留原版本副本，请先关闭和声再核对版本。",
                                "Launch status is unknown. The backup was kept. Quit Concentus and check the installed version."))
            } catch {
                if installCheck { print("Update launch error: \(error)") }
                do {
                    if exchanged { try prepared.exchange() }
                    prepared.discard()
                    try await prepared.relaunch(in: data, expecting: previous, smoke: installCheck)
                    if installCheck && exchanged { print("Rollback health confirmed \(previous)") }
                    updateMessage(t("已恢复并重新打开原版本。", "The previous version has been restored and reopened."))
                } catch {
                    updateMessage(t("请重新打开和声，必要时重新安装。用户数据已保留。",
                                    "Reopen Concentus or reinstall it if needed. Your data was preserved."))
                }
            }
            installing = false
            NSApp.terminate(nil)
        }
    }

    // The packaged client is exercised on disposable Mac runners without model calls.
    private func runCheck() {
        // Opening and hiding the side browser must not disturb the workspace.
        toggleBrowser()
        guard let pane = browser, !pane.isHidden, !pane.isEmpty else { fail("Side browser did not open"); return }
        toggleBrowser()
        guard pane.isHidden, view.window === window else { fail("Side browser did not close"); return }
        let again = CommandLine.arguments.contains("--verify-relaunch")
        let script = """
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
        for (let i = 0; i < 150 && !document.querySelector('.service .on'); i++) await pause(100)
        if (!document.querySelector('.service .on')) return 'offline'
        const headers = {'X-Local-Client': '1', 'Content-Type': 'application/json'}
        const response = await fetch('/api/clients/refresh', {method:'POST', headers, signal:AbortSignal.timeout(15000), body:'{"accounts":false}'})
        if (!response.ok || !(await response.json()).desktop || document.cookie.includes('ConcentusSession')) return 'session'
        const modes = document.querySelectorAll('.mode-switch button')
        if (modes.length !== 5 || !document.querySelector('textarea')) return 'composer'
        if (again && localStorage.getItem('ci:check') !== 'ok') return 'profile'
        localStorage.setItem('ci:check', 'ok')
        modes[4].click()
        for (let i = 0; i < 40 && modes[4].getAttribute('aria-pressed') !== 'true'; i++) await pause(50)
        if (modes[4].getAttribute('aria-pressed') !== 'true') return 'auto'
        modes[2].click()
        await pause(450)
        return document.querySelectorAll('.mode-switch button')[2].ariaPressed === 'true' ? 'ok' : 'mode'
        """
        view.callAsyncJavaScript(script, arguments: ["again": again], in: nil, in: .page) { [weak self] result in
            guard let self = self else { return }
            guard case let .success(value) = result, value as? String == "ok" else {
                self.fail("WebKit check failed: \(result)")
                return
            }
            if let id = self.restartID {
                // The CI supervisor checks both processes even with an older parent.
                let file = self.dataDirectory.appendingPathComponent("probe-child-" + id.uuidString)
                do {
                    try Data("\(getpid()) \(self.service.processIdentifier)".utf8)
                        .write(to: file, options: .withoutOverwriting)
                } catch { self.fail("Missing relaunch process evidence"); return }
                self.acknowledgeRestart()
                self.stopping = true
                NSApp.terminate(nil)
                return
            }
            self.view.takeSnapshot(with: nil) { image, _ in
                guard let tiff = image?.tiffRepresentation,
                      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
                    self.fail("WebKit snapshot failed")
                    return
                }
                do { try png.write(to: URL(fileURLWithPath: "Concentus-Mac.png")) }
                catch { self.fail("Cannot save test image"); return }
                print("Concentus WebKit OK: authenticated GET and POST, five modes, local storage, relaunch=\(again)")
                if self.smoke && CommandLine.arguments.contains("--verify-recovery") {
                    if again { self.checkRecovery(true) }
                    else { self.checkBrowser() }
                    return
                }
                NSApp.terminate(nil)
            }
        }
    }

    private func checkBrowser() {
        guard let port = Int(ProcessInfo.processInfo.environment["CONCENTUS_PREVIEW_CHECK_PORT"] ?? ""),
              (1...65535).contains(port), let browser = browser else { fail("Missing preview fixture"); return }
        showBrowser()
        Task {
            do {
                try await browser.verifySelection(port, workspace: view)
                hideBrowser()
                print("WebKit preview and selection check passed.")
                checkRecovery(false, inspectClient: true)
            } catch { fail("WebKit side browser check failed: \(error)") }
        }
    }

    private func checkLoginRefresh() {
        let script = recoveryCheck + "\nreturn await checkLoginRefresh()"
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self = self else { return }
            guard case let .success(value) = result, let text = value as? String else {
                self.fail("WebKit login refresh diagnostics unavailable")
                return
            }
            guard text.hasPrefix("WebKit login refresh 20/20 ") else {
                self.fail(text.hasPrefix("WebKit login refresh failed ") ? text : "Unexpected refresh result")
                return
            }
            print(text)
            self.checkRecovery(false)
        }
    }

    // Only the disposable offline smoke profile exits with a demo in flight.
    // Keep the normal close confirmation and update probes independent.
    private func checkRecovery(_ again: Bool, inspectClient: Bool = false) {
        let script = recoveryCheck + "\nreturn await checkRecovery(again, root, inspectClient, prior, finish, true)"
        let root = FileManager.default.currentDirectoryPath
        let finish = CommandLine.arguments.contains("--verify-final")
        let fixture = URL(fileURLWithPath: root).appendingPathComponent("CLI fixture")
        let evidence = fixture.appendingPathComponent(finish ? "second.json" : "first.json")
        var prior = ""
        if again {
            do { prior = try String(contentsOf: evidence, encoding: .utf8) }
            catch { fail("Missing pre-exit recovery evidence"); return }
        }
        let args: [String: Any] = ["again": again, "root": root, "inspectClient": inspectClient,
                                   "prior": prior, "finish": finish]
        view.callAsyncJavaScript(script, arguments: args, in: nil, in: .page) { [weak self] result in
            guard let self = self else { return }
            guard case let .success(value) = result, let text = value as? String else {
                self.fail("WebKit recovery check failed: \(result)")
                return
            }
            let prefix = "interrupt:"
            let valid = inspectClient ? text == "login" : (finish ? text == "resumed" : text.hasPrefix(prefix))
            guard valid else {
                self.fail(text.hasPrefix("failed:") ? "WebKit recovery check \(text)" : "Unexpected recovery result")
                return
            }
            if inspectClient {
                let marker = fixture.appendingPathComponent("signed-in")
                do {
                    try Data().write(to: fixture.appendingPathComponent("smoke-refresh"), options: .withoutOverwriting)
                    try Data("fixture".utf8).write(to: marker, options: .withoutOverwriting)
                } catch { self.fail("Cannot advance the offline CLI fixture"); return }
                self.checkLoginRefresh()
                return
            }
            if finish {
                self.checkQuitHandshake()
                return
            }
            let target = fixture.appendingPathComponent(again ? "second.json" : "first.json")
            do { try Data(text.dropFirst(prefix.count).utf8).write(to: target, options: .withoutOverwriting) }
            catch { self.fail("Cannot save pre-exit recovery evidence"); return }
            if !again { print("WebKit verified client sign-in and refresh using a local fixture.") }
            print(again ? "WebKit repaired the stale mirror, reused verified results and interrupted again without injection."
                        : "WebKit saved notes and interrupted a running demo after replaying its stale initial mirror.")
            self.stopping = true
            NSApp.terminate(nil)
        }
    }

    private func checkQuitHandshake() {
        flushHistory { [weak self] saved in
            guard let self = self else { return }
            guard saved else { self.fail("Could not confirm the final history commit"); return }
            self.view.evaluateJavaScript("void (window.concentusFlushHistory = async () => false)") { _, error in
                guard error == nil else { self.fail("Cannot inject a failed commit"); return }
                self.flushHistory { accepted in
                    guard !accepted else { self.fail("A failed commit was treated as saved"); return }
                    print("WebKit resumed a saved task and verified project memory isolation and deletion. All carried steps and quit checks passed.")
                    NSApp.terminate(nil)
                }
            }
        }
    }
}

@main
struct Concentus {
    @MainActor static func main() {
        let application = NSApplication.shared
        let workspace = Workspace()
        application.setActivationPolicy(.regular)
        application.delegate = workspace
        withExtendedLifetime(workspace) { application.run() }
    }
}
