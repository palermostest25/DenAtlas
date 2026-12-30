import Foundation

typealias JSON = [String: Any]

/// Reads what's there, and treats anything missing or odd as nothing.
extension Dictionary where Key == String, Value == Any {
    func text(_ name: String) -> String? {
        guard let value = self[name] as? String, !value.isBlank else { return nil }
        return value
    }

    func int(_ name: String) -> Int { (self[name] as? NSNumber)?.intValue ?? 0 }
    func flag(_ name: String) -> Bool { (self[name] as? NSNumber)?.boolValue ?? false }
    func object(_ name: String) -> JSON? { self[name] as? JSON }
    func each(_ name: String) -> [JSON] { (self[name] as? [Any] ?? []).compactMap { $0 as? JSON } }
    func strings(_ name: String) -> [String] { (self[name] as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isBlank } }

    func time(_ name: String) -> Date? {
        guard let value = text(name) else { return nil }
        return (try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(value, strategy: .iso8601))
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var isBlank: Bool { trimmed.isEmpty }

    /// Sources such as github:primary, without the part that only tells accounts apart.
    var sourceName: String { split(separator: ":").first.map(String.init) ?? self }
}

/// Only web addresses open from here, whatever was saved.
func webLink(_ text: String?) -> URL? {
    guard let text, let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased()), url.host != nil else { return nil }
    return url
}

func hostName(_ url: URL?) -> String? {
    guard let url, var host = url.host else { return nil }
    if host.hasPrefix("www.") { host.removeFirst(4) }
    return url.port.map { "\(host):\($0)" } ?? host
}

enum AuthMode: String, Codable {
    case password
    case apiKey
}

struct ServerConfig: Codable, Equatable, Sendable {
    var address: String
    var authMode: AuthMode
    var email: String
    var secret: String
    var allowSelfSignedLan: Bool

    var normalizedAddress: String {
        var text = address.trimmed
        while text.hasSuffix("/") { text.removeLast() }
        return text.contains("://") ? text : "https://\(text)"
    }

    var origin: String? {
        guard let url = URL(string: normalizedAddress), let scheme = url.scheme, let host = url.host else { return nil }
        return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
    }
}

struct AtlasRecord: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let link: URL?
    let text: String?
    let source: String?
    let createdAt: Date?
    let kind: String?
    let summary: String?
    let tags: [String]
    /// Why it was saved.
    let why: String?
    let verdict: String?
    let words: String?
    let sources: [Source]

    var about: String? { summary ?? (text == title ? nil : text) }

    init(_ json: JSON) {
        id = json.text("id") ?? ""
        title = json.text("title") ?? "Untitled"
        text = json.text("text")
        link = webLink(json.text("url")) ?? text.flatMap { text in
            text.range(of: #"https?://[^\s<>"')\]]+"#, options: .regularExpression).flatMap { webLink(String(text[$0])) }
        }
        source = json.text("source")?.sourceName
        createdAt = json.time("createdAt")
        kind = json.text("kind")
        summary = json.text("summary")
        tags = json.strings("tags")
        why = json.text("why")
        verdict = json.text("verdict")
        words = json.strings("words").first
        sources = json.each("sources").enumerated().map { Source(id: $0.offset, $0.element) }
    }
}

struct Source: Identifiable, Equatable, Sendable {
    let id: Int
    let title: String
    let link: URL?
    let role: String
    let source: String
    let createdAt: Date?

    init(id: Int, _ json: JSON) {
        self.id = id
        title = json.text("title") ?? "Untitled"
        link = webLink(json.text("url"))
        role = json.text("role") ?? ""
        source = json.text("source")?.sourceName ?? ""
        createdAt = json.time("createdAt")
    }
}

struct Matches: Sendable {
    let records: [AtlasRecord]
    let total: Int
}

struct Facet: Identifiable, Equatable, Sendable {
    let name: String
    let count: Int
    var id: String { name }
}

struct Catalog: Sendable {
    let total: Int
    let kinds: [Facet]
}

