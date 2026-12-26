import Foundation
import Security

/// The sign-in of the Inbox widget: a token that can list a few rows and close
/// one of them. The app gets it with the person's session
/// (`POST /api/mobile/widget/session`) and the widget reads it.
struct WidgetCredential: Codable, Equatable, Sendable {
    let token: String
    let expiresAt: Date
    let issuedAt: Date
    let baseURL: URL
    let ownerID: String

    /// The app renews the token when it is older than this.
    static let renewAfter: TimeInterval = 3 * 24 * 60 * 60

    func isUsable(at now: Date) -> Bool { expiresAt > now }

    func isFresh(for owner: String, baseURL: URL, at now: Date) -> Bool {
        ownerID == owner && self.baseURL == baseURL && isUsable(at: now)
            && now.timeIntervalSince(issuedAt) < Self.renewAfter
    }
}

protocol WidgetCredentialStoring: Sendable {
    func read() -> WidgetCredential?
    func save(_ credential: WidgetCredential) -> Bool
    func remove()
}

/// The Keychain item that the app and the widget extension share. The access
/// group is the App Group, which both targets already have, so no new
/// entitlement is necessary. The item stays on this device, and the widget can
/// read it on a locked phone after the first unlock.
struct WidgetKeychain: WidgetCredentialStoring {
    var service = "io.lab86.mail.widget"
    var accessGroup: String? = TodayWidgetSnapshot.appGroup

    private var query: [CFString: Any] {
        var query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: "inbox",
            kSecUseDataProtectionKeychain: true,
        ]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    func read() -> WidgetCredential? {
        var query = query
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(WidgetCredential.self, from: data)
    }

    func save(_ credential: WidgetCredential) -> Bool {
        guard let data = try? JSONEncoder().encode(credential) else { return false }
        let values: [CFString: Any] = [
            kSecValueData: data,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        return SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) == errSecSuccess
    }

    func remove() { SecItemDelete(query as CFDictionary) }
}
