import Foundation

enum AtlasClientError: LocalizedError {
    case invalidAddress
    case unauthorized
    case server(String)
    case decodingFailed

    var errorDescription: String? {
        switch self {
        case .invalidAddress:
            return "Enter a valid DenAtlas server URL (for example https://192.168.1.10:8443)."
        case .unauthorized:
            return "Session expired or credentials were rejected. Please sign in again."
        case .server(let msg):
            return msg
        case .decodingFailed:
            return "Unexpected response from server."
        }
    }
}

private final class PrivateLanTLSDelegate: NSObject, URLSessionDelegate {
    let allowSelfSignedLan: Bool

    init(allowSelfSignedLan: Bool) {
        self.allowSelfSignedLan = allowSelfSignedLan
    }

    private func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4, parts.allSatisfy({ $0 >= 0 && $0 <= 255 }) else { return false }
        if parts[0] == 10 { return true }
        if parts[0] == 192 && parts[1] == 168 { return true }
        if parts[0] == 172 && parts[1] >= 16 && parts[1] <= 31 { return true }
        return false
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        if allowSelfSignedLan,
           challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           let trust = challenge.protectionSpace.serverTrust,
           isPrivateIPv4(challenge.protectionSpace.host) {
            completionHandler(.useCredential, URLCredential(trust: trust))
            return
        }
        completionHandler(.performDefaultHandling, nil)
    }
}

final class AtlasClient {
    let config: ServerConfig
    private let session: URLSession
    private let delegate: PrivateLanTLSDelegate
    private let decoder = JSONDecoder()

    init(config: ServerConfig) {
        self.config = config
        self.delegate = PrivateLanTLSDelegate(allowSelfSignedLan: config.allowSelfSignedLan)
        let cfg = URLSessionConfiguration.default
        cfg.httpCookieAcceptPolicy = .always
        cfg.httpShouldSetCookies = true
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 120
        self.session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    private func makeURL(_ path: String) throws -> URL {
        let base = config.normalizedAddress
        guard !base.isEmpty, let url = URL(string: base + path) else {
            throw AtlasClientError.invalidAddress
        }
        return url
    }

    private func buildRequest(path: String, method: String = "GET", body: [String: Any]? = nil) throws -> URLRequest {
        var req = URLRequest(url: try makeURL(path))
        req.httpMethod = method
        if let origin = config.origin {
            req.setValue(origin, forHTTPHeaderField: "Origin")
        }
        if config.authMode == .apiKey {
            req.setValue("Bearer \(config.secret)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            let data = try JSONSerialization.data(withJSONObject: body)
            req.httpBody = data
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("\(data.count)", forHTTPHeaderField: "Content-Length")
        }
        return req
    }

    func signIn() async throws {
        if config.authMode == .apiKey {
            _ = try await query(q: "", kind: nil, tag: nil, limit: 1)
            return
        }
        let req = try buildRequest(
            path: "/api/auth/sign-in/email",
            method: "POST",
            body: [
                "email": config.email.trimmingCharacters(in: .whitespacesAndNewlines),
                "password": config.secret,
            ]
        )
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw AtlasClientError.server("No response from server.")
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw AtlasClientError.unauthorized
        }
        if http.statusCode < 200 || http.statusCode >= 300 {
            let msg = parseServerError(data) ?? "Sign in failed (HTTP \(http.statusCode))."
            throw AtlasClientError.server(msg)
        }
    }

    private func parseServerError(_ data: Data) -> String? {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let err = obj["error"] as? String, !err.isEmpty { return err }
            if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
        }
        return nil
    }

    private func send<T: Decodable>(
        path: String,
        method: String = "GET",
        body: [String: Any]? = nil,
        allowRetryAuth: Bool = true
    ) async throws -> T {
        let req = try buildRequest(path: path, method: method, body: body)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw AtlasClientError.server("No response from server.")
        }
        if http.statusCode == 401 && allowRetryAuth && config.authMode == .password {
            try await signIn()
            return try await send(path: path, method: method, body: body, allowRetryAuth: false)
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw AtlasClientError.unauthorized
        }
        guard (200..<300).contains(http.statusCode) else {
            throw AtlasClientError.server(parseServerError(data) ?? "Request failed (HTTP \(http.statusCode)).")
        }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw AtlasClientError.decodingFailed
        }
    }

    func query(q: String, kind: String?, tag: String?, limit: Int = 50) async throws -> QueryResponse {
        var parts = ["limit=\(limit)"]
        let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, let enc = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            parts.append("q=\(enc)")
        }
        if let kind, !kind.isEmpty, let enc = kind.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            parts.append("kind=\(enc)")
        }
        if let tag, !tag.isEmpty, let enc = tag.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            parts.append("tag=\(enc)")
        }
        return try await send(path: "/api/atlas?" + parts.joined(separator: "&"))
    }

    func catalog() async throws -> AtlasCatalog {
        try await send(path: "/api/atlas?catalog")
    }

    func ask(question: String) async throws -> AskResponse {
        try await send(
            path: "/api/atlas?ask",
            method: "POST",
            body: ["question": question.trimmingCharacters(in: .whitespacesAndNewlines)]
        )
    }

    func capture(text: String, why: String?) async throws -> CaptureReceipt {
        var body: [String: Any] = [
            "requestId": UUID().uuidString.lowercased(),
            "text": text,
        ]
        if let why, !why.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            body["why"] = why.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return try await send(path: "/api/atlas", method: "POST", body: body)
    }

    func undo(receiptId: String) async throws {
        struct OkResp: Decodable { let ok: Bool }
        let _: OkResp = try await send(path: "/api/atlas", method: "DELETE", body: ["receiptId": receiptId])
    }

    func librarianStatus() async throws -> LibrarianStatus {
        try await send(path: "/api/atlas?librarian")
    }

    func librarianAction(
        action: String,
        instructions: String? = nil,
        saveInstructions: Bool = false,
        includeEdited: Bool = false
    ) async throws -> LibrarianStatus {
        var body: [String: Any] = ["action": action]
        if let instructions, !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            body["instructions"] = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if saveInstructions { body["saveInstructions"] = true }
        if includeEdited { body["includeEdited"] = true }
        return try await send(path: "/api/atlas?librarian", method: "POST", body: body)
    }
}
