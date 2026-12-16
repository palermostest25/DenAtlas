import Foundation
import SwiftUI

@MainActor
final class AppState: ObservableObject {
    @Published var config: ServerConfig?
    @Published var isSignedIn = false
    @Published var records: [AtlasRecord] = []
    @Published var totalMatched: Int = 0
    @Published var catalog: AtlasCatalog?
    @Published var librarian: LibrarianStatus?

    @Published var askQuery: String = ""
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

    private var client: AtlasClient?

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
