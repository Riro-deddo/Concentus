import Foundation

@main
struct UpdateDeadlineCheck {
    static func main() async throws {
        try await Task.detached {
            try runUpdateTool("/usr/bin/true", [])
            let start = ProcessInfo.processInfo.systemUptime
            do {
                try runUpdateTool("/bin/sleep", ["30"], timeout: 0.25)
                fatalError("A stalled update helper was accepted")
            } catch UpdateFailure.deadline {}
            precondition(ProcessInfo.processInfo.systemUptime - start < 8)
        }.value
        print("A stalled update helper was stopped within its deadline.")
    }
}
