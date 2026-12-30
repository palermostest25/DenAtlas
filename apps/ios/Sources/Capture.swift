import SwiftUI

/// What's being saved, in the app and in the share sheet.
struct CaptureDraft: Identifiable {
    let id = UUID()
    var text = ""
    var why = ""
    var todo = false

    /// What to say about it, and how to undo it if the server has it.
    func save(with client: AtlasClient) async throws -> (text: String, receipt: Receipt?) {
        if todo {
            try await client.addTodo([text.trimmed, why.trimmed].filter { !$0.isEmpty }.joined(separator: " – "))
            return ("Added to your to-do list.", nil)
        }
        guard let receipt = try await Outbox.save(text, why: why.isBlank ? nil : why, with: client) else {
            return ("Kept on this device. It’s sent when you open DenAtlas and your server can be reached.", nil)
        }
        return (receipt.title.map { "Saved as “\($0)”." } ?? "Saved.", receipt)
    }
}

struct CaptureForm: View {
    @Binding var draft: CaptureDraft
    let todos: Bool
    let problem: String?
    @FocusState private var writing: Bool

    var body: some View {
        Section(draft.todo ? "What to do" : "Link or note") {
            TextField(draft.todo ? "Something to do" : "Paste a link or write a note", text: $draft.text, axis: .vertical)
                .lineLimit(3...8)
                .focused($writing)
                .accessibilityIdentifier("capture-text")
        }
        Section(draft.todo ? "Details" : "Why are you saving it?") {
            TextField("Optional", text: $draft.why, axis: .vertical)
                .lineLimit(1...4)
        }
        if todos {
            Toggle("Put it on my to-do list instead", isOn: $draft.todo)
        }
        if let problem { Text(problem).foregroundStyle(.red) }
        EmptyView().onAppear { if draft.text.isEmpty { writing = true } }
    }
}