struct Receipt: Sendable {
    let id: String
    let title: String?
}

struct LibrarianStatus: Sendable {
    let running: Bool
    let total: Int
    let remaining: Int
    let unsyncedBookmarks: Int
    let instructions: String
    let syncHours: Int

    init(_ json: JSON) {
        running = json.flag("running")
        total = json.int("total")
        remaining = json.int("remaining")
        unsyncedBookmarks = json.int("unsyncedBookmarks")
        instructions = json.text("organizeInstructions") ?? ""
        syncHours = json.object("sync")?.int("intervalHours") ?? 0
    }
}

/// Something you said about an item.
struct Said: Identifiable, Equatable, Sendable {
    let id: Int
    let requestId: String
    let value: String?
    let scope: String
    let versus: String?
    let words: String
    let state: String
    let createdAt: Date?

    init(id: Int, _ json: JSON) {
        self.id = id
        requestId = json.text("requestId") ?? ""
        value = json.text("value")
        scope = json.text("scope") ?? ""
        versus = json.text("versus")
        words = json.text("words") ?? ""
        state = json.text("state") ?? "current"
        createdAt = json.time("createdAt")
    }

    static func list(_ rows: [JSON]) -> [Said] { rows.enumerated().map { Said(id: $0.offset, $0.element) } }
}

/// Whether it's deployed, and why DenAtlas thinks so.
struct Standing: Equatable, Sendable {
    let status: String
    let reason: String
    let asOf: Date?

    init(_ json: JSON) {
        status = json.text("status") ?? "unknown"
        reason = json.text("reason") ?? ""
        asOf = json.time("asOf")
    }
}

/// One item in a count.
struct CountRow: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let summary: String?
    let standing: Standing
    let verdict: String?

    init(_ json: JSON) {
        id = json.text("item") ?? ""
        title = json.text("title") ?? "Untitled"
        summary = json.text("summary")
        standing = Standing(json)
        verdict = json.text("verdict")
    }
}

struct Choice: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let detail: String?
}

/// Counted by the server, never by an AI.
struct CountAnswer: @unchecked Sendable {
    let id: String?
    /// The answer, a sentence each.
    let said: [String]
    let total: Int
    let breakdown: [String: Int]
    let borderline: Int
    let rows: [CountRow]
    /// Goes back to the server as it came, apart from what's tapped.
    let plan: JSON

    var chosen: [String] { plan.strings("statuses") }

    init(_ json: JSON) {
        id = json.text("id")
        // The filters show these numbers already.
        said = plainText((json.text("answer") ?? "").components(separatedBy: "\n\n").first ?? "")
            .replacingOccurrences(of: ". ", with: ".\n").components(separatedBy: "\n")
            .filter { !$0.hasPrefix("Of ") && !$0.contains("may or may not belong") }
        total = json.int("total")
        breakdown = (json.object("breakdown") ?? [:]).compactMapValues { ($0 as? NSNumber)?.intValue }
        borderline = json.int("borderline")
        rows = json.each("items").map(CountRow.init)
        plan = json.object("plan") ?? [:]
    }
}

struct OpinionAnswer: @unchecked Sendable {
    var message: String
    var saved: [Said] = []
    /// Undoes what was saved.
    var undo: String?
    var choices: [Choice] = []
    var draft: JSON?
    var missing = false

    init(message: String) { self.message = message }

    init(_ json: JSON) {
        let saved = json.object("saved")
        let choices = json.each("choices")
        if let saved {
            message = "Saved for \(saved.text("title") ?? "it")"
        } else if let name = json.text("missing") {
            message = "Nothing saved is called “\(name)”."
            missing = true
        } else if json["choices"] == nil {
            message = plainText(json.text("answer") ?? "")
        } else if choices.isEmpty {
            message = "Which one do you mean? Say its name, or open it first. Nothing is saved yet."
        } else {
            message = "Which one do you mean? Nothing is saved yet."
        }
        self.saved = Said.list(saved?.each("parts") ?? [])
        undo = saved?.text("requestId")
        self.choices = choices.map {
            Choice(id: $0.text("item") ?? "", title: $0.text("title") ?? "Untitled", detail: hostName(webLink($0.text("url"))) ?? $0.text("source")?.sourceName)
        }
        draft = json.object("draft")
    }
}

