import Foundation

enum AuthMode: String, Codable, CaseIterable, Identifiable {
    case password
    case apiKey

    var id: String { rawValue }
    var label: String {
        switch self {
        case .password: return "Email & Password"
        case .apiKey: return "API Key"
        }
    }
}

struct ServerConfig: Codable, Equatable {
    var address: String
    var authMode: AuthMode
    var email: String
    var secret: String
    var allowSelfSignedLan: Bool

    var normalizedAddress: String {
        var s = address.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }

    var origin: String? {
        guard let url = URL(string: normalizedAddress),
              let scheme = url.scheme,
              let host = url.host else { return nil }
        if let port = url.port {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }
}

struct AtlasRecord: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let url: String?
    let text: String?
    let source: String?
    let createdAt: String?
    let why: String?
    let receiptId: String?
    let observations: Int?
    let kind: String?
    let summary: String?
    let tags: [String]?
    let status: String?

    var directURL: URL? {
        if let url, let parsed = URL(string: url),
           let scheme = parsed.scheme?.lowercased(),
           scheme == "http" || scheme == "https" {
            return parsed
        }
        guard let text else { return nil }
        let pattern = #"https?://[^\s<>"')\]]+"#
        if let range = text.range(of: pattern, options: .regularExpression) {
            return URL(string: String(text[range]))
        }
        return nil
    }

    var hostBadge: String? {
        guard let u = directURL, let host = u.host else { return nil }
        if let port = u.port {
            return "\(host):\(port)"
        }
        return host
    }
}

struct QueryResponse: Codable {
    let records: [AtlasRecord]
    let totalMatched: Int?
}

struct CatalogFacet: Codable, Identifiable, Equatable {
    let name: String
    let count: Int
    var id: String { name }
}

struct AtlasCatalog: Codable {
    let kinds: [CatalogFacet]?
    let tags: [CatalogFacet]?
    let sources: [CatalogFacet]?
    let totalRecords: Int?
    let rawCount: Int?
}

struct AskDbStats: Codable {
    let totalInDb: Int?
    let matchedInDb: Int?
    let sentToAi: Int?
}

struct AskResponse: Codable {
    let records: [AtlasRecord]?
    let answer: String?
    let model: String?
    let host: String?
    let fallback: Bool?
    let blocked: Bool?
    let dbStats: AskDbStats?
}

struct CaptureReceipt: Codable {
    let receiptId: String
    let count: Int
    let tasks: [String]?
}

struct SourceSyncResult: Codable, Identifiable {
    let name: String
    let status: String
    let total: Int
    let added: Int
    var id: String { name }
}

struct SyncState: Codable {
    let running: Bool?
    let lastRunAt: String?
    let nextRunAt: String?
    let intervalHours: Int?
    let results: [SourceSyncResult]?
}

struct LibrarianStatus: Codable {
    let running: Bool?
    let phase: String?
    let processed: Int?
    let indexed: Int?
    let failed: Int?
    let total: Int?
    let organised: Int?
    let remaining: Int?
    let model: String?
    let error: String?
    let unsyncedBookmarks: Int?
    let hasModels: Bool?
    let organizeInstructions: String?
    let sync: SyncState?
}

struct SessionUser: Codable {
    let email: String?
    let role: String?
}

struct SessionResponse: Codable {
    let user: SessionUser?
}
