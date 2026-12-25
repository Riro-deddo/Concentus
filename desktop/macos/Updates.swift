import AppKit
import CryptoKit
import Darwin

enum UpdateFailure: Error {
    case deadline, processStillRunning, uncertainLaunch
}

// Only for the updater's own child processes. Never swap or discard the
// destination while an unconfirmed writer could still be using it.
func runUpdateTool(_ executable: String, _ arguments: [String], timeout: TimeInterval = 90) throws {
    let tool = Process()
    let exited = DispatchSemaphore(value: 0)
    tool.executableURL = URL(fileURLWithPath: executable)
    tool.arguments = arguments
    tool.standardInput = FileHandle.nullDevice
    tool.standardOutput = FileHandle.nullDevice
    tool.standardError = FileHandle.nullDevice
    tool.terminationHandler = { _ in exited.signal() }
    try tool.run()
    if exited.wait(timeout: .now() + timeout) == .timedOut {
        if tool.isRunning { tool.terminate() }
        if exited.wait(timeout: .now() + 2) == .timedOut {
            if tool.isRunning { _ = kill(tool.processIdentifier, SIGKILL) }
            if exited.wait(timeout: .now() + 3) == .timedOut { throw UpdateFailure.processStillRunning }
        }
        throw UpdateFailure.deadline
    }
    guard tool.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
}

// Launch Services may never return an application handle. A timeout alone
// does not prove that the bundle is safe to replace. Complete at most once.
@MainActor
private final class OpenAttempt {
    private var reply: CheckedContinuation<NSRunningApplication, Error>?

    func open(_ url: URL, _ config: NSWorkspace.OpenConfiguration) async throws -> NSRunningApplication {
        try await withCheckedThrowingContinuation { continuation in
            reply = continuation
            DispatchQueue.main.asyncAfter(deadline: .now() + 45) {
                self.finish(nil, UpdateFailure.uncertainLaunch)
            }
            NSWorkspace.shared.openApplication(at: url, configuration: config) { app, error in
                DispatchQueue.main.async { self.finish(app, error) }
            }
        }
    }

    private func finish(_ app: NSRunningApplication?, _ error: Error?) {
        guard let pending = reply else { return }
        reply = nil
        if let app = app { pending.resume(returning: app) }
        else if let error = error { pending.resume(throwing: error) }
        else { pending.resume(throwing: UpdateFailure.uncertainLaunch) }
    }
}

/// The authenticated local service verifies release metadata before emitting this
/// dedicated stdout message. No web page or URL handler can specify an installer.
struct MacUpdate: Decodable {
    let path: String
    let sha256: String
    let version: String

    static var canReplace: Bool {
        let app = Bundle.main.bundleURL
        let fm = FileManager.default
        return app.pathExtension == "app" && !app.path.contains("/AppTranslocation/") &&
            !app.path.hasPrefix("/Volumes/Concentus/") &&
            fm.isWritableFile(atPath: app.deletingLastPathComponent().path) &&
            fm.isWritableFile(atPath: app.path)
    }

