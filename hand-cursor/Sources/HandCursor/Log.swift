import Foundation

/// Small append-only log at ~/Library/Logs/HandCursor.log (permissions, pinches, ratios),
/// so problems can be diagnosed without running the app from a terminal.
enum Log {
    private static let queue = DispatchQueue(label: "hand-cursor.log")
    private static let url: URL = {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("HandCursor.log")
    }()
    private static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        return f
    }()

    static func write(_ message: String) {
        let line = "\(formatter.string(from: Date())) \(message)\n"
        queue.async {
            if let h = try? FileHandle(forWritingTo: url) {
                h.seekToEndOfFile()
                h.write(Data(line.utf8))
                try? h.close()
            } else {
                try? Data(line.utf8).write(to: url)
            }
        }
    }

    /// Starts a fresh log on launch.
    static func reset() {
        queue.sync { try? FileManager.default.removeItem(at: url) }
    }
}
