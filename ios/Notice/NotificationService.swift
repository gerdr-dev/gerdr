import UserNotifications

/// The notification extension: iOS runs it for every push before showing it, whether or not the App is running. The
/// push has the computer's notice sealed; this opens it and puts its words in place of the relay's stand-in line,
/// which is what shows if it can't (no key for it, or the phone was restarted and not unlocked yet).
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler show: @escaping (UNNotificationContent) -> Void) {
        guard let c = request.content.mutableCopy() as? UNMutableNotificationContent,
              let box = c.userInfo["box"] as? String, let (n, server, from) = NoticeKey.open(box) else {
            return show(request.content)
        }
        (c.title, c.body) = n.words
        c.subtitle = from ?? ""
        // A conversation keeps one notice, its newest (the relay's collapse id). Each stands on its own in the list: in
        // one pile for the App, "Done" of one conversation would lie over "Waiting for you" of another
        c.threadIdentifier = server + " " + (n.session ?? "")
        // For the App, when it is tapped or arrives with the App in front (Push.swift)
        c.userInfo = ["server": server, "status": n.status, "session": n.session ?? ""]
        show(c)
    }
}
