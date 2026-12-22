import Capacitor
import Foundation
import Security
import UIKit
import UserNotifications

/// Push notifications for src/hub/push.ts (docs/push.md): asks to show
/// notifications, gets the APNs token, keeps each site's key (PushKeys), and
/// tells the app when a notification was tapped. NotificationService opens
/// each push before iOS shows it.
@objc(PushPlugin)
public class PushPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    public let identifier = "PushPlugin"
    public let jsName = "Push"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "register", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "permission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "siteKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forgetSite", returnType: CAPPluginReturnPromise),
    ]

    private var waiting: [CAPPluginCall] = []
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        bridge?.notificationRouter.pushNotificationHandler = self
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: .capacitorDidRegisterForRemoteNotifications, object: nil, queue: .main) { [weak self] note in
            guard let self, let token = note.object as? Data else { return }
            let hex = token.map { String(format: "%02x", $0) }.joined()
            #if DEBUG
            let sandbox = true
            #else
            let sandbox = false
            #endif
            self.finish { $0.resolve(["platform": "ios", "token": hex, "sandbox": sandbox]) }
        })
        observers.append(center.addObserver(forName: .capacitorDidFailToRegisterForRemoteNotifications, object: nil, queue: .main) { [weak self] note in
            let message = (note.object as? Error)?.localizedDescription ?? "Couldn't get a push token"
            self?.finish { $0.reject(message) }
        })
    }

    private func finish(_ answer: (CAPPluginCall) -> Void) {
        let calls = waiting
        waiting = []
        calls.forEach(answer)
    }

    @objc func permission(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let state: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: state = "granted"
            case .denied: state = "denied"
            default: state = "prompt"
            }
            call.resolve(["permission": state])
        }
    }

    @objc func register(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            DispatchQueue.main.async {
                guard granted else { return call.reject("Notifications aren't allowed") }
                self.waiting.append(call)
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    private static let sites = "nl-push-sites"

    @objc func siteKey(_ call: CAPPluginCall) {
        guard let site = call.getString("site") else { return call.reject("site is required") }
        var ids = UserDefaults.standard.dictionary(forKey: Self.sites) as? [String: String] ?? [:]
        if let id = ids[site], let key = PushKeys.key(id) {
            return call.resolve(["id": id, "key": key.base64EncodedString()])
        }
        var bytes = [UInt8](repeating: 0, count: 48)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return call.reject("Couldn't make a key") }
        let id = Data(bytes[32...]).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let key = Data(bytes[..<32])
        guard PushKeys.save(id, key) else { return call.reject("Couldn't keep the key") }
        ids[site] = id
        UserDefaults.standard.set(ids, forKey: Self.sites)
        call.resolve(["id": id, "key": key.base64EncodedString()])
    }

    @objc func forgetSite(_ call: CAPPluginCall) {
        guard let site = call.getString("site") else { return call.reject("site is required") }
        var ids = UserDefaults.standard.dictionary(forKey: Self.sites) as? [String: String] ?? [:]
        if let id = ids.removeValue(forKey: site) { PushKeys.remove(id) }
        UserDefaults.standard.set(ids, forKey: Self.sites)
        call.resolve()
    }

    // ---- NotificationHandlerProtocol ----

    /// While the app is open, a push still shows as a banner.
    public func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    public func didReceive(response: UNNotificationResponse) {
        let info = response.notification.request.content.userInfo
        guard let site = info["nl_site"] as? String else { return }
        // Kept until the app listens, for a tap that started the app.
        notifyListeners("open", data: ["site": site, "path": info["nl_path"] as? String ?? "/app/notifications"], retainUntilConsumed: true)
    }
}
