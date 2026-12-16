import Foundation
import Security

enum KeychainStore {
    private static let service = "dev.denatlas.ios.config"
    private static let account = "primary"
    private static let defaultsKey = "dev.denatlas.ios.server_config.v1"

    private static var appGroupIDs: [String] {
        var ids: [String] = []
        if let bundle = Bundle.main.bundleIdentifier {
            let mainBundle = bundle.hasSuffix(".share")
                ? String(bundle.dropLast(".share".count))
                : bundle
            ids.append("group.\(mainBundle)")
        }
        if !ids.contains("group.dev.denatlas.ios") {
            ids.append("group.dev.denatlas.ios")
        }
        return ids
    }

    static func save(_ config: ServerConfig) throws {
        let data = try JSONEncoder().encode(config)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status != errSecSuccess {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        for groupID in appGroupIDs {
            if let suite = UserDefaults(suiteName: groupID) {
                suite.set(data, forKey: defaultsKey)
                suite.synchronize()
            }
        }
    }

    static func load() -> ServerConfig? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data,
           let decoded = try? JSONDecoder().decode(ServerConfig.self, from: data) {
            // Keep App Group in sync for the Safari Share Extension
            for groupID in appGroupIDs {
                if let suite = UserDefaults(suiteName: groupID), suite.data(forKey: defaultsKey) == nil {
                    suite.set(data, forKey: defaultsKey)
                }
            }
            return decoded
        }
        for groupID in appGroupIDs {
            if let suite = UserDefaults(suiteName: groupID),
               let data = suite.data(forKey: defaultsKey),
               let decoded = try? JSONDecoder().decode(ServerConfig.self, from: data) {
                return decoded
            }
        }
        return nil
    }

    static func clear() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        for groupID in appGroupIDs {
            if let suite = UserDefaults(suiteName: groupID) {
                suite.removeObject(forKey: defaultsKey)
                suite.synchronize()
            }
        }
    }
}
