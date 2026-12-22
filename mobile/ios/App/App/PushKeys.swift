import CryptoKit
import Foundation
import Security

/// The keys that open each site's pushes (docs/push.md): one random AES-256
/// key per site, known only to this phone and that site. They are kept in a
/// Keychain group the notification service extension shares, so it can open
/// a push before iOS shows it. Built into both the app and the extension.
enum PushKeys {
    private static let service = "nl-push-key"

    /// "<team id>.com.yeix.northernlights.push", from the AppIdentifierPrefix in Info.plist.
    private static var group: String? {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String,
              !prefix.isEmpty, !prefix.hasPrefix("$(") else { return nil }
        return prefix + "com.yeix.northernlights.push"
    }

    private static func query(_ id: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: id,
        ]
        if let group { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    static func key(_ id: String) -> Data? {
        var q = query(id)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    static func save(_ id: String, _ key: Data) -> Bool {
        SecItemDelete(query(id) as CFDictionary)
        var q = query(id)
        q[kSecValueData as String] = key
        // The extension runs while the phone is locked, so after the first unlock is as strict as it can be.
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func remove(_ id: String) {
        SecItemDelete(query(id) as CFDictionary)
    }

    /// What a sealed push says: "<key id>.<base64 of nonce, ciphertext and tag>", AES-256-GCM.
    static func open(_ payload: String) -> [String: Any]? {
        guard let dot = payload.firstIndex(of: ".") else { return nil }
        let id = String(payload[..<dot])
        guard let key = key(id), let raw = Data(base64Encoded: String(payload[payload.index(after: dot)...])),
              let box = try? AES.GCM.SealedBox(combined: raw),
              let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key)),
              let message = try? JSONSerialization.jsonObject(with: plain) as? [String: Any] else { return nil }
        return message
    }
}
