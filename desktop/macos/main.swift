import AppKit
import WebKit

private func t(_ zh: String, _ en: String) -> String {
    Locale.preferredLanguages.first?.hasPrefix("zh") == true ? zh : en
}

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
    private var home: URL?
    private var ready = false
    private var checking = false
    private var stopping = false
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
        window.minSize = NSSize(width: 540, height: 420)
        window.title = t("正在启动和声…", "Starting Concentus…")
        window.center()
        window.setFrameAutosaveName("Concentus")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        view = WKWebView(frame: bounds, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        window.contentView = view
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        do { try launch() }
        catch { fail(t("无法启动本地服务。请重新安装完整的应用。", "Could not start the local service. Reinstall the complete app.")) }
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
        guard let resources = Bundle.main.resourceURL, let bin = Bundle.main.executableURL?.deletingLastPathComponent()
        else { throw CocoaError(.fileNoSuchFile) }
        let folder = fm.homeDirectoryForCurrentUser.path
        var env = ProcessInfo.processInfo.environment
        env["NODE_OPTIONS"] = nil
        env["NODE_PATH"] = nil
        env["CONCENTUS_DESKTOP_DATA"] = data.path
        env["CONCENTUS_MAC_APP"] = "1"
        // Finder does not run login-shell initializers. Don't source arbitrary user scripts.
        let search = ["/opt/homebrew/bin", "/usr/local/bin", folder + "/.local/bin", folder + "/.volta/bin",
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
            var buffer = Data()
            while buffer.count < 1024 {
                let chunk = output.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                if buffer.contains(10) { break }
            }
            let result = try? JSONDecoder().decode(LaunchReply.self, from: buffer.prefix(1024))
            DispatchQueue.main.async { self?.openWorkspace(result) }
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
               let host = url.host?.lowercased(), url.user == nil, url.password == nil,
               ["https", "http"].contains(url.scheme ?? ""), !host.hasPrefix("127."),
               !["localhost", "::1", "[::1]"].contains(host) {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !stopping, webView.url == home else { return }
        window.title = t("Concentus · 和声", "Concentus")
        window.makeFirstResponder(view)
        ready = true
        if smoke { runCheck() }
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
        panel.nameFieldStringValue = name.hasSuffix(".md") ? name : "Concentus.md"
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
        if !ready || stopping { return .terminateNow }
        if checking { return .terminateCancel }
        checking = true
        view.evaluateJavaScript("!!document.querySelector('[data-task-active]')") { [weak self] result, _ in
            self?.confirmQuit(busy: result as? Bool ?? true)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.confirmQuit(busy: true) }
        return .terminateLater
    }

    private func confirmQuit(busy: Bool) {
        guard checking else { return }
        checking = false
        if busy {
            let alert = NSAlert()
            alert.messageText = t("退出会停止正在执行的任务。", "Quitting will stop the running task.")
            alert.addButton(withTitle: t("继续运行", "Keep Running"))
            alert.addButton(withTitle: t("退出", "Quit"))
            if alert.runModal() != .alertSecondButtonReturn {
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

    private func stopService() {
        guard service.isRunning else { return }
        try? input.fileHandleForWriting.close()
        let deadline = Date().addingTimeInterval(4)
        while service.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.04) }
        if service.isRunning { service.terminate() }
    }

    private func fail(_ message: String) {
        guard !stopping else { return }
        stopping = true
        if smoke {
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

    // The packaged client is exercised on disposable Mac runners without model calls.
    private func runCheck() {
        let again = CommandLine.arguments.contains("--verify-relaunch")
        let script = """
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
        for (let i = 0; i < 150 && !document.querySelector('.service .on'); i++) await pause(100)
        if (!document.querySelector('.service .on')) return 'offline'
        const headers = {'X-Local-Client': '1', 'Content-Type': 'application/json'}
        const response = await fetch('/api/clients/refresh', {method:'POST', headers, body:'{"accounts":false}'})
        if (!response.ok || !(await response.json()).desktop || document.cookie.includes('ConcentusSession')) return 'session'
        const modes = document.querySelectorAll('.mode-switch button')
        if (modes.length !== 4 || !document.querySelector('textarea')) return 'composer'
        if (again && localStorage.getItem('ci:check') !== 'ok') return 'profile'
        localStorage.setItem('ci:check', 'ok')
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
            self.view.takeSnapshot(with: nil) { image, _ in
                guard let tiff = image?.tiffRepresentation,
                      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
                    self.fail("WebKit snapshot failed")
                    return
                }
                do { try png.write(to: URL(fileURLWithPath: "Concentus-Mac.png")) }
                catch { self.fail("Cannot save test image"); return }
                print("Concentus WebKit OK: authenticated GET and POST, four modes, local storage, relaunch=\(again)")
                NSApp.terminate(nil)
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
