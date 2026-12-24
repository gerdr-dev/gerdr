import AuthenticationServices
import UIKit

/// The "Gerdr Connect" screen, opened from Add server (docs/dev/CONNECT.md "Phones"; android/…/ConnectScreen.kt):
/// sign this phone in with Google, list the account's computers, pair with one by the 8-digit code its screen shows
/// (Settings → Remote access → Gerdr Connect → Show a pairing code). Pairing ends in the computer's phone pairing
/// link, which [onLink] takes like a scanned QR code; after that the computer is a pinned server reached through
/// Connect.
///
/// Signing in goes through ASWebAuthenticationSession (Google refuses WebViews). It comes back to a loopback port the
/// Go node listens on, not to a URL scheme, so the session never completes by itself: once the node says the
/// sign-in is done, this cancels it, which closes the sheet.
final class ConnectViewController: UIViewController, ASWebAuthenticationPresentationContextProviding {
    private let onLink: (String) -> Void
    private let stack = UIStackView()
    private var timer: Timer?
    private var last = ""
    private var session: ASWebAuthenticationSession?
    private var signingIn = false
    private var busy = false
    private var error = ""
    #if DEBUG
    /// `simctl launch … -connectAuto <code>`: sign in and pair with the first computer online by that code, with
    /// nothing to tap (the Simulator has no way to tap from the command line)
    private var auto = UserDefaults.standard.string(forKey: "connectAuto")
    #endif

    init(onLink: @escaping (String) -> Void) {
        self.onLink = onLink
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Gerdr Connect"
        view.backgroundColor = Look.bg
        stack.axis = .vertical
        stack.spacing = 12
        let card = Look.card([stack])
        Look.center(card, in: view)
        render()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        poll()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.poll() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        timer?.invalidate()
        timer = nil
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        view.window ?? ASPresentationAnchor()
    }

