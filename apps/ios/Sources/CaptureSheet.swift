import SwiftUI

struct CaptureSheet: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @State var draft: CaptureDraft
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form { CaptureForm(draft: $draft, todos: state.hasTodos, problem: problem) }
                .navigationTitle(draft.todo ? "Add to-do" : "Save to DenAtlas")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(draft.todo ? "Add" : "Save") { Task { await save() } }
                            .disabled(busy || draft.text.isBlank)
                    }
                }
        }
        .interactiveDismissDisabled(!draft.text.isBlank)
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await state.save(draft)
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }
}
