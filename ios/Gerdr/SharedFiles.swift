import Foundation
import UniformTypeIdentifiers

/// Files other apps gave Gerdr (the share sheet's "Open in Gerdr"; Info.plist's document types). Android's
/// SharedFiles.kt is the same thing: the page is told what came (`share`), asks which conversation it is for, then reads
/// the bytes and uploads them like a picked file (ui lib/share.ts).
///
/// Android's page reads them from an address the shell answers on the page's own origin. WKWebView has no such thing: it
/// intercepts only custom schemes, and a fetch of one from an https page fails in WebKit (tried), besides the page's
/// `connect-src 'self'`. So here they do cross the bridge, a piece at a time as the page asks (`read`): never more than
/// one piece as a string, however big the file.
final class SharedFiles {
    static let shared = SharedFiles()
    private static let piece = 1 << 20

    private struct Item {
        let id: String
        let url: URL
        let size: Int
        let mime: String
    }

    private var items: [Item] = [] // main thread
    private let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Shared", isDirectory: true)
    private let reading = DispatchQueue(label: "gerdr.share")

    private init() {
        try? FileManager.default.removeItem(at: dir) // copies from a run that ended before they were taken
    }

    /// iOS puts the copy it makes for us in Documents/Inbox or, seen on iOS 26, tmp/<bundle id>-Inbox, and leaves it there.
    private func isOurCopy(_ u: URL) -> Bool {
        let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path
        return u.resolvingSymlinksInPath().path.hasPrefix(home + "/") && u.deletingLastPathComponent().lastPathComponent.hasSuffix("Inbox")
    }

    /// Take what iOS handed over: its copy is moved to a folder of ours, or every share would leave one behind; anything
    /// else is copied. False = none could be read.
    func add(_ urls: [URL]) -> Bool {
        var any = false
        for u in urls where u.isFileURL {
            let scoped = u.startAccessingSecurityScopedResource()
            defer { if scoped { u.stopAccessingSecurityScopedResource() } }
            let id = UUID().uuidString
            let to = dir.appendingPathComponent(id, isDirectory: true)
            let file = to.appendingPathComponent(u.lastPathComponent)
            let fm = FileManager.default
            do {
                try fm.createDirectory(at: to, withIntermediateDirectories: true)
                if isOurCopy(u) { try fm.moveItem(at: u, to: file) } else { try fm.copyItem(at: u, to: file) }
                let v = try file.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
                guard v.isDirectory != true else { throw CocoaError(.fileReadUnknown) } // a package (.pages as a folder)
                let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                items.append(Item(id: id, url: file, size: v.fileSize ?? -1, mime: mime))
                any = true
            } catch {
                NSLog("SharedFiles: can't take a file: %@", error.localizedDescription)
                try? fm.removeItem(at: to)
            }
        }
        return any
    }

    /// The page's message with everything still waiting; nil = nothing is.
    func message(server: String) -> [String: Any]? {
        guard !items.isEmpty else { return nil }
        return ["t": "share", "pieces": true, "server": server, "text": "",
                "items": items.map { ["id": $0.id, "name": $0.url.lastPathComponent, "size": $0.size, "mime": $0.mime] as [String: Any] }]
    }

    /// The page has these (attached, or the person said no): delete the copies.
    func done(_ ids: [String]) {
        for i in items where ids.contains(i.id) { try? FileManager.default.removeItem(at: i.url.deletingLastPathComponent()) }
        items.removeAll { ids.contains($0.id) }
    }

    /// One piece of a file from `at` on, as the page's answer `shareData`: base64 `data`, empty at the end, none when the
    /// file can't be read. `then` on the main thread.
    func read(_ id: String, at: Int, then: @escaping ([String: Any]) -> Void) {
        let url = items.first { $0.id == id }?.url
        reading.async {
            var m: [String: Any] = ["t": "shareData", "id": id, "at": at]
            if let url, at >= 0, let h = try? FileHandle(forReadingFrom: url) {
                defer { try? h.close() }
                if (try? h.seek(toOffset: UInt64(at))) != nil, let d = try? h.read(upToCount: Self.piece) ?? Data() {
                    m["data"] = d.base64EncodedString()
                }
            }
            DispatchQueue.main.async { then(m) }
        }
    }
}
