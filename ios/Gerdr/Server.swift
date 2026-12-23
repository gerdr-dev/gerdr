import Foundation
import CryptoKit
import Network
import Security

/// Which Gerdr the App connects to: its remote-access address (Settings → Remote access, `https://…`). The App
/// carries nobody's domain (everyone connects to their own computer), so the first launch asks for it.
/// Same rules as android/…/Server.kt.
enum Server {
    private static let key = "origin"
    private static let recentKey = "recentOrigins"

    /// Parse what the person typed: a bare address (`gerdr.example.com`, with or without https) or a pairing link
    /// (`https://host/?pair=CODE`, from the settings QR / `gerdr remote pair`). The latter is loaded once as is: the
    /// server (remoteGuard's enterPair) swaps `?pair=` for the device cookie and cleans the address.
    static func parse(_ input: String) -> URL? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.contains("://") { s = "https://" + s }
        guard let u = URL(string: s), let sc = u.scheme?.lowercased(), sc == "https" || sc == "http",
              let h = u.host, !h.isEmpty, u.user == nil, u.password == nil else { return nil }
        return u
    }

    /// `scheme://host[:port]`, default ports left out: the bridge compares origins in exactly this form, and so does
    /// the page's `location.origin`.
    static func origin(_ u: URL) -> String {
        let sc = (u.scheme ?? "https").lowercased()
        return format(scheme: sc, host: u.host ?? "", port: u.port ?? 0)
    }

    static func format(scheme: String, host: String, port: Int) -> String {
        let sc = scheme.lowercased()
        let def = (sc == "https" && port == 443) || (sc == "http" && port == 80)
        return "\(sc)://\(host.lowercased())" + (port == 0 || def ? "" : ":\(port)")
    }

    static func load() -> URL? { UserDefaults.standard.string(forKey: key).flatMap(URL.init(string:)) }

    /// Include the active address saved by earlier versions. Pairing links are used once and only the origin is saved.
    static func recent() -> [String] {
        let defaults = UserDefaults.standard
        let active = defaults.string(forKey: key)
        let saved = defaults.stringArray(forKey: recentKey) ?? []
        guard let active else { return saved }
        return [active] + saved.filter { $0 != active }
    }

    static func save(_ origin: String) {
        let defaults = UserDefaults.standard
        defaults.set([origin] + recent().filter { $0 != origin }, forKey: recentKey)
        defaults.set(origin, forKey: key)
    }

    /// Local / LAN addresses: only while debugging (a build pointed at `make dev`). The navigation lock lets these
    /// through and sends everything else to Safari, or one tap on a link in an agent's reply would replace the App
    /// with someone else's page.
    static func isLocalHost(_ host: String?) -> Bool {
        guard let host, !host.isEmpty else { return false }
        if host == "localhost" || host.hasSuffix(".local") { return true }
        let p = host.split(separator: ".").compactMap { Int($0) }
        guard p.count == 4 else { return false }
        return p[0] == 10 || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 192 && p[1] == 168)
            || isTailnet(host)
    }

    /// A tailnet address (Tailscale's 100.64/10): the Mac's LAN port also answers there, through the phone's VPN
    /// from anywhere. LanRoute must not pin these to Wi-Fi: the VPN is its own interface, and Wi-Fi goes around it.
    static func isTailnet(_ host: String) -> Bool {
        let p = host.split(separator: ".").compactMap { Int($0) }
        return p.count == 4 && p[0] == 100 && (64...127).contains(p[1])
    }

    /// A global IPv6 address (2000::/3): the Mac's LAN port also answers there from anywhere with IPv6, when its
    /// router lets inbound IPv6 through. Like a tailnet address, LanRoute doesn't pin it to Wi-Fi: out of the house
    /// it is reached over cellular. Not in isLocalHost, which is also the navigation lock.
    static func isGlobalV6(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard h.contains(":"), let a = IPv6Address(h) else { return false }
        return a.rawValue[0] & 0xE0 == 0x20
    }
}

/// A Gerdr reached without a domain or a CA certificate: the phone came in on its peer port, whose self-signed
/// certificate is pinned by fingerprint (docs/dev/MULTIHOST.md "Phones without a domain", docs/dev/IOS.md "Pinned
/// servers"). The origin is `https://<host>`, a name that never resolves (`<fp>.gerdr.invalid`) or the relay's name for
/// this computer; LanRoute takes every connection to it and dials a direct address that passed the pin, else the relay.
/// Saved per host next to the plain origin list, so the picker and the WebView know a saved origin is one of these.
struct Pinned: Codable, Equatable {
    /// The origin's name (the link's `host=`, the server's AppHost)
    var host: String
    /// base32 of SHA-256 over the leaf certificate (Pin.fingerprint)
    var fp: String
    /// The peer port's direct addresses, `ip:port` / `[v6]:port`, as the link and `/api/remote/lan` give them
    var addrs: [String]
    /// The relay's address (`host:port`), plain TCP; the WebView's TLS asks it for `host` by SNI
    var relay: String?
    /// The computer's name, for the server list
    var name: String?
    /// The computer's Gerdr Connect device (paired through Connect: the link's `connect=`): LanRoute's way there
    /// after the direct addresses and before the relay (GConnect)
    var connect: String?

    var origin: String { "https://" + host }

    private static let prefix = "pinned."

    static func load(host: String?) -> Pinned? {
        guard let host, !host.isEmpty, let d = UserDefaults.standard.data(forKey: prefix + host.lowercased()) else { return nil }
        return try? JSONDecoder().decode(Pinned.self, from: d)
    }

