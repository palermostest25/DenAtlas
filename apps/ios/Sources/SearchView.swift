import SwiftUI

private let examples = [
    "How many homelab things have I not deployed?",
    "What’s that service for PDFs?",
    "Which tools do I love?",
    "What’s on Proxmox?",
]

struct SearchView: View {
    @Environment(AppState.self) private var state
    @Binding var settings: Bool
    @FocusState private var typing: Bool

    var body: some View {
        @Bindable var state = state
        NavigationStack(path: $state.searchPath) {
            List {
                Section {
                    Picker("What to do", selection: $state.asking) {
                        Text("Search").tag(false)
                        Text("Ask").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .listRowSeparator(.hidden)
                    box
                }
                if state.working {
                    Text(state.asking ? "Thinking…" : "Searching…").foregroundStyle(.secondary)
                }
                if let problem = state.problem { Text(problem).foregroundStyle(.red) }
                if state.asking { answer } else { results }
            }
            .listSectionSpacing(.compact)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("DenAtlas")
            .navigationDestination(for: String.self) { ItemView(id: $0) }
            .atlasToolbar(settings: $settings, state: state)
            .onChange(of: state.words) { state.typed() }
            .onChange(of: state.asking) { state.typed() }
            // Or the keyboard can come back with the tab, on top of the other tabs.
            .onChange(of: state.tab) { typing = false }
        }
    }

    private var box: some View {
        @Bindable var state = state
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            // A spinner in a row that comes and goes is often shown stopped.
            Image(systemName: state.asking ? "sparkles" : "magnifyingglass")
                .foregroundStyle(.secondary)
                .opacity(state.working ? 0 : 1)
                .overlay { if state.working { ProgressView() } }
            TextField(state.asking ? "Ask, or say what you think…" : "Names, links, tags, ports…", text: $state.words)
                .focused($typing)
                .submitLabel(state.asking ? .send : .search)
                .onSubmit {
                    typing = false
                    if state.asking { state.ask() }
                }
                .accessibilityIdentifier("search-box")
            if !state.words.isEmpty || (state.asking && state.answer != nil) {
                Button("Clear", systemImage: "xmark.circle.fill") {
                    state.clear()
                    typing = true
                }
                .foregroundStyle(.secondary)
            }
            if state.asking {
                Button("Send", systemImage: "arrow.up.circle.fill") {
                    typing = false
                    state.ask()
                }
                .disabled(state.words.isBlank || state.working)
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .imageScale(.large)
    }

    @ViewBuilder private var results: some View {
        if let found = state.found {
            Section {
                ForEach(found.records) { RecordRow(record: $0) }
            } header: {
                HStack {
                    Text(found.records.isEmpty ? "Nothing matches" : found.total == 1 ? "1 match" : "\(found.total) matches")
                    Spacer()
                    Button("Ask instead") {
                        typing = false
                        state.ask()
                    }
                    .font(.footnote)
                }
                .textCase(nil)
            }
        } else if state.words.isBlank {
            tryAsking
        }
    }

    private var tryAsking: some View {
        Section("Try asking") {
            ForEach(examples, id: \.self) { example in
                Button(example) { state.ask(example) }.foregroundStyle(.primary)
            }
        }
    }

    @ViewBuilder private var answer: some View {
        switch state.answer {
        case nil:
            if !state.working { tryAsking }
        case .text(let answer):
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(answer.text.map(plainText) ?? (answer.records.isEmpty ? "Nothing saved matches that." : "These match best."))
                        .textSelection(.enabled)
                    if let model = answer.model { Text("Answered by \(model)").font(.caption).foregroundStyle(.secondary) }
                }
            }
            if !answer.records.isEmpty { Section { ForEach(answer.records) { RecordRow(record: $0) } } }
        case .opinion(let opinion):
            OpinionSection(opinion: opinion)
        case .count(let count):
            CountSections(count: count)
        }
    }
}

private struct CountSections: View {
    @Environment(AppState.self) private var state
    let count: CountAnswer

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                Text(count.said.first ?? "").font(.headline)
                if count.said.count > 1 { Text(count.said.dropFirst().joined(separator: " ")).font(.subheadline) }
                Flow {
                    Chip(title: "All \(count.total)", on: count.chosen.isEmpty) { state.recount(count, []) }
                    ForEach(statuses.filter { count.breakdown[$0, default: 0] > 0 }, id: \.self) { status in
                        Chip(title: "\(statusName(status)) \(count.breakdown[status, default: 0])", status: status, on: count.chosen.contains(status)) {
                            state.recount(count, [status])
                        }
                    }
                }
                if count.borderline > 0 {
                    Text("\(count.borderline) more may or may not belong. Open one to say whether it counts.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
        }
        Section {
            ForEach(count.rows) { row in
                NavigationLink(value: row.id) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.title).font(.headline).lineLimit(2)
                        Flow {
                            StandingView(standing: row.standing).font(.subheadline)
                            if let verdict = row.verdict { Verdict(value: verdict) }
                        }
                        if let summary = row.summary { Text(summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                        Text(line(statusReason(row.standing.reason), ago(row.standing.asOf))).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        } footer: {
            Text("Ask a follow-up above, such as “only monitoring tools” or “the second one is great”.")
        }
    }
}

private struct OpinionSection: View {
    @Environment(AppState.self) private var state
    let opinion: OpinionAnswer

    var body: some View {
        Section {
            Text(opinion.message).font(.headline)
            ForEach(opinion.saved) { SaidRow(said: $0) }
            if let undo = opinion.undo { Button("Undo", systemImage: "arrow.uturn.backward") { state.undoOpinion(undo) } }
            if let draft = opinion.draft {
                ForEach(opinion.choices) { choice in
                    Button { state.choose(choice, for: draft) } label: {
                        VStack(alignment: .leading) {
                            Text(choice.title)
                            if let detail = choice.detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                }
                if opinion.missing { Button("Save it as a note", systemImage: "note.text.badge.plus") { state.saveAsNote(draft) } }
            }
        }
        .disabled(state.working)
    }
}
