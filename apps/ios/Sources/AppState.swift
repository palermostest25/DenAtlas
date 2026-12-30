import SwiftUI

enum AppTab: Hashable { case search, library, organise }

/// A short line at the bottom, with the receipt to undo it if there is one.
struct Notice: Equatable {
    let id = UUID()
    let text: String
    var undo: String?
}

@MainActor
@Observable
final class AppState {
    /// The one the app is showing, for shortcuts that open it.
    static let shared = AppState()

    private(set) var client: AtlasClient?
    var tab = AppTab.search
    var searchPath: [String] = []
    var libraryPath: [String] = []
    var capture: CaptureDraft?
    var notice: Notice?
    private(set) var waiting: [Waiting] = []
    private(set) var hasTodos = false

    // Search and questions
    var asking = false
    var words = ""
    private(set) var found: Matches?
    private(set) var answer: Answer?
    private(set) var working = false
    private(set) var problem: String?
    private var searching: Task<Void, Never>?
    /// What a follow-up is about: the last count, and what was on screen.
    private var prior: String?
    private var shown: [String] = []

    // Library
    var libraryWords = ""
    private(set) var library: Matches?
    private(set) var catalog: Catalog?
    private(set) var kind: String?
    private(set) var tag: String?
    private(set) var opinion: String?
    private(set) var libraryProblem: String?
    private var browsing: Task<Void, Never>?

    private(set) var librarian: LibrarianStatus?

    private init() {
        client = KeychainStore.load().map(AtlasClient.init)
    }

    func connect(_ config: ServerConfig) async throws {
        let client = AtlasClient(config: config)
        try await client.signIn()
        try KeychainStore.save(config)
        self.client = client
        await refresh()
    }

    func signOut() {
        KeychainStore.clear()
        client = nil
        resetSearch()
        browsing?.cancel()
        library = nil
        catalog = nil
        librarian = nil
        waiting = []
        searchPath = []
        libraryPath = []
        tab = .search
    }

    /// Also runs each time the app is opened, as something may have been shared in the meantime.
    func refresh() async {
        guard let client else { return }
        waiting = Outbox.list()
        async let catalog = try? client.catalog()
        async let todos = try? client.hasTodos()
        async let librarian = try? client.librarian()
        await sendWaiting()
        await browse(after: 0).value
        self.catalog = await catalog ?? self.catalog
        hasTodos = await todos ?? hasTodos
        self.librarian = await librarian ?? self.librarian
    }

    func sendWaiting() async {
        guard let client, !Outbox.list().isEmpty else { return }
        await Outbox.flush(with: client)
        waiting = Outbox.list()
    }

    func discard(_ item: Waiting) {
        Outbox.discard(item.id)
        waiting = Outbox.list()
    }

    /// Asks from denatlas://capture?text=…, and never saves by itself.
    func open(_ url: URL) {
        guard url.scheme == "denatlas", url.host == "capture" else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String { items.first { $0.name == name }?.value ?? "" }
        capture = CaptureDraft(text: value("text"), why: value("why"))
    }

    // MARK: Search

