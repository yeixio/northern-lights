import UserNotifications

/// Opens each push before iOS shows it (docs/push.md). Pushes arrive sealed
/// with a key only this phone and the site have, so the relay and Apple only
/// ever carry a placeholder; this puts in what the site actually said.
class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        handler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.content = content
        if let sealed = content.userInfo["c"] as? String, let message = PushKeys.open(sealed) {
            let site = message["s"] as? String ?? ""
            content.title = message["t"] as? String ?? "Northern Lights"
            content.body = message["b"] as? String ?? ""
            // Grouped by site, and what the app opens when it's tapped.
            content.threadIdentifier = site
            var info = content.userInfo
            info.removeValue(forKey: "c")
            info["nl_site"] = site
            info["nl_path"] = message["u"] as? String ?? "/app/notifications"
            content.userInfo = info
        }
        contentHandler(content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let handler, let content { handler(content) }
    }
}
