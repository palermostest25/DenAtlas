import Foundation
import Security

/// The group the app shares with its share extension. A sideloaded app is given
/// a longer bundle ID, and its group is named after that. AltStore also says which.
enum AppGroup {
    static var ids: [String] {
        let bundle = Bundle.main.bundleIdentifier ?? ""
        let app = bundle.hasSuffix(".share") ? String(bundle.dropLast(".share".count)) : bundle
        let told = Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? []
        return told + ["group.\(app)"] + (app == "dev.denatlas.ios" ? [] : ["group.dev.denatlas.ios"])
    }

    /// Where both can write. An app without the group keeps to its own folder.
    static var folder: URL {
        for id in ids {
            if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) { return url }
        }
        return URL.applicationSupportDirectory
    }
}

/// Keeps the sign-in in the keychain, in the app group so the share extension can use it.
enum KeychainStore {
    private static let service = "dev.denatlas.ios.config"
    private static let account = "primary"
    /// Versions before 1.4 also left a copy here, which wasn't encrypted.
    private static let oldKey = "dev.denatlas.ios.server_config.v1"

    private static var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func save(_ config: ServerConfig) throws {
        let data = try JSONEncoder().encode(config)
        SecItemDelete(query as CFDictionary)
        var status = errSecMissingEntitlement
        for group in AppGroup.ids.map(Optional.some) + [nil] {
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            if let group { item[kSecAttrAccessGroup as String] = group }
            status = SecItemAdd(item as CFDictionary, nil)
            if status == errSecSuccess { break }
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        removeOldCopies()
    }

    static func load() -> ServerConfig? {
        for id in AppGroup.ids {
            if let data = UserDefaults(suiteName: id)?.data(forKey: oldKey), let config = try? JSONDecoder().decode(ServerConfig.self, from: data) {
                try? save(config)
                return config
            }
        }
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(ServerConfig.self, from: data)
    }

    static func clear() {
        SecItemDelete(query as CFDictionary)
        removeOldCopies()
    }

    private static func removeOldCopies() {
        for id in AppGroup.ids { UserDefaults(suiteName: id)?.removeObject(forKey: oldKey) }
    }
}