    /// Runs one thing at a time, and says what went wrong.
    private func run(after wait: Double = 0, _ job: @escaping (AtlasClient) async throws -> Void) {
        searching?.cancel()
        guard let client else { return }
        searching = Task {
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            guard !Task.isCancelled else { return }
            working = true
            problem = nil
            do {
                try await job(client)
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
            if !Task.isCancelled { working = false }
        }
    }

    func typed() {
        problem = nil
        guard !asking else { return }
        let asked = words.trimmed
        guard !asked.isEmpty else {
            searching?.cancel()
            working = false
            found = nil
            return
        }
        run(after: 0.2) { client in
            let reply = try await client.query(asked, limit: 40)
            guard !Task.isCancelled else { return }
            self.found = reply
            self.shown = reply.records.map(\.id)
            self.prior = nil
        }
    }

    /// Empties the box first, so a follow-up can be typed under the answer.
    func clear() {
        if asking, !words.isEmpty { words = "" } else { resetSearch() }
    }

    private func resetSearch() {
        searching?.cancel()
        working = false
        words = ""
        found = nil
        answer = nil
        problem = nil
        prior = nil
        shown = []
    }

    func ask(_ question: String? = nil) {
        let asked = (question ?? words).trimmed
        guard !asked.isEmpty else { return }
        words = asked
        asking = true
        run { [prior, shown] client in
            let reply = try await client.ask(asked, prior: prior, shown: shown)
            if !Task.isCancelled { self.show(reply) }
        }
    }

    private func show(_ reply: Answer) {
        answer = reply
        switch reply {
        case .count(let count):
            prior = count.id
            shown = count.rows.map(\.id)
        case .text(let text):
            prior = nil
            shown = text.records.map(\.id)
        // An opinion about "the second one" keeps the list it was about.
        case .opinion(let opinion):
            if opinion.undo != nil { browse(after: 0) }
        }
    }

    /// Counts again with other statuses. None means all of them.
    func recount(_ count: CountAnswer, _ statuses: [String]) {
        run { client in
            let reply = try await client.count(count, statuses: statuses)
            if !Task.isCancelled { self.show(reply) }
        }
    }

    /// Saves an opinion for the item that was picked.
    func choose(_ choice: Choice, for draft: JSON) {
        run { client in
            let change = Change.rate(choice.id, draft: draft)
            guard let item = try await client.mark(change) else { return }
            var said = OpinionAnswer(message: "Saved for \(item.record.title)")
            said.saved = item.current.filter { $0.requestId == change.id }
            said.undo = change.id
            self.show(.opinion(said))
        }
    }

    func undoOpinion(_ id: String) {
        run { client in
            _ = try await client.mark(.undo(id))
            self.answer = .opinion(OpinionAnswer(message: "Undone. It’s back to what it was."))
            self.browse(after: 0)
        }
    }

    /// Keeps it as a note by itself when nothing saved goes by that name.
    func saveAsNote(_ draft: JSON) {
        run { client in
            _ = try await client.capture(id: draft.text("requestId") ?? UUID().uuidString, text: draft.text("words") ?? "", why: nil)
            self.answer = .opinion(OpinionAnswer(message: "Saved as a note."))
            self.browse(after: 0)
        }
    }

    // MARK: Library

    @discardableResult
    func browse(after wait: Double = 0.2) -> Task<Void, Never> {
        browsing?.cancel()
        let task = Task {
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            guard !Task.isCancelled, let client else { return }
            do {
                let reply = try await client.query(libraryWords, kind: kind, tag: tag, opinion: opinion)
                guard !Task.isCancelled else { return }
                library = reply
                libraryProblem = nil
            } catch {
                if !Task.isCancelled { libraryProblem = error.localizedDescription }
            }
        }
        browsing = task
        return task
    }

    func pick(kind: String?) {
        self.kind = kind == self.kind ? nil : kind
        browse(after: 0)
    }

    func pick(tag: String?) {
        self.tag = tag == self.tag ? nil : tag
        libraryPath = []
        tab = .library
        browse(after: 0)
    }

    func pick(opinion: String?) {
        self.opinion = opinion
        browse(after: 0)
    }

    // MARK: Saving

    func save(_ draft: CaptureDraft) async throws {
        guard let client else { return }
        let saved = try await draft.save(with: client)
        waiting = Outbox.list()
        notice = Notice(text: saved.text, undo: saved.receipt?.id)
        browse(after: 0)
    }

    func undo(_ notice: Notice) async {
        guard let client, let receipt = notice.undo else { return }
        do {
            try await client.undo(receipt)
            self.notice = Notice(text: "Undone.")
            browse(after: 0)
        } catch {
            self.notice = Notice(text: error.localizedDescription)
        }
    }

    // MARK: Organise

    func followLibrarian() async {
        while !Task.isCancelled {
            if let client, let status = try? await client.librarian() { librarian = status }
            try? await Task.sleep(for: .seconds(5))
        }
    }

    func organise(_ action: String, instructions: String? = nil, keep: Bool = false, edited: Bool = false) async throws {
        guard let client else { return }
        librarian = try await client.organise(action, instructions: instructions, keep: keep, edited: edited)
    }
}