    private func copyApplication(from image: URL, to candidate: URL, mount: URL,
                                 progress: (String) -> Void) throws {
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: false)
        // An attach operation can time out after the read-only volume appeared.
        // Never ask hdiutil to detach the parent filesystem.
        defer {
            var parent = stat(), volume = stat()
            if lstat(mount.deletingLastPathComponent().path, &parent) == 0,
               lstat(mount.path, &volume) == 0, volume.st_dev != parent.st_dev {
                try? runUpdateTool("/usr/bin/hdiutil", ["detach", mount.path], timeout: 20)
            }
        }
        progress("mount")
        try runUpdateTool("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen",
                                      "-mountpoint", mount.path, image.path])
        let source = mount.appendingPathComponent("Concentus.app", isDirectory: true)
        guard try source.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // ditto preserves extended attributes, including quarantine.
        progress("copy")
        try runUpdateTool("/usr/bin/ditto", [source.path, candidate.path])
    }

    func prepare(in data: URL, progress: (String) -> Void) throws -> StagedUpdate {
        let fm = FileManager.default
        let app = Bundle.main.bundleURL
        let source = URL(fileURLWithPath: path)
        let directory = data.appendingPathComponent("updates", isDirectory: true)
        let file = source.deletingPathExtension().lastPathComponent
        guard Self.canReplace, let uuid = UUID(uuidString: file),
              path == directory.appendingPathComponent(uuid.uuidString.lowercased() + ".dmg").path,
              try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true,
              try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true,
              try source.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true,
              let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil,
              version.compare(installed, options: .numeric) == .orderedDescending
        else { throw CocoaError(.fileReadCorruptFile) }

        let privateMode: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
        let temp = directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: temp, withIntermediateDirectories: false, attributes: privateMode)
        // Never recursively clean a mount point if detaching the volume failed.
        let image = temp.appendingPathComponent("update.dmg")
        let mount = temp.appendingPathComponent("volume", isDirectory: true)
        defer {
            try? fm.removeItem(at: image)
            _ = rmdir(mount.path)
            _ = rmdir(temp.path)
        }
        try fm.copyItem(at: source, to: image)
        let bytes = try Data(contentsOf: image, options: .mappedIfSafe)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard digest == sha256 else { throw CocoaError(.fileReadCorruptFile) }

        // Keep the staged bundle on the installation's volume for an atomic swap.
        let staged = StagedUpdate(app: app, version: version)
        try fm.createDirectory(at: staged.folder, withIntermediateDirectories: false, attributes: privateMode)
        do {
            try copyApplication(from: image, to: staged.candidate, mount: mount, progress: progress)
            let plist = staged.candidate.appendingPathComponent("Contents/Info.plist")
            guard let info = try PropertyListSerialization.propertyList(from: Data(contentsOf: plist),
                    options: [], format: nil) as? [String: Any],
                  info["CFBundleIdentifier"] as? String == "io.github.riro-deddo.Concentus",
                  info["CFBundleExecutable"] as? String == "Concentus",
                  info["CFBundleShortVersionString"] as? String == version,
                  info["CFBundleVersion"] as? String == version else { throw CocoaError(.fileReadCorruptFile) }
            progress("signature")
            try runUpdateTool("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", staged.candidate.path])
            _ = unlink(source.path)
            return staged
        } catch UpdateFailure.processStillRunning {
            throw UpdateFailure.processStillRunning
        } catch {
            staged.discard()
            throw error
        }
    }
}

struct StagedUpdate {
    let app: URL
    let version: String
    let folder: URL
    var candidate: URL { folder.appendingPathComponent("Concentus.app", isDirectory: true) }

    init(app: URL, version: String) {
        self.app = app
        self.version = version
        self.folder = app.deletingLastPathComponent()
            .appendingPathComponent(".concentus-" + UUID().uuidString, isDirectory: true)
    }

    // Exchange whole bundles; never overwrite the running signed executable.
    // The same operation restores the original even after a failed launch.
    func exchange() throws {
        guard renamex_np(app.path, candidate.path, UInt32(RENAME_SWAP)) == 0 else {
            throw CocoaError(.fileWriteNoPermission)
        }
    }

    // A freshly launched app proves that its embedded service and WebKit are
    // responsive before we discard the old bundle. No code runs via a shell.
    @MainActor
    func relaunch(in data: URL, expecting expected: String, smoke: Bool) async throws {
        let nonce = UUID().uuidString
        let receipt = data.appendingPathComponent(".restart-" + nonce)
        defer { try? FileManager.default.removeItem(at: receipt) }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        configuration.allowsRunningApplicationSubstitution = false
        var env = ["CONCENTUS_RESTART_ID": nonce]
        if smoke {
            env["GITHUB_ACTIONS"] = "true"
            env["CONCENTUS_OFFLINE"] = "1"
            configuration.arguments = ["--desktop-smoke", "--verify-relaunch"]
        }
        configuration.environment = env
        let child = try await OpenAttempt().open(app, configuration)
        guard child.processIdentifier != getpid() else { throw CocoaError(.executableLoad) }
        let expectedAck = Data("\(child.processIdentifier) \(expected)".utf8)
        let end = ProcessInfo.processInfo.systemUptime + (smoke ? 100 : 75)
        while true {
            if (try? Data(contentsOf: receipt)) == expectedAck {
                if !smoke && child.isTerminated { throw CocoaError(.executableLoad) }
                if smoke {
                    for _ in 0..<150 where !child.isTerminated { try await Task.sleep(nanoseconds: 100_000_000) }
                    if !child.isTerminated { throw UpdateFailure.uncertainLaunch }
                }
                return
            }
            if child.isTerminated {
                // The smoke child can atomically publish the receipt between
                // our last read and this exit observation.
                if smoke && (try? Data(contentsOf: receipt)) == expectedAck { return }
                break
            }
            if ProcessInfo.processInfo.systemUptime >= end { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        if !child.isTerminated {
            child.terminate()
            for _ in 0..<60 where !child.isTerminated { try await Task.sleep(nanoseconds: 100_000_000) }
        }
        if !child.isTerminated { throw UpdateFailure.uncertainLaunch }
        throw CocoaError(.executableLoad)
    }

    func discard() { try? FileManager.default.removeItem(at: folder) }
}
