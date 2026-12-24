import UIKit
import UserNotifications

/// Notifications while the App isn't running (docs/dev/IOS.md "Notifications"): the permission, this App's push token,
/// and what a tap on one does. What a computer needs to send them goes to it through its page (WebViewController's
/// `notify`, ui/src/lib/android.ts); what arrives is opened by the extension (Notice/).
final class Push: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Push()

    /// Built with notifications (GERDR_PUSH in Config.xcconfig)? Without, the page is told there are none: it neither has
    /// iOS ask for them nor shows the switch
    static let available = Bundle.main.object(forInfoDictionaryKey: "GerdrPush") as? String == "YES"

    /// The server whose page is on show and signed in: it has its own card for what happens there
    var front: String?

    /// A notice was tapped: its server, and its conversation. One that started the App comes before there is a screen.
    var onTap: ((String, String?) -> Void)? {
        didSet {
            guard let onTap, let t = tapped else { return }
            tapped = nil
            onTap(t.0, t.1)
        }
    }
    private var tapped: (String, String?)?

    // MARK: the switch, per computer: on unless turned off

    private static let offKey = "noticesOff"

    static func on(_ server: String) -> Bool { !(UserDefaults.standard.stringArray(forKey: offKey) ?? []).contains(server) }

    static func set(_ server: String, on: Bool) {
        let off = (UserDefaults.standard.stringArray(forKey: offKey) ?? []).filter { $0 != server }
        UserDefaults.standard.set(on ? off : off + [server], forKey: offKey)
    }

    // MARK: permission and token

    private var token: String?
    private var waiting: [(Result<String, Error>) -> Void] = []

    /// Where notifications stand for a server, as the page's `notify` message: `on`, `perm` (iOS allows them), `denied`
    /// (it was asked and said no: only iOS's settings can change that), `error`, and `push`, what the computer needs.
    /// Tells at once, and again when iOS has given the token, which takes the network.
    /// ask: bring up iOS's own question if it was never asked.
    func state(server: String, name: String, ask: Bool, tell: @escaping ([String: Any]) -> Void) {
        let center = UNUserNotificationCenter.current()
        let on = Push.on(server)
        center.getNotificationSettings { s in
            DispatchQueue.main.async {
                if s.authorizationStatus == .notDetermined, on, ask {
                    center.requestAuthorization(options: [.alert, .sound]) { _, _ in
                        DispatchQueue.main.async { self.state(server: server, name: name, ask: false, tell: tell) }
                    }
                    return
                }
                let perm = [.authorized, .provisional, .ephemeral].contains(s.authorizationStatus)
                var m: [String: Any] = ["t": "notify", "on": on, "perm": perm, "denied": s.authorizationStatus == .denied]
                guard on, perm else { return tell(m) }
                if self.token == nil { tell(m) }
                self.register { r in
                    do {
                        let key = try NoticeKey.of(server: server, name: name)
                        m["push"] = ["token": try r.get(), "key": key.base64EncodedString(), "lang": L("zh", "en")]
                    } catch {
                        m["error"] = error.localizedDescription
                    }
                    tell(m)
                }
            }
        }
    }

    /// The token names this App on this phone. iOS may change it, so it is asked for once every launch.
    private func register(_ done: @escaping (Result<String, Error>) -> Void) {
        if let token { return done(.success(token)) }
        waiting.append(done)
        UIApplication.shared.registerForRemoteNotifications()
    }

    func registered(_ r: Result<Data, Error>) {
        let hex = r.map { $0.map { String(format: "%02x", $0) }.joined() }
        token = try? hex.get()
        let w = waiting
        waiting = []
        w.forEach { $0(hex) }
    }

    /// Takes back what a conversation said while the person was away: they have it in front of them now
    func drop(server: String, session: String) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { all in
            let seen = all.filter {
                let u = $0.request.content.userInfo
                return u["server"] as? String == server && u["session"] as? String == session
            }
            center.removeDeliveredNotifications(withIdentifiers: seen.map(\.request.identifier))
        }
    }

    // MARK: UNUserNotificationCenterDelegate

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void) {
        let u = n.request.content.userInfo
        let quiet = u["server"] as? String == front && front != nil && u["status"] as? String != "test"
        show(quiet ? [] : [.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        let u = r.notification.request.content.userInfo
        if let server = u["server"] as? String {
            let session = (u["session"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            if let onTap { onTap(server, session) } else { tapped = (server, session) }
        }
        done()
    }
}
