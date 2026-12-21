import UIKit

/// The first screen: which Gerdr to connect to. Looks like the pairing page (pairpage.html), which comes next.
final class SetupViewController: UIViewController, UITextFieldDelegate {
    private let onConnect: (URL) -> Void
    private let field = UITextField()
    private let err = Look.label("", size: 13, color: Look.bad)

    init(connect: @escaping (URL) -> Void) {
        self.onConnect = connect
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Look.bg

        let heading = L("添加服务器", "Add server")
        title = heading
        let lead = Look.label(
            L("填它的远程访问地址：在跑 Gerdr 的电脑上打开「设置 → 远程访问」，上面那个 https:// 开头的地址。配对链接也可以直接粘进来。",
              "Enter its remote-access address: on the computer running Gerdr, open Settings → Remote access and copy the https:// address. A pairing link works too."),
            size: 13, color: Look.muted)
        let noDomain = Look.label(
            L("电脑没有域名也行：在它的「设置 → 远程访问」里配对手机，用相机扫二维码，或把 gerdr:// 开头的配对链接粘进来。",
              "No domain? Pair a phone in its Settings → Remote access, then scan the QR code with the Camera app or paste the gerdr:// pairing link here."),
            size: 13, color: Look.muted)

        field.placeholder = "gerdr.example.com"
        field.keyboardType = .URL
        field.textContentType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.returnKeyType = .go
        field.clearButtonMode = .whileEditing
        field.font = .monospacedSystemFont(ofSize: 16, weight: .regular)
        field.textColor = Look.fg
        field.backgroundColor = Look.bg
        field.layer.cornerRadius = 8
        field.layer.borderWidth = 1
        field.layer.borderColor = Look.line.cgColor
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 10, height: 1))
        field.leftViewMode = .always
        field.heightAnchor.constraint(equalToConstant: 44).isActive = true
        field.delegate = self

        let go = Look.button(L("连接", "Connect"), primary: true) { [weak self] in self?.connect() }
        // Gerdr Connect: no address at all, the computer is found through the Google account
        let viaConnect = Look.button(L("用 Gerdr Connect 连接", "Connect with Gerdr Connect")) { [weak self] in self?.openConnect() }
        let header = Look.label(heading, size: 17, weight: .semibold)
        let card = Look.card(navigationController == nil ? [header, lead, noDomain, field, go, viaConnect, err] : [lead, noDomain, field, go, viaConnect, err])
        Look.center(card, in: view)
        card.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor, constant: -16).isActive = true
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        #if DEBUG
        // ConnectViewController's -connectAuto
        if UserDefaults.standard.string(forKey: "connectAuto") != nil, presentedViewController == nil { return openConnect() }
        #endif
        field.becomeFirstResponder()
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        // CGColor doesn't follow dark mode by itself
        field.layer.borderColor = Look.line.cgColor
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        connect()
        return false
    }

    /// The Connect screen; its pairing ends in a computer's `gerdr://` link, taken like a pasted one
    private func openConnect() {
        view.endEditing(true)
        let vc = ConnectViewController { [weak self] link in
            guard let self, let (p, start) = Pinned.parseLink(link) else { return }
            p.save()
            if let nav = self.navigationController, nav.topViewController !== self {
                nav.popToViewController(self, animated: false)
            } else {
                self.presentedViewController?.dismiss(animated: false)
            }
            self.onConnect(start)
        }
        if let nav = navigationController {
            nav.pushViewController(vc, animated: true)
        } else {
            let nav = UINavigationController(rootViewController: vc)
            vc.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak nav] _ in
                nav?.dismiss(animated: true)
            })
            present(nav, animated: true)
        }
    }

    private func connect() {
        // A computer without a domain: its pairing link carries the pinned certificate and its addresses
        if let (p, start) = Pinned.parseLink(field.text ?? "") {
            p.save()
            return onConnect(start)
        }
        guard let u = Server.parse(field.text ?? "") else {
            err.text = L("这不像一个地址", "That doesn't look like an address")
            return
        }
        // Remote access is always https (ACME certificates); plain http is only for a local debug instance
        if u.scheme == "http" && !Server.isLocalHost(u.host) {
            err.text = L("远程访问的地址是 https:// 开头的", "A remote-access address starts with https://")
            return
        }
        onConnect(u)
    }
}

final class ServerPickerViewController: UITableViewController {
    private let servers = Server.recent()
    private let active = Server.load().map(Server.origin)
    private let onConnect: (URL) -> Void

    init(connect: @escaping (URL) -> Void) {
        self.onConnect = connect
        super.init(style: .insetGrouped)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = L("服务器", "Servers")
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        tableView.backgroundColor = Look.bg
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "server")
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        servers.count + 1
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "server", for: indexPath)
        var content = cell.defaultContentConfiguration()
        if indexPath.row == servers.count {
            content.text = L("添加服务器", "Add server")
            content.textProperties.color = Look.brand
            content.image = UIImage(systemName: "plus")
            content.imageProperties.tintColor = Look.brand
            cell.accessoryType = .disclosureIndicator
        } else {
            let server = servers[indexPath.row]
            let current = server == active ? L("当前服务器", "Current server") : nil
            // A server without a domain: show its computer's name and how it connects (not its internal *.gerdr.invalid host)
            if let p = Pinned.load(host: URL(string: server)?.host) {
                content.text = p.name ?? p.host
                let via: String? = if p.connect != nil {
                    "Gerdr Connect"
                } else if p.host.lowercased().hasSuffix(".gerdr.invalid") {
                    p.relay ?? p.addrs.first
                } else {
                    p.host
                }
                content.secondaryText = [via, current].compactMap { $0 }.joined(separator: " · ")
            } else {
                content.text = server
                content.secondaryText = current
            }
            cell.accessoryType = server == active ? .checkmark : .none
        }
        cell.backgroundColor = Look.card
        cell.contentConfiguration = content
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if indexPath.row == servers.count {
            let form = SetupViewController { [weak self] url in self?.choose(url) }
            navigationController?.pushViewController(form, animated: true)
        } else if servers[indexPath.row] == active {
            dismiss(animated: true)
        } else if let url = URL(string: servers[indexPath.row]) {
            choose(url)
        }
    }

    private func choose(_ url: URL) {
        let connect = onConnect
        dismiss(animated: true) { connect(url) }
    }
}
