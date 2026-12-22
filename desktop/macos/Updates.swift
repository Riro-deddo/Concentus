import AppKit
import CryptoKit
import Darwin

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

    private func run(_ executable: String, _ arguments: [String]) throws {
        let tool = Process()
        tool.executableURL = URL(fileURLWithPath: executable)
        tool.arguments = arguments
        tool.standardInput = FileHandle.nullDevice
        tool.standardOutput = FileHandle.nullDevice
        tool.standardError = FileHandle.nullDevice
        try tool.run()
        tool.waitUntilExit()
        guard tool.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
    }

    private func copyApplication(from image: URL, to candidate: URL, mount: URL) throws {
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: false)
        try run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen",
                                      "-mountpoint", mount.path, image.path])
        defer { try? run("/usr/bin/hdiutil", ["detach", mount.path]) }
        let source = mount.appendingPathComponent("Concentus.app", isDirectory: true)
        guard try source.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // ditto preserves extended attributes, including quarantine.
        try run("/usr/bin/ditto", [source.path, candidate.path])
    }

    func prepare(in data: URL) throws -> StagedUpdate {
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
            try copyApplication(from: image, to: staged.candidate, mount: mount)
            let plist = staged.candidate.appendingPathComponent("Contents/Info.plist")
            guard let info = try PropertyListSerialization.propertyList(from: Data(contentsOf: plist),
                    options: [], format: nil) as? [String: Any],
                  info["CFBundleIdentifier"] as? String == "io.github.riro-deddo.Concentus",
                  info["CFBundleExecutable"] as? String == "Concentus",
                  info["CFBundleShortVersionString"] as? String == version,
                  info["CFBundleVersion"] as? String == version else { throw CocoaError(.fileReadCorruptFile) }
            try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", staged.candidate.path])
            _ = unlink(source.path)
            return staged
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
        let child = try await NSWorkspace.shared.openApplication(at: app, configuration: configuration)
        guard child.processIdentifier != getpid() else { throw CocoaError(.executableLoad) }
        let expectedAck = Data("\(child.processIdentifier) \(expected)".utf8)
        for _ in 0..<600 {
            if (try? Data(contentsOf: receipt)) == expectedAck { return }
            if child.isTerminated { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        if !child.isTerminated {
            child.terminate()
            for _ in 0..<60 where !child.isTerminated { try await Task.sleep(nanoseconds: 100_000_000) }
        }
        throw CocoaError(.executableLoad)
    }

    func discard() { try? FileManager.default.removeItem(at: folder) }
}
