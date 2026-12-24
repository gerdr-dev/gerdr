import CryptoKit
import Foundation
import Security

/// A notice from one of this phone's computers (docs/dev/IOS.md "Notifications"; the other half is
/// internal/server/apppush.go). It comes through a relay of ours and Apple's servers, so the computer seals it with a
/// key this phone made for that computer. Compiled into the App, which makes the keys, and into its notification
/// extension, which opens what arrives.
struct Notice: Decodable {
    /// waiting | done | error; verify: no more until this phone has verified again; test
    let status: String
    let session: String?
    let agent: String?
    let title: String?
    let text: String?

    /// Title and body, worded like the Android App's (NoticeService.show): what happened first, then which
    /// conversation, as a row of these is cut off on the right.
    var words: (title: String, body: String) {
        let said = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        switch status {
        case "test":
            return (L("Gerdr 通知试一下", "Gerdr test notification"), L("看到这条就说明通知是通的", "If you can see this, notifications work"))
        case "verify":
            return (L("Gerdr 要你验证一次", "Gerdr needs you to verify"), L("打开 App 验证，验完接着收通知", "Open the App and verify to keep getting notifications"))
        case "waiting":
            return (named(L("在等你", "Waiting for you")), said.isEmpty ? L("要你批准或回答问题", "It needs your approval or an answer") : said)
        case "error":
            return (named(L("出错了", "Error")), said.isEmpty ? L("回来看一眼", "Have a look") : said)
        default:
            return (named(L("完成", "Done")), said)
        }
    }

    private func named(_ what: String) -> String {
        if let title, !title.isEmpty { return "\(what) · \(title)" }
        guard let agent, !agent.isEmpty else { return what }
        return L("\(agent) \(what)", "\(agent) · \(what)")
    }
}

/// The keys notices are sealed with, one per computer, in a part of the Keychain the App and the extension share.
enum NoticeKey {
    private static let service = "io.github.zbysir.gerdr.notice"

    /// That part is the extension's own Keychain group, which the App's entitlements add to the App's. Its name starts
    /// with the signing team, which only the build knows (Info.plist, project.yml).
    private static var base: [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let g = Bundle.main.object(forInfoDictionaryKey: "GerdrNoticeGroup") as? String, !g.isEmpty {
            q[kSecAttrAccessGroup as String] = g
        }
        return q
    }

    /// The key for a computer (its saved origin), made on first use. `name` is what the person calls it: a notice says
    /// which computer it is from when there are several.
    static func of(server: String, name: String) throws -> Data {
        var q = base
        q[kSecAttrAccount as String] = server
        var get = q
        get[kSecReturnData as String] = true
        var out: CFTypeRef?
        if SecItemCopyMatching(get as CFDictionary, &out) == errSecSuccess, let key = out as? Data, key.count == 32 {
            SecItemUpdate(q as CFDictionary, [kSecAttrLabel as String: name] as CFDictionary)
            return key
        }
        let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        SecItemDelete(q as CFDictionary)
        q[kSecAttrLabel as String] = name
        q[kSecValueData as String] = key
        // Notices arrive on a locked phone too; not in backups, a new phone makes its own
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let st = SecItemAdd(q as CFDictionary, nil)
        guard st == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(st)) }
        return key
    }

    /// What is in a box, and whose key opened it. The push doesn't say which computer sent it (that would be for the
    /// relay to read), so every key is tried; there are a handful. `from` names the computer when there are several.
    static func open(_ box: String) -> (notice: Notice, server: String, from: String?)? {
        guard let d = Data(base64Encoded: box), let sealed = try? AES.GCM.SealedBox(combined: d) else { return nil }
        var q = base
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        q[kSecReturnAttributes as String] = true
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return nil }
        for i in items {
            guard let key = i[kSecValueData as String] as? Data, let server = i[kSecAttrAccount as String] as? String,
                  let plain = try? AES.GCM.open(sealed, using: SymmetricKey(data: key)),
                  let n = try? JSONDecoder().decode(Notice.self, from: plain) else { continue }
            return (n, server, items.count > 1 ? i[kSecAttrLabel as String] as? String : nil)
        }
        return nil
    }
}
