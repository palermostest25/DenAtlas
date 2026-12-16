import SwiftUI

struct CaptureSheet: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var why = ""
    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Link or Note") {
                    TextField("Paste a URL, service link, or note…", text: $text, axis: .vertical)
                        .lineLimit(4...8)
                }
                Section("Context (Optional)") {
                    TextField("Why are you saving this?", text: $why)
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Quick Capture")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if text.isEmpty && !state.pendingCaptureText.isEmpty {
                    text = state.pendingCaptureText
                    why = state.pendingCaptureWhy
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await submit() }
                    }
                    .disabled(busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    private func submit() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await state.capture(text: text, why: why)
            state.pendingCaptureText = ""
            state.pendingCaptureWhy = ""
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