    /// Is h this server: its host, or `8765.<host>`, where the computer shows its local port 8765 in a frame
    /// (docs/dev/REMOTE.md "Frames inside the page"): same computer, same certificate. The server only offers those to
    /// an App whose User-Agent says it knows them (WebViewController, "GerdrPortFrames/"). Android: Pinned.base.
    static func covers(_ h: String, host: String) -> Bool {
        if h == host { return true }
        guard h.hasSuffix("." + host) else { return false }
        let label = String(h.dropLast(host.count + 1))
        guard let p = Int(label), (1024...65535).contains(p) else { return false }
        return String(p) == label
    }

    func save() {
        if let d = try? JSONEncoder().encode(self) { UserDefaults.standard.set(d, forKey: Self.prefix + host) }
    }

    /// The pairing link from the computer's QR code (`POST /api/remote/pair-code`, remote.PeerInvite.AppLink):
    /// `gerdr://<addr>/?pair=<code>&fp=<fp>&host=<name>&also=<addr>…&relay=<host:port>&name=<computer>`, `<addr>` = `-`
    /// when the computer has no address of its own; `&connect=<device>` when it came through Gerdr Connect
    /// (GConnect). Returns the entry and what to load first: `https://<host>/?pair=`, so the server's own pairing
    /// flow (remoteGuard's enterPair) sets the device cookie for that origin.
    /// A console's invite (`peer=` instead of `pair=`) isn't for the App and gives nil.
    static func parseLink(_ input: String) -> (Pinned, URL)? {
        let s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.lowercased().hasPrefix("gerdr://") else { return nil }
        let rest = s.dropFirst("gerdr://".count)
        // The address by hand: URL's own host parsing has opinions about `-` and bracketed IPv6 with ports
        let end = rest.firstIndex(where: { $0 == "/" || $0 == "?" }) ?? rest.endIndex
        let first = String(rest[..<end])
        guard let q = rest.firstIndex(of: "?") else { return nil }
        // Form encoding as Go's url.Values writes it (`+` for a space), which URLComponents doesn't undo
        let items = rest[rest.index(after: q)...].split(separator: "&").map { kv -> URLQueryItem in
            let parts = kv.split(separator: "=", maxSplits: 1).map {
                $0.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? String($0)
            }
            return URLQueryItem(name: parts[0], value: parts.count > 1 ? parts[1] : "")
        }
        func one(_ k: String) -> String? { items.first { $0.name == k }?.value.flatMap { $0.isEmpty ? nil : $0 } }
        guard let code = one("pair"), let fp = one("fp")?.lowercased(), Pin.valid(fp),
              let host = one("host")?.lowercased(), host.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }),
              !host.hasPrefix("."), host.contains(".") else { return nil }
        let addrs = ([first] + items.filter { $0.name == "also" }.compactMap(\.value)).filter { $0 != "-" && Self.direct($0) != nil }
        let relay = one("relay").flatMap { Self.direct($0) != nil ? $0 : nil }
        let connect = one("connect").flatMap { c in c.count == 16 && c.allSatisfy({ ("a"..."z").contains($0) || ("2"..."7").contains($0) }) ? c : nil }
        var start = URLComponents()
        start.scheme = "https"
        start.host = host
        start.path = "/"
        start.queryItems = [URLQueryItem(name: "pair", value: code)]
        guard let u = start.url else { return nil }
        return (Pinned(host: host, fp: fp, addrs: addrs, relay: relay, name: one("name"), connect: connect), u)
    }

    /// `https://<addr>/` for an `ip:port` address; nil if it isn't one.
    static func direct(_ addr: String) -> URL? {
        guard let u = URL(string: "https://" + addr + "/"), let h = u.host, !h.isEmpty, u.port != nil, u.user == nil
        else { return nil }
        return u
    }

    /// Whether WebKit can route this origin through LanRoute's proxy: iOS 17+ (proxyConfigurations), and not the
    /// Simulator, where any proxy configuration fails before connecting (docs/dev/IOS.md "LAN routing"). Where it
    /// can't, the WebView opens a direct address itself (WebViewController), since the origin's name resolves nowhere.
    static var webKitProxy: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        if #available(iOS 17.0, *) { return true }
        return false
        #endif
    }
}

/// Certificate fingerprints, as the server names them (remote.PeerFingerprint): base32 (RFC 4648, no padding, lower
/// case) of SHA-256 over the leaf certificate's DER, 52 characters.
enum Pin {
    static func valid(_ fp: String) -> Bool {
        fp.count == 52 && fp.allSatisfy { ("a"..."z").contains($0) || ("2"..."7").contains($0) }
    }

    /// The leaf's fingerprint, or nil if the trust has no certificate. The chain isn't evaluated: the pin is the check.
    static func fingerprint(_ trust: SecTrust) -> String? {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else { return nil }
        return base32(Data(SHA256.hash(data: SecCertificateCopyData(leaf) as Data)))
    }

    static func base32(_ d: Data) -> String {
        let abc = Array("abcdefghijklmnopqrstuvwxyz234567")
        var out = "", buf = 0, bits = 0
        for b in d {
            buf = (buf << 8) | Int(b)
            bits += 8
            while bits >= 5 {
                out.append(abc[(buf >> (bits - 5)) & 31])
                bits -= 5
            }
            buf &= (1 << bits) - 1 // only the bits not written yet, or it overflows after a few bytes
        }
        if bits > 0 { out.append(abc[(buf << (5 - bits)) & 31]) }
        return out
    }
}
