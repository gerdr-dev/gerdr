import Foundation
import UIKit
#if canImport(Gconnect)
import Gconnect
#endif

/// Gerdr Connect on the phone (docs/dev/CONNECT.md "Phones"), the iOS half of android/…/GConnect.kt: the Go library
/// from mobile/gconnect (gomobile, `make gconnect-ios` → Frameworks/Gconnect.xcframework) signs this phone in with
/// Google, lists the account's computers, pairs with one by the code on its screen and carries connections to it
/// through NAT hole punching or the TURN relay.
///
/// After pairing a computer is an ordinary pinned server (Pinned) that also names its Connect device; LanRoute sends
/// the WebView's connections there through [forward]'s local port when no direct address answers. Where WebKit has
/// no proxy (before iOS 17, the Simulator) the WebView opens that port itself (WebViewController.init), at the same
/// port every launch ([stablePort]). The WebView's TLS, pinned to the computer's certificate, goes end to end.
///
/// `make ios-typecheck` checks against the Mac Catalyst SDK, which has no Gconnect: there every call fails as "not
/// built in". Xcode builds the real one.
enum GConnect {
    static let notBuilt = NSError(domain: "gerdr", code: 1, userInfo: [NSLocalizedDescriptionKey: "Gerdr Connect isn't built into this App"])

    /// A session came up or moved to another relay: [path] may say something else. Posted on any thread.
    static let pathChanged = Notification.Name("gerdr.connectPath")

    #if canImport(Gconnect)
    private static var made: GconnectNode?
    private static let lock = NSLock()
    private static let listener = PathListener() // Go keeps no reference Swift counts

    private final class PathListener: NSObject, GconnectPathListenerProtocol {
        func pathChanged(_ device: String?) { NotificationCenter.default.post(name: GConnect.pathChanged, object: nil) }
    }

    /// One node per process, started on first use; its identity lives in Application Support/connect.
    static func node() -> GconnectNode? {
        lock.lock()
        defer { lock.unlock() }
        if let made { return made }
        let fm = FileManager.default
        guard let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let dir = base.appendingPathComponent("connect", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var server = ""
        #if DEBUG
        // Debug builds only: another control plane (a local one for the Simulator),
        // `simctl launch <udid> <bundle id> -connectServer http://…` or `defaults write … connectServer`
        server = UserDefaults.standard.string(forKey: "connectServer") ?? ""
        #endif
        let n = GconnectNewNode(dir.path, server, UIDevice.current.model)
        n?.setPathListener(listener)
        do { try n?.start() } catch { NSLog("GConnect: start: %@", error.localizedDescription) }
        made = n
        return n
    }
    #endif

    /// `{signedIn, email, connected, devices: [{id, name, kind, online}], …}` (gconnect's Status)
    static func status() -> [String: Any] {
        #if canImport(Gconnect)
        guard let s = node()?.status(), let d = s.data(using: .utf8),
              let m = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return m
        #else
        return [:]
        #endif
    }

    /// Begin signing in: the address to open in a browser (ASWebAuthenticationSession; Google refuses WebViews).
    static func loginStart() throws -> String {
        #if canImport(Gconnect)
        guard let n = node() else { throw notBuilt }
        var err: NSError?
        let u = n.loginStart(&err)
        if let err { throw err }
        return u
        #else
        throw notBuilt
        #endif
    }

    /// Blocks until the sign-in finished or failed. Call off the main thread.
    static func loginWait(timeout: TimeInterval) throws {
        #if canImport(Gconnect)
        guard let n = node() else { throw notBuilt }
        try n.loginWait(Int(timeout * 1000))
        #else
        throw notBuilt
        #endif
    }

    static func loginCancel() {
        #if canImport(Gconnect)
        node()?.loginCancel()
        #endif
    }

    /// Sign this phone out and remove it from the account.
    static func logout() throws {
        #if canImport(Gconnect)
        guard let n = node() else { throw notBuilt }
        try n.logout(true)
        #else
        throw notBuilt
        #endif
    }

    /// The pairing exchange with a computer by the code on its screen: its phone pairing link (`gerdr://…`).
    /// Blocks; call off the main thread.
    static func pair(device: String, code: String) throws -> String {
        #if canImport(Gconnect)
        guard let n = node() else { throw notBuilt }
        var err: NSError?
        let link = n.pair(device, code: code, timeoutMs: 30_000, error: &err)
        if let err { throw err }
        return link
        #else
        throw notBuilt
        #endif
    }

    /// How the session to device goes now: "direct", "relay" (Connect's TURN) or "" (none).
    static func path(_ device: String) -> String {
        #if canImport(Gconnect)
        return started()?.path(device) ?? ""
        #else
        return ""
        #endif
    }

    /// The phone switched networks: check the control plane's socket now instead of finding out from a timeout.
    static func networkChanged() {
        #if canImport(Gconnect)
        started()?.networkChanged()
        #endif
    }

    /// Back in the foreground: iOS may have taken the node's listening ports away while the App was suspended.
    static func resume() {
        #if canImport(Gconnect)
        started()?.resume()
        #endif
    }

    #if canImport(Gconnect)
    /// The node if something already needed it: a network change is no reason to start one
    private static func started() -> GconnectNode? {
        lock.lock()
        defer { lock.unlock() }
        return made
    }
    #endif

    /// A local port carrying connections to device, or nil when Connect can't reach it within timeout (not signed
    /// in, the computer offline, nothing gets through). Blocks: LanRoute calls it off its queue.
    static func forward(_ device: String, timeout: TimeInterval) -> UInt16? {
        #if canImport(Gconnect)
        guard let n = node() else { return nil }
        do {
            try n.reach(device, timeoutMs: Int(timeout * 1000))
            var port = 0
            try n.forward(device, ret0_: &port)
            return UInt16(exactly: port)
        } catch {
            NSLog("GConnect: can't reach %@: %@", device, error.localizedDescription)
            return nil
        }
        #else
        return nil
        #endif
    }

    /// The local port for device, the same one as last launch when it's free (so a WebView opening it directly
    /// keeps its origin, and its sign-in). Doesn't wait for the computer: connections through it wait themselves.
    static func stablePort(_ device: String) -> UInt16? {
        #if canImport(Gconnect)
        guard let n = node() else { return nil }
        let key = "connectPort." + device
        var port = 0
        do {
            try n.forward(at: device, port: UserDefaults.standard.integer(forKey: key), ret0_: &port)
        } catch {
            NSLog("GConnect: no port for %@: %@", device, error.localizedDescription)
            return nil
        }
        UserDefaults.standard.set(port, forKey: key)
        return UInt16(exactly: port)
        #else
        return nil
        #endif
    }
}
