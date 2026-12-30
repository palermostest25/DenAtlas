import Foundation

/// The server answered, but not with what was asked for.
struct ServerError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }

    /// What was sent is the problem, so sending it again can't help.
    var refusal: Bool { status == 400 || status == 413 }
}

struct Unreachable: LocalizedError {
    var errorDescription: String? { "Can’t reach your server." }
}

/// Accepts a self-made certificate at home network addresses, and only when it's switched on.
private final class HomeNetworkTrust: NSObject, URLSessionDelegate {
    let on: Bool

    init(on: Bool) { self.on = on }

    private func isPrivate(_ host: String) -> Bool {
        let parts = host.split(separator: ".").compactMap { UInt8($0) }
        guard parts.count == 4 else { return false }
        return parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) || (parts[0] == 172 && (16...31).contains(parts[1]))
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        if on, space.authenticationMethod == NSURLAuthenticationMethodServerTrust, isPrivate(space.host), let trust = space.serverTrust {
            return (.useCredential, URLCredential(trust: trust))
        }
        return (.performDefaultHandling, nil)
    }
}

actor AtlasClient {
    nonisolated let config: ServerConfig
    private let session: URLSession
    /// Counts sign-ins, so a request knows whether another one signed in since.
    private var signIns = 0
    private var signingIn: Task<Void, Error>?

    init(config: ServerConfig) {
        self.config = config
        let setup = URLSessionConfiguration.ephemeral
        setup.timeoutIntervalForRequest = 95
        session = URLSession(configuration: setup, delegate: HomeNetworkTrust(on: config.allowSelfSignedLan), delegateQueue: nil)
    }

    deinit { session.finishTasksAndInvalidate() }

    private func reply(_ path: String, _ method: String, _ body: JSON?) async throws -> (Int, JSON) {
        guard let url = URL(string: config.normalizedAddress + path) else { throw ServerError(status: 0, message: "That isn’t a server address.") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let origin = config.origin { request.setValue(origin, forHTTPHeaderField: "Origin") }
        if config.authMode == .apiKey { request.setValue("Bearer \(config.secret)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            let (data, response) = try await session.data(for: request)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, (try? JSONSerialization.jsonObject(with: data)) as? JSON ?? [:])
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is URLError {
            throw Unreachable()
        }
    }

    private func signInNow() async throws {
        let (status, _) = try await reply("/api/auth/sign-in/email", "POST", ["email": config.email.trimmed, "password": config.secret])
        switch status {
        case 200..<300: signIns += 1
        case 400, 401, 403: throw ServerError(status: 401, message: "Your email or password isn’t right.")
        case 429: throw ServerError(status: 429, message: "Too many tries. Wait a minute.")
        default: throw ServerError(status: status, message: "There’s no DenAtlas server at that address.")
        }
    }

    /// Several requests can find out at once that they're signed out, and one sign-in is enough.
    private func signInAgain(after seen: Int) async throws {
        guard signIns == seen else { return }
        let task = signingIn ?? Task { try await signInNow() }
        signingIn = task
        defer { signingIn = nil }
        try await task.value
    }

    private func send(_ path: String, _ method: String = "GET", _ body: JSON? = nil) async throws -> JSON {
        let seen = signIns
        var (status, json) = try await reply(path, method, body)
        if status == 401, config.authMode == .password {
            try await signInAgain(after: seen)
            (status, json) = try await reply(path, method, body)
        }
        guard (200..<300).contains(status) else {
            throw ServerError(status: status, message: json.text("error") ?? json.text("message") ?? "The server answered with error \(status).")
        }
        return json
    }

    private func path(_ values: [String: String?]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return "/api/atlas?" + values.compactMap { name, value in
            guard let value, !value.isBlank else { return nil }
            return "\(name)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
        }.joined(separator: "&")
    }

    /// Checks that this server and sign-in work.
    func signIn() async throws {
        if config.authMode == .password { try await signInNow() }
        _ = try await query("", limit: 1)
    }

    func query(_ words: String, kind: String? = nil, tag: String? = nil, opinion: String? = nil, limit: Int = 60) async throws -> Matches {
        let json = try await send(path(["q": String(words.trimmed.prefix(512)), "kind": kind, "tag": tag, "opinion": opinion, "limit": "\(limit)"]))
        let records = json.each("records").map(AtlasRecord.init)
        return Matches(records: records, total: json["totalMatched"] == nil ? records.count : json.int("totalMatched"))
    }

    func catalog() async throws -> Catalog {
        let json = try await send("/api/atlas?catalog")
        return Catalog(total: json.int("totalRecords"), kinds: json.each("kinds").map { Facet(name: $0.text("name") ?? "", count: $0.int("count")) })
    }

    func hasTodos() async throws -> Bool { try await send("/api/atlas?ask").flag("todos") }

    func ask(_ question: String, prior: String? = nil, shown: [String] = []) async throws -> Answer {
        var body: JSON = [
            "question": String(question.trimmed.prefix(512)),
            "requestId": UUID().uuidString.lowercased(),
            "shown": Array(shown.prefix(200)),
        ]
        if let prior { body["prior"] = prior }
        do {
            return Answer(try await send("/api/atlas?ask", "POST", body))
        } catch let error as ServerError where error.status == 409 {
            // Nothing there answers it without an AI, so the matches have to do.
            let records = try await query(question, limit: 20).records
            return .text(TextAnswer(text: "That needs an AI model, which isn’t set up. These are the matches.", model: nil, records: records))
        }
    }

    func count(_ count: CountAnswer, statuses: [String]) async throws -> Answer {
        var plan = count.plan
        plan["statuses"] = statuses
        let text = String(decoding: try JSONSerialization.data(withJSONObject: plan), as: UTF8.self)
        return Answer(try await send(path(["plan": text]) + "&count"))
    }

    func item(_ id: String) async throws -> ItemDetail { ItemDetail(try await send(path(["item": id]))) }

    /// Changes what you said or marked. Gives the item back as it was saved, if it's about one.
    func mark(_ change: Change) async throws -> ItemDetail? {
        let json = try await send("/api/atlas?mark", "POST", change.body)
        return json["record"] == nil ? nil : ItemDetail(json)
    }

    func addTodo(_ content: String) async throws {
        _ = try await send("/api/atlas?todos", "POST", ["content": String(content.trimmed.prefix(500))])
    }

    /// The server ignores repeats with the same ID.
    func capture(id: String, text: String, why: String?) async throws -> Receipt {
        var body: JSON = ["requestId": id, "text": text]
        if let why, !why.isBlank { body["why"] = why.trimmed }
        let json = try await send("/api/atlas", "POST", body)
        guard let receipt = json.text("receiptId") else { throw ServerError(status: 0, message: "The server didn’t confirm it.") }
        let records = json.each("records")
        return Receipt(id: receipt, title: records.count == 1 ? records[0].text("title") : nil)
    }

    func undo(_ receipt: String) async throws { _ = try await send("/api/atlas", "DELETE", ["receiptId": receipt]) }

    func librarian() async throws -> LibrarianStatus { LibrarianStatus(try await send("/api/atlas?librarian")) }

    func organise(_ action: String, instructions: String? = nil, keep: Bool = false, edited: Bool = false) async throws -> LibrarianStatus {
        var body: JSON = ["action": action]
        if let instructions, !instructions.isBlank { body["instructions"] = instructions.trimmed }
        if keep { body["saveInstructions"] = true }
        if edited { body["includeEdited"] = true }
        return LibrarianStatus(try await send("/api/atlas?librarian", "POST", body))
    }
}

/// A change to what you said or marked, and the ID it can be undone with.
struct Change: @unchecked Sendable {
    let id: String
    let body: JSON

    private init(_ action: String, id: String = UUID().uuidString.lowercased(), _ rest: JSON = [:]) {
        self.id = id
        body = rest.merging(["action": action, "requestId": id]) { $1 }
    }

    static func rate(_ item: ItemDetail, value: String?, about: String = "", words: String) -> Change {
        var part: JSON = [:]
        if let value { part["value"] = value }
        if !about.isBlank { part["scope"] = about.trimmed }
        return Change("rate", ["item": item.record.id, "parts": [part], "words": words, "expected": item.revision])
    }

    /// What was said, for the item that was picked.
    static func rate(_ item: String, draft: JSON) -> Change {
        let parts = draft.each("parts").map { part in part.filter { ["value", "scope", "versus"].contains($0.key) && $0.value is String } }
        return Change("rate", id: draft.text("requestId") ?? UUID().uuidString.lowercased(), ["item": item, "parts": parts, "words": draft.text("words") ?? ""])
    }

    static func clear(_ item: ItemDetail) -> Change { Change("clear", ["item": item.record.id, "expected": item.revision]) }
    static func undo(_ id: String) -> Change { Change("undo", id: id) }
    static func mark(_ item: ItemDetail, _ kind: String, _ value: String) -> Change {
        Change("mark", ["item": item.record.id, "kind": kind, "value": value])
    }

    /// It can't be undone, so it has no ID to undo it with.
    static func forget(_ item: ItemDetail) -> Change { Change(id: "", body: ["action": "forget", "item": item.record.id]) }

    private init(id: String, body: JSON) {
        self.id = id
        self.body = body
    }
}
