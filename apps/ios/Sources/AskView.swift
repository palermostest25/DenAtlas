import SwiftUI

struct AskView: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.openURL) private var openURL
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

                    if state.homeMode == .search {
                        searchResultsSection
                    } else {
                        askAISection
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
                        state.pendingCaptureText = ""
                        state.pendingCaptureWhy = ""
                        state.showCaptureSheet = true
                    } label: {
                        Image(systemName: "plus")
                    }
                }
            }
        }
    }

    private var searchCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("Mode", selection: $state.homeMode) {
                ForEach(SearchMode.allCases) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .onChange(of: state.homeMode) { _, newMode in
                if newMode == .search && !state.askQuery.trimmingCharacters(in: .whitespaces).isEmpty {
                    state.scheduleQuickSearch()
                }
            }

            HStack(spacing: 8) {
                Image(systemName: state.homeMode == .search ? "magnifyingglass" : "sparkles")
                    .foregroundStyle(.tint)
                TextField(
                    state.homeMode == .search
                        ? "Search exact names, URLs, tags, ports…"
                        : "Ask AI anything about your knowledge base…",
                    text: $state.askQuery
                )
                .submitLabel(.search)
                .onChange(of: state.askQuery) { _, _ in
                    if state.homeMode == .search {
                        state.scheduleQuickSearch()
                    }
                }
                .onSubmit {
                    Task {
                        if state.homeMode == .search {
                            await state.runQuickSearch()
                        } else {
                            await state.runAsk()
                        }
                    }
                }
                if !state.askQuery.isEmpty {
                    Button {
                        state.askQuery = ""
                        state.quickResults = []
                        state.quickTotalMatched = 0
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
                if state.homeMode == .search {
                    Button {
                        Task { await state.runAsk() }
                    } label: {
                        Label("Ask AI", systemImage: "sparkles")
                            .fontWeight(.medium)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(state.isAsking || state.askQuery.trimmingCharacters(in: .whitespaces).isEmpty)
                } else {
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
    }

    @ViewBuilder
    private var searchResultsSection: some View {
        let trimmed = state.askQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if state.isSearchingQuick && state.quickResults.isEmpty {
            HStack(spacing: 10) {
                ProgressView()
                Text("Searching…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 4)
        } else if let err = state.quickSearchError {
            Text(err)
                .font(.footnote)
                .foregroundStyle(.red)
        } else if !trimmed.isEmpty {
            if state.quickResults.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("No exact matches for \"\(trimmed)\".")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Button {
                        Task { await state.runAsk(trimmed) }
                    } label: {
                        Label("Ask AI about \"\(trimmed)\"", systemImage: "sparkles")
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
            } else {
                HStack {
                    Text("\(state.quickTotalMatched) match\(state.quickTotalMatched == 1 ? "" : "es")")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button {
                        Task { await state.runAsk(trimmed) }
                    } label: {
                        Label("Summarise with AI", systemImage: "sparkles")
                            .font(.caption.weight(.medium))
                    }
                }
                VStack(spacing: 10) {
                    ForEach(state.quickResults) { rec in
                        quickRecordCard(rec)
                    }
                }
            }
        } else {
            quickSuggestions
        }
    }

    @ViewBuilder
    private var askAISection: some View {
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

    private func quickRecordCard(_ rec: AtlasRecord) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                Text(rec.title)
                    .font(.headline)
                    .lineLimit(2)
                Spacer(minLength: 8)
                if let kind = rec.kind, !kind.isEmpty {
                    Text(kind)
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color.accentColor.opacity(0.15), in: Capsule())
                        .foregroundStyle(.tint)
                }
            }
            if let summary = rec.summary, !summary.isEmpty {
                Text(summary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            } else if let text = rec.text, !text.isEmpty, text != rec.title {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            HStack {
                if let source = rec.source {
                    Text(source)
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
                Spacer()
                if let url = rec.directURL {
                    Button {
                        openURL(url)
                    } label: {
                        Label(rec.hostBadge ?? "Open", systemImage: "arrow.up.right")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }
            }
        }
        .padding(14)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    private var quickSuggestions: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Quick questions & shortcuts")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            ForEach(prompts, id: \.self) { prompt in
                Button {
                    Task { await state.runAsk(prompt) }
                } label: {
                    HStack {
                        Image(systemName: "sparkles")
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