/// Written by the AI, or found among what you said.
struct TextAnswer: Sendable {
    let text: String?
    let model: String?
    let records: [AtlasRecord]
}

enum Answer: Sendable {
    case text(TextAnswer)
    case count(CountAnswer)
    case opinion(OpinionAnswer)

    init(_ json: JSON) {
        switch json.text("kind") {
        case "count": self = .count(CountAnswer(json))
        case "opinion": self = .opinion(OpinionAnswer(json))
        default:
            self = .text(TextAnswer(text: json.text("answer"), model: json.text("model"), records: json.each("records").map(AtlasRecord.init)))
        }
    }

    /// For Siri, which reads it out.
    var spoken: String {
        switch self {
        case .count(let count): return count.said.joined(separator: " ")
        case .opinion(let opinion): return opinion.message
        case .text(let answer):
            if let text = answer.text { return plainText(text) }
            guard !answer.records.isEmpty else { return "Nothing saved matches that." }
            return "These match best: " + answer.records.prefix(3).map(\.title).formatted() + "."
        }
    }
}

struct Mark: Identifiable, Equatable, Sendable {
    /// Undoes it.
    let id: String
    let kind: String
    let value: String
    let createdAt: Date?
}

struct Instance: Identifiable, Equatable, Sendable {
    let id: Int
    let title: String
    let link: URL?
    let detail: String
}

struct Related: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let kind: String
    let back: Bool
    let why: String?
}

struct ItemDetail: Sendable {
    let record: AtlasRecord
    /// What it was when read, so a change elsewhere isn't overwritten.
    let revision: Int
    let current: [Said]
    let history: [Said]
    let standing: Standing?
    let fit: Int
    let fitWhy: String?
    let instances: [Instance]
    let marks: [Mark]
    let related: [Related]

    /// What you think of it as a whole.
    var overall: Said? { current.first { $0.scope.isEmpty && $0.versus == nil } }

    /// An article has nothing to say about being deployed.
    var deployable: Bool {
        guard let standing else { return false }
        return fit > 0 || standing.status != "unknown" || !marks.isEmpty
    }

    init(_ json: JSON) {
        let opinions = json.object("opinions") ?? [:]
        let status = json.object("status")
        record = AtlasRecord(json.object("record") ?? [:])
        revision = opinions.int("revision")
        current = Said.list(opinions.each("current"))
        history = Said.list(opinions.each("history")).filter { $0.state != "current" }
        standing = status.map(Standing.init)
        fit = status?.int("fit") ?? 0
        fitWhy = status?.text("fitWhy")
        instances = (status?.each("instances") ?? []).enumerated().map { at, one in
            Instance(
                id: at, title: one.text("title") ?? "Untitled", link: webLink(one.text("url")),
                detail: [one.text("state"), one.text("place"), one.text("source")?.sourceName].compactMap { $0 }.joined(separator: " · ")
            )
        }
        marks = json.each("marks").map {
            Mark(id: $0.text("requestId") ?? "", kind: $0.text("kind") ?? "", value: $0.text("value") ?? "", createdAt: $0.time("createdAt"))
        }
        related = json.each("related").map {
            Related(id: $0.text("item") ?? "", title: $0.text("title") ?? "Untitled", kind: $0.text("kind") ?? "", back: $0.flag("back"), why: $0.text("why"))
        }
    }
}

/// Text without the Markdown that plain text can't show.
func plainText(_ text: String) -> String {
    [(#"!\[[^\]]*\]\([^)]*\)"#, ""), (#"\[([^\]]+)\]\([^)]*\)"#, "$1"), (#"\*\*|(?m)^#+ "#, "")]
        .reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }
        .trimmed
}
