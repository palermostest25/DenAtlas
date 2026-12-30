import AppIntents

private func signedIn() throws -> AtlasClient {
    guard let config = KeychainStore.load() else { throw ServerError(status: 401, message: "Open DenAtlas and sign in first.") }
    return AtlasClient(config: config)
}

/// "Ask DenAtlas", from Siri, Shortcuts, Spotlight or the Action button.
struct AskIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask DenAtlas"
    static let description = IntentDescription("Asks about what you saved, or remembers what you think of it.")

    @Parameter(title: "Question", requestValueDialog: "What do you want to know?")
    var question: String

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let answer = try await signedIn().ask(question).spoken
        return .result(value: answer, dialog: "\(answer)")
    }
}

struct SaveIntent: AppIntent {
    static let title: LocalizedStringResource = "Save to DenAtlas"
    static let description = IntentDescription("Saves a link or a note.")

    @Parameter(title: "Link or note", requestValueDialog: "What do you want to save?")
    var text: String

    @Parameter(title: "Why you’re saving it")
    var why: String?

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let saved = try await CaptureDraft(text: text, why: why ?? "").save(with: signedIn()).text
        return .result(dialog: "\(saved)")
    }
}

struct DenAtlasShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskIntent(), phrases: ["Ask \(.applicationName)"], shortTitle: "Ask", systemImageName: "sparkles")
        AppShortcut(intent: SaveIntent(), phrases: ["Save to \(.applicationName)"], shortTitle: "Save", systemImageName: "plus")
    }
}
