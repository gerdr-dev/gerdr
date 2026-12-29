import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Before this returns, or iOS drops the tap that started the App
        UNUserNotificationCenter.current().delegate = Push.shared
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default", sessionRole: s.role)
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Push.shared.registered(.success(token))
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Push.shared.registered(.failure(error))
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let ws = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: ws)
        w.backgroundColor = Look.bg
        let root = RootViewController()
        w.rootViewController = root
        w.makeKeyAndVisible()
        window = w
        Push.shared.onTap = { [weak root] server, session in root?.openNotice(server: server, session: session) }
        // Launched by a pairing link (the Camera app's QR scanner hands `gerdr://…` to the App)
        root.open(options.urlContexts.map(\.url))
        #if DEBUG
        // `simctl launch <udid> <bundle id> -pairLink 'gerdr://…'`: the same as opening the link, without the
        // system's "Open in Gerdr?" prompt `simctl openurl` brings up, which nothing on the command line can tap
        if let s = UserDefaults.standard.string(forKey: "pairLink"), let u = URL(string: s) { root.openLink(u, ask: false) }
        #endif
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        (window?.rootViewController as? RootViewController)?.open(contexts.map(\.url))
    }
}

/// Holds the one screen on show: the address form or the web page. Swapping children rather than presenting keeps
/// the web view's lifetime obvious (one at a time, dropped when you switch servers).
final class RootViewController: UIViewController {
    private var current: UIViewController?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Look.bg
        if let u = Server.load() {
            showWeb(u)
        } else {
            swap(SetupViewController { [weak self] url in self?.selectServer(url) })
        }
    }

    override var childForStatusBarStyle: UIViewController? { current }
    override var childForHomeIndicatorAutoHidden: UIViewController? { current }

    func showSetup() {
        guard let current, current.presentedViewController == nil, presentedViewController == nil else { return }
        let picker = ServerPickerViewController { [weak self] url in self?.selectServer(url) }
        let sheet = UINavigationController(rootViewController: picker)
        sheet.modalPresentationStyle = .formSheet
        current.present(sheet, animated: true)
    }

    /// A `gerdr://` pairing link from outside the App (the Camera app, another App, `simctl openurl`). With a server
    /// already on show it asks first: any App can open a link, and one shouldn't swap the server unseen.
    func openLink(_ u: URL, ask: Bool = true) {
        guard let (p, start) = Pinned.parseLink(u.absoluteString) else { return }
        let go = { [weak self] in
            p.save()
            self?.presentedViewController?.dismiss(animated: false)
            self?.current?.presentedViewController?.dismiss(animated: false)
            self?.selectServer(start)
        }
        guard ask, current is WebViewController else { return go() }
        let a = UIAlertController(title: L("添加服务器", "Add server"),
                                  message: L("连接到 \(p.name ?? p.host)？", "Connect to \(p.name ?? p.host)?"), preferredStyle: .alert)
        a.addAction(UIAlertAction(title: L("取消", "Cancel"), style: .cancel))
        a.addAction(UIAlertAction(title: L("连接", "Connect"), style: .default) { _ in go() })
        var top: UIViewController = self
        while let next = top.presentedViewController { top = next }
        top.present(a, animated: true)
    }

    /// What iOS opens the App with: a pairing link, or files another app shared (SharedFiles).
    func open(_ urls: [URL]) {
        let files = urls.filter(\.isFileURL)
        if files.isEmpty { return urls.first.map { openLink($0) } ?? () }
        guard SharedFiles.shared.add(files) else {
            let a = UIAlertController(title: L("读不到这个文件", "Can't read this file"), message: nil, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: L("好", "OK"), style: .default))
            return (current?.presentedViewController ?? self).present(a, animated: true)
        }
        // With no server yet, or one still loading, they wait until its page is up
        guard let page = current as? WebViewController else { return }
        page.presentedViewController?.dismiss(animated: false)
        page.reloadIfFailed()
        page.share()
    }

    /// A tapped notification: the page of the computer it came from, on that conversation.
    func openNotice(server: String, session: String?) {
        guard Server.recent().contains(server), let u = URL(string: server) else { return }
        presentedViewController?.dismiss(animated: false)
        current?.presentedViewController?.dismiss(animated: false)
        if (current as? WebViewController)?.home != server { selectServer(u) }
        if let session { (current as? WebViewController)?.focus(session) }
    }

    private func selectServer(_ url: URL) {
        let origin = Server.origin(url)
        guard let server = URL(string: origin) else { return }
        Server.save(origin)
        // The previous page may have set the window's theme; let the new server set its own.
        view.window?.overrideUserInterfaceStyle = .unspecified
        showWeb(server, start: url)
    }

    /// start: what to load first (a pairing link keeps its `?pair=`); the saved address is only the origin.
    func showWeb(_ server: URL, start: URL? = nil) {
        swap(WebViewController(root: self, server: server, start: start ?? server))
    }

    private func swap(_ vc: UIViewController) {
        if let old = current {
            (old as? WebViewController)?.disconnect()
            old.willMove(toParent: nil)
            old.view.removeFromSuperview()
            old.removeFromParent()
        }
        addChild(vc)
        vc.view.frame = view.bounds
        vc.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(vc.view)
        vc.didMove(toParent: self)
        current = vc
        setNeedsStatusBarAppearanceUpdate()
    }
}
