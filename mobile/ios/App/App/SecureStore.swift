import Foundation
import Security
import Capacitor

/// Keeps small secrets, such as each site's sign-in token, in the iOS Keychain.
/// Items can be read once the phone has been unlocked after a restart, and they
/// never leave this phone: they aren't in iCloud Keychain or in backups.
@objc(SecureStorePlugin)
public class SecureStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureStorePlugin"
    public let jsName = "SecureStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    private let service = "com.yeix.northernlights.secure"
    private static let installedFlag = "nl-secure-store-installed"

    override public func load() {
        // Keychain items outlive the app. After a reinstall, start signed out,
        // as people expect after deleting an app.
        let defaults = UserDefaults.standard
        if !defaults.bool(forKey: Self.installedFlag) {
            SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
            defaults.set(true, forKey: Self.installedFlag)
        }
    }

    private func query(_ key: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: key]
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key is required") }
        var q = query(key)
        q[kSecReturnData] = true
        q[kSecMatchLimit] = kSecMatchLimitOne
        var result: AnyObject?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            let value = (result as? Data).flatMap { String(data: $0, encoding: .utf8) }
            call.resolve(["value": value as Any])
        case errSecItemNotFound:
            call.resolve(["value": NSNull()])
        default:
            call.reject("Keychain read failed (\(status))")
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            return call.reject("key and value are required")
        }
        let data = Data(value.utf8)
        let attributes: [CFString: Any] = [
            kSecValueData: data,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = query(key)
            add.merge(attributes) { $1 }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        status == errSecSuccess ? call.resolve() : call.reject("Keychain write failed (\(status))")
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key is required") }
        let status = SecItemDelete(query(key) as CFDictionary)
        status == errSecSuccess || status == errSecItemNotFound ? call.resolve() : call.reject("Keychain delete failed (\(status))")
    }
}

/// The app's web view, with the plugins that live in this project registered.
class AppViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SecureStorePlugin())
    }
}
