import SwiftUI

struct AskView: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.openURL) private var openURL
    @Binding var showCapture: Bool
    @Binding var showSettings: Bool

    private let prompts = [
        "What's that service for PDFs?",
        "Where is Proxmox?",
        "Show my TrueNAS media apps",
        "Password manager & 2FA tools",
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    searchCard

                    if let receipt = state.lastReceipt {
                        HStack {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                            Text("Saved \(receipt.count) item\(receipt.count == 1 ? "" : "s")")
                                .font(.subheadline)
                            Spacer()
                            Button("Undo") {
                                Task { await state.undoLastCapture() }
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                        .padding(12)
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
                    }

                    if state.isAsking {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Searching your knowledge base…")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
                    }

                    if let err = state.askError {
                        Text(err)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .padding()
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                    }

                    if let resp = state.askResponse {
                        answerCard(resp)
                    } else if !state.isAsking {
                        quickSuggestions
                    }
                }
                .padding()
            }
            .navigationTitle("DenAtlas")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showCapture = true
                    } label: {
                        Image(systemName: "plus")
                    }
                }
            }
        }
    }

    private var searchCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .foregroundStyle(.tint)
                TextField("Ask anything about your homelab or bookmarks…", text: $state.askQuery)
                    .submitLabel(.search)
                    .onSubmit {
                        Task { await state.runAsk() }
                    }
                if !state.askQuery.isEmpty {
                    Button {
                        state.askQuery = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(12)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))

            HStack {
                if let lib = state.librarian, let total = lib.total {
                    Text("\(total) items · \(lib.organised ?? 0) AI-organised")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    Task { await state.runAsk() }
                } label: {
                    Label("Ask AI", systemImage: "arrow.up.circle.fill")
                        .fontWeight(.semibold)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(state.isAsking || state.askQuery.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
    }

    private var quickSuggestions: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Try asking")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            ForEach(prompts, id: \.self) { prompt in
                Button {
                    Task { await state.runAsk(prompt) }
                } label: {
                    HStack {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.tint)
                        Text(prompt)
                            .foregroundStyle(.primary)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .padding(12)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private func answerCard(_ resp: AskResponse) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("AI Answer", systemImage: "sparkles")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.tint)
                Spacer()
                if let model = resp.model {
                    Text(model)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            if let answer = resp.answer, !answer.isEmpty {
                if let attributed = try? AttributedString(
                    markdown: answer,
                    options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
                ) {
                    Text(attributed)
                        .font(.body)
                        .textSelection(.enabled)
                } else {
                    Text(answer)
                        .font(.body)
                        .textSelection(.enabled)
                }
            } else {
                Text("No matching answer found in your library.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            let linkRecords = (resp.records ?? []).prefix(6).filter { $0.directURL != nil }
            if !linkRecords.isEmpty {
                Divider()
                Text("Quick Links")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(linkRecords.enumerated()), id: \.element.id) { idx, rec in
                        if let url = rec.directURL {
                            Button {
                                openURL(url)
                            } label: {
                                HStack(spacing: 8) {
                                    Text("[\(idx + 1)]")
                                        .font(.caption.monospacedDigit().bold())
                                        .foregroundStyle(.tint)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(rec.title)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                        if let host = rec.hostBadge {
                                            Text(host)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: "arrow.up.right.square")
                                        .foregroundStyle(.tint)
                                }
                                .padding(10)
                                .background(Color(.tertiarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .padding(16)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
    }
}
