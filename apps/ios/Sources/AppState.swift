import Foundation
import SwiftUI

enum SearchMode: String, CaseIterable, Identifiable {
    case search
    case askAI

    var id: String { rawValue }
    var label: String {
        switch self {
        case .search: return "Search"
        case .askAI: return "Ask AI"
        }
    }
}

@MainActor
final class AppState: ObservableObject {
    @Published var config: ServerConfig?
    @Published var isSignedIn = false
    @Published var records: [AtlasRecord] = []
    @Published var totalMatched: Int = 0
    @Published var catalog: AtlasCatalog?
    @Published var librarian: LibrarianStatus?

    @Published var homeMode: SearchMode = .search
    @Published var askQuery: String = ""
    @Published var quickResults: [AtlasRecord] = []
    @Published var quickTotalMatched: Int = 0
    @Published var isSearchingQuick = false
    @Published var quickSearchError: String?

    @Published var askResponse: AskResponse?
    @Published var isAsking = false
    @Published var askError: String?

    @Published var searchQuery: String = ""
    @Published var selectedKind: String?
    @Published var selectedTag: String?
    @Published var isLoadingLibrary = false
    @Published var libraryError: String?

    @Published var isSyncing = false
    @Published var librarianError: String?
    @Published var lastReceipt: CaptureReceipt?
    @Published var pendingCaptureText: String = ""
    @Published var pendingCaptureWhy: String = ""
    @Published var showCaptureSheet = false

    private var client: AtlasClient?
    private var quickSearchTask: Task<Void, Never>?
    private var librarySearchTask: Task<Void, Never>?

    init() {
        if let saved = KeychainStore.load() {
            self.config = saved
            self.client = AtlasClient(config: saved)
            self.isSignedIn = true
            Task {
                await bootstrapSession()
            }
        }
    }

    func handleIncomingURL(_ url: URL) {
        guard url.scheme?.lowercased() == "denatlas", url.host?.lowercased() == "capture" else { return }
        let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let text = comps?.queryItems?.first(where: { $0.name == "text" })?.value ?? ""
        let why = comps?.queryItems?.first(where: { $0.name == "why" })?.value ?? ""
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            pendingCaptureText = text
            pendingCaptureWhy = why
            showCaptureSheet = true
        }
    }

    func connect(with newConfig: ServerConfig) async throws {
        let newClient = AtlasClient(config: newConfig)
        try await newClient.signIn()
        try KeychainStore.save(newConfig)
        self.config = newConfig
        self.client = newClient
        self.isSignedIn = true
        await refreshAll()
    }

    func signOut() {
        KeychainStore.clear()
        self.config = nil
        self.client = nil
        self.isSignedIn = false
        self.records = []
        self.quickResults = []
        self.askResponse = nil
        self.catalog = nil
        self.librarian = nil
    }

    private func bootstrapSession() async {
        guard let client else { return }
        if client.config.authMode == .password {
            try? await client.signIn()
        }
        await refreshAll()
    }

    func refreshAll() async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.loadLibrary() }
            group.addTask { await self.loadCatalog() }
            group.addTask { await self.loadLibrarian() }
        }
    }

    func loadCatalog() async {
        guard let client else { return }
        if let cat = try? await client.catalog() {
            self.catalog = cat
        }
    }

    func scheduleQuickSearch() {
        quickSearchTask?.cancel()
        let trimmed = askQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            quickResults = []
            quickTotalMatched = 0
            quickSearchError = nil
            isSearchingQuick = false
            return
        }
        quickSearchTask = Task {
            try? await Task.sleep(nanoseconds: 220_000_000)
            if Task.isCancelled { return }
            await runQuickSearch()
        }
    }

    func runQuickSearch(_ overrideQuery: String? = nil) async {
        guard let client else { return }
        let q = (overrideQuery ?? askQuery).trimmingCharacters(in: .whitespacesAndNewlines)
        if let overrideQuery { askQuery = overrideQuery }
        guard !q.isEmpty else {
            quickResults = []
            quickTotalMatched = 0
            return
        }
        isSearchingQuick = true
        quickSearchError = nil
        defer { isSearchingQuick = false }
        do {
            let resp = try await client.query(q: q, kind: nil, tag: nil, limit: 40)
            self.quickResults = resp.records
            self.quickTotalMatched = resp.totalMatched ?? resp.records.count
        } catch {
            self.quickSearchError = error.localizedDescription
        }
    }

    func scheduleLibrarySearch() {
        librarySearchTask?.cancel()
        librarySearchTask = Task {
            try? await Task.sleep(nanoseconds: 240_000_000)
            if Task.isCancelled { return }
            await loadLibrary()
        }
    }

    func loadLibrary() async {
        guard let client else { return }
        isLoadingLibrary = true
        libraryError = nil
        defer { isLoadingLibrary = false }
        do {
            let resp = try await client.query(
                q: searchQuery,
                kind: selectedKind,
                tag: selectedTag,
                limit: 60
            )
            self.records = resp.records
            self.totalMatched = resp.totalMatched ?? resp.records.count
        } catch {
            self.libraryError = error.localizedDescription
        }
    }

    func runAsk(_ overrideQuestion: String? = nil) async {
        guard let client else { return }
        let q = (overrideQuestion ?? askQuery).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        if let overrideQuestion { askQuery = overrideQuestion }
        homeMode = .askAI
        isAsking = true
        askError = nil
        defer { isAsking = false }
        do {
            let resp = try await client.ask(question: q)
            self.askResponse = resp
        } catch {
            self.askError = error.localizedDescription
        }
    }

    func capture(text: String, why: String?) async throws {
        guard let client else { throw AtlasClientError.unauthorized }
        let receipt = try await client.capture(text: text, why: why)
        self.lastReceipt = receipt
        await refreshAll()
    }

    func undoLastCapture() async {
        guard let client, let receipt = lastReceipt else { return }
        try? await client.undo(receiptId: receipt.receiptId)
        self.lastReceipt = nil
        await refreshAll()
    }

    func loadLibrarian() async {
        guard let client else { return }
        do {
            self.librarian = try await client.librarianStatus()
            self.librarianError = nil
        } catch {
            self.librarianError = error.localizedDescription
        }
    }

    func triggerLibrarian(
        action: String,
        instructions: String? = nil,
        saveInstructions: Bool = false,
        includeEdited: Bool = false
    ) async {
        guard let client else { return }
        isSyncing = true
        librarianError = nil
        defer { isSyncing = false }
        do {
            self.librarian = try await client.librarianAction(
                action: action,
                instructions: instructions,
                saveInstructions: saveInstructions,
                includeEdited: includeEdited
            )
            await loadCatalog()
            await loadLibrary()
        } catch {
            self.librarianError = error.localizedDescription
        }
    }
}