    private func poll() {
        DispatchQueue.global(qos: .userInitiated).async {
            let st = GConnect.status()
            let s = (try? JSONSerialization.data(withJSONObject: st, options: .sortedKeys)).map { String(decoding: $0, as: UTF8.self) } ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let self, s != self.last else { return }
                self.last = s
                self.render()
            }
        }
    }

    private var status: [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(last.utf8)) as? [String: Any]) ?? [:]
    }

    private func render() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let st = status
        stack.addArrangedSubview(Look.label(L(
            "用你那几台电脑登录的同一个 Google 账号登录。每台电脑第一次连要输一次它屏幕上的配对码（设置 → 远程访问 → Gerdr Connect → 显示配对码）。",
            "Sign in with the Google account your computers use. Each computer asks once for the code on its screen (Settings → Remote access → Gerdr Connect → Show a pairing code)."),
            size: 13, color: Look.muted))
        if st["signedIn"] as? Bool != true {
            if signingIn {
                stack.addArrangedSubview(Look.label(L("在浏览器里登录…", "Signing in in the browser…"), size: 13, color: Look.muted))
                stack.addArrangedSubview(Look.button(L("取消", "Cancel")) { [weak self] in self?.cancelSignIn() })
            } else {
                stack.addArrangedSubview(Look.button(L("用 Google 登录", "Sign in with Google"), primary: true) { [weak self] in self?.signIn() })
            }
        } else {
            let online = st["connected"] as? Bool == true
            let email = st["email"] as? String ?? ""
            stack.addArrangedSubview(Look.label("\(email) · " + (online ? L("在线", "online") : L("离线", "offline")), size: 13, color: Look.muted))
            let hosts = (st["devices"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "host" }
            if hosts.isEmpty {
                stack.addArrangedSubview(Look.label(L("这个账号下还没有电脑。先在电脑上的 Gerdr 里登录 Gerdr Connect（设置 → 远程访问）。",
                                                      "No computers on this account yet. Sign in to Gerdr Connect in Gerdr on a computer first (Settings → Remote access)."),
                                                    size: 13, color: Look.muted))
            }
            for d in hosts {
                let id = d["id"] as? String ?? ""
                let name = d["name"] as? String ?? id
                let on = d["online"] as? Bool == true
                let b = Look.button(name + "  ·  " + (on ? L("在线", "online") : L("离线", "offline"))) { [weak self] in self?.askCode(id, name) }
                b.contentHorizontalAlignment = .leading
                b.isEnabled = on && !busy
                stack.addArrangedSubview(b)
            }
            if busy { stack.addArrangedSubview(Look.label(L("正在配对…", "Pairing…"), size: 13, color: Look.muted)) }
            stack.addArrangedSubview(Look.button(L("退出登录", "Sign out")) { [weak self] in self?.signOut() })
        }
        if !error.isEmpty { stack.addArrangedSubview(Look.label(error, size: 13, color: Look.bad)) }
        #if DEBUG
        if let code = auto, !last.isEmpty, !signingIn, !busy {
            if st["signedIn"] as? Bool != true {
                signIn()
            } else if let d = (st["devices"] as? [[String: Any]] ?? []).first(where: { $0["kind"] as? String == "host" && $0["online"] as? Bool == true }),
                      let id = d["id"] as? String {
                auto = nil
                DispatchQueue.main.async { self.pair(id, code) }
            }
        }
        #endif
    }

    private func signIn() {
        signingIn = true
        error = ""
        render()
        DispatchQueue.global(qos: .userInitiated).async {
            let started = Result { try GConnect.loginStart() }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                switch started {
                case .failure(let e):
                    self.signingIn = false
                    self.error = e.localizedDescription
                    self.render()
                case .success(let u):
                    self.openBrowser(u)
                }
            }
            guard case .success = started else { return }
            let done = Result { try GConnect.loginWait(timeout: 15 * 60) }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.signingIn = false
                if case .failure(let e) = done, self.session != nil { self.error = e.localizedDescription }
                // Back from the browser sheet
                let s = self.session
                self.session = nil
                s?.cancel()
                self.last = ""
                self.render()
                self.poll()
            }
        }
    }

    private func openBrowser(_ u: String) {
        guard let url = URL(string: u) else { return }
        let s = ASWebAuthenticationSession(url: url, callbackURLScheme: "gerdr-connect-done") { [weak self] _, err in
            // Closed by the person (cancelled before the node finished): stop waiting for it
            guard let self, self.session != nil else { return }
            self.session = nil
            if let e = err as? ASWebAuthenticationSessionError, e.code == .canceledLogin { self.cancelSignIn() }
        }
        s.presentationContextProvider = self
        // A fresh browser session: no other Google account's cookies, nothing kept afterwards
        s.prefersEphemeralWebBrowserSession = true
        session = s
        if !s.start() {
            session = nil
            signingIn = false
            error = L("打不开浏览器", "Couldn't open the browser")
            render()
        }
    }

    private func cancelSignIn() {
        signingIn = false
        let s = session
        session = nil
        s?.cancel()
        DispatchQueue.global().async { GConnect.loginCancel() }
        render()
    }

    private func signOut() {
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Result { try GConnect.logout() }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if case .failure(let e) = r { self.error = e.localizedDescription }
                self.last = ""
                self.render()
                self.poll()
            }
        }
    }

    private func askCode(_ device: String, _ name: String) {
        let a = UIAlertController(title: name,
                                  message: L("在「\(name)」上打开「设置 → 远程访问 → Gerdr Connect → 显示配对码」，把显示的数字填到这里。",
                                             "On \"\(name)\": Settings → Remote access → Gerdr Connect → Show a pairing code, then enter the digits it shows."),
                                  preferredStyle: .alert)
        a.addTextField { f in
            f.keyboardType = .numberPad
            f.textContentType = .oneTimeCode
            f.placeholder = "12345678"
            f.textAlignment = .center
            f.font = .monospacedDigitSystemFont(ofSize: 20, weight: .regular)
        }
        a.addAction(UIAlertAction(title: L("取消", "Cancel"), style: .cancel))
        a.addAction(UIAlertAction(title: L("连接", "Connect"), style: .default) { [weak self, weak a] _ in
            let code = (a?.textFields?.first?.text ?? "").filter(\.isNumber)
            self?.pair(device, code)
        })
        present(a, animated: true)
    }

    private func pair(_ device: String, _ code: String) {
        // 6: a computer on an older Gerdr shows that many (internal/connectpair: LegacyCodeLen)
        guard code.count == 8 || code.count == 6 else {
            error = L("配对码是 8 位数字（旧版 Gerdr 上是 6 位）", "The pairing code is 8 digits (6 on an older Gerdr)")
            return render()
        }
        busy = true
        error = ""
        render()
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Result { try GConnect.pair(device: device, code: code) }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.busy = false
                switch r {
                case .success(let link): self.onLink(link)
                case .failure(let e): self.error = e.localizedDescription; self.render()
                }
            }
        }
    }
}
