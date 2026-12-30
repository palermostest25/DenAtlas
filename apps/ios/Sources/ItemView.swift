import SwiftUI

private func relation(_ one: Related) -> String {
    switch one.kind {
    case "similar": "shares tags"
    case "alternative to": "alternative"
    case "module of": one.back ? "a module of this" : "this is a module of it"
    case "runs on": one.back ? "runs on this" : "this runs on it"
    case "source code": one.back ? "this is its source code" : "its source code"
    case "official site": one.back ? "this is its official site" : "its official site"
    case "fork of": one.back ? "a fork of this" : "this is a fork of it"
    case "mentioned in": one.back ? "mentioned here" : "mentions this"
    default: "related"
    }
}

private func role(_ name: String) -> String {
    switch name {
    case "repo": "Repository"
    case "site": "Website"
    case "note": "Note"
    case "task": "To-do"
    case "ui": "Web UI"
    case "container": "Container"
    case "guest": "Virtual machine"
    case "app": "App"
    case "stack": "Stack"
    case "host": "Host"
    case "seen": "Found on the network"
    case "part": "Part of it"
    default: "Link"
    }
}

/// Everything about one item, and what you think of it.
struct ItemView: View {
    @Environment(AppState.self) private var state
    @Environment(\.openURL) private var openURL
    let id: String
    @State private var item: ItemDetail?
    @State private var problem: String?
    @State private var busy = false
    /// What the last change can be undone with.
    @State private var last: String?
    @State private var writing = false
    @State private var forgetting = false
    @State private var earlier = false

    var body: some View {
        List {
            if let item {
                about(item)
                if let problem { Text(problem).foregroundStyle(.red) }
                Group {
                    take(item)
                    if let standing = item.standing { home(item, standing) }
                }
                .disabled(busy)
                related(item)
                sources(item)
            } else if let problem {
                Text(problem).foregroundStyle(.red)
                Button("Try again") { Task { await load() } }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(item?.record.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let link = item?.record.link { Button("Share", systemImage: "square.and.arrow.up") { share(link) } } }
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $writing) {
            NoteSheet { value, about, words in
                if let item { change(.rate(item, value: value, about: about, words: words), undoable: true) }
            }
        }
        .confirmationDialog("Forget everything you said about it? This deletes your reactions, notes and their history for good.", isPresented: $forgetting, titleVisibility: .visible) {
            Button("Forget all", role: .destructive) { if let item { change(.forget(item)) } }
        }
    }

    private func load() async {
        guard let client = state.client else { return }
        do {
            item = try await client.item(id)
            problem = nil
        } catch is CancellationError {
        } catch {
            problem = error.localizedDescription
        }
    }

    private func change(_ change: Change, undoable: Bool = false) {
        guard let client = state.client, !busy else { return }
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                // Undoing and forgetting don't give the item back.
                if let saved = try await client.mark(change) { item = saved } else { await load() }
                last = undoable ? change.id : nil
                state.browse(after: 0)
            } catch {
                if (error as? ServerError)?.status == 409 { await load() }
                problem = error.localizedDescription
            }
        }
    }

    @ViewBuilder private func about(_ item: ItemDetail) -> some View {
        let record = item.record
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(record.title).font(.title2.bold())
                Text(line(record.kind, record.source, ago(record.createdAt))).font(.subheadline).foregroundStyle(.secondary)
                if let about = record.about { Text(about) }
                // A note is worth reading in full. What's behind a link is a tap away.
                if record.link == nil, record.summary != nil, let text = record.text { Text(text).font(.callout) }
                if let why = record.why { Text("Why you saved it: \(why)").font(.callout).foregroundStyle(.secondary) }
                if !record.tags.isEmpty {
                    Flow { ForEach(record.tags, id: \.self) { tag in Chip(title: "#\(tag)", on: false) { state.pick(tag: tag) } } }
                }
            }
            .textSelection(.enabled)
            .padding(.vertical, 4)
            if let link = record.link {
                Button("Open \(hostName(link) ?? "link")", systemImage: "safari") { openURL(link) }
            }
        }
    }

    @ViewBuilder private func take(_ item: ItemDetail) -> some View {
        Section("My take") {
            Flow {
                ForEach(reactions, id: \.self) { value in
                    let on = item.overall?.value == value
                    Chip(title: reactionName(value), icon: reactionIcon(value), on: on) {
                        // A note without a reaction gets one. Another reaction is a
                        // change of mind, so what was said before is history.
                        if !on { change(.rate(item, value: value, words: item.overall?.value == nil ? item.overall?.words ?? "" : ""), undoable: true) }
                    }
                }
            }
            .padding(.vertical, 4)
            // The buttons already show a reaction without any words.
            ForEach(item.current.filter { !$0.words.isBlank || !$0.scope.isEmpty || $0.versus != nil }) { SaidRow(said: $0) }
            Flow(spacing: 18) {
                Button("Add a note") { writing = true }
                if let last { Button("Undo") { change(.undo(last)) } }
                if !item.current.isEmpty { Button("Clear") { change(.clear(item), undoable: true) } }
                if !item.current.isEmpty || !item.history.isEmpty { Button("Forget all", role: .destructive) { forgetting = true } }
            }
            .buttonStyle(.borderless)
            if !item.history.isEmpty {
                DisclosureGroup("\(item.history.count) earlier", isExpanded: $earlier) { ForEach(item.history) { SaidRow(said: $0) } }
            }
        }
    }

    @ViewBuilder private func home(_ item: ItemDetail, _ standing: Standing) -> some View {
        let placed = item.marks.first { $0.kind == "homelab" }
        Section("At home") {
            if item.deployable {
                VStack(alignment: .leading, spacing: 4) {
                    StandingView(standing: standing)
                    Text(line(statusReason(standing.reason), ago(standing.asOf))).font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(item.instances) { LinkRow(title: $0.title, detail: $0.detail, link: $0.link) }
            }
            Text(belongs(item, placed)).font(.footnote).foregroundStyle(.secondary)
            if item.deployable, standing.status != "running", !item.marks.contains(where: { $0.kind == "deploy" }) {
                Button("Mark undeployed") { change(.mark(item, "deploy", "undeployed")) }
            }
            if placed == nil {
                Button(item.fit == 2 ? "Exclude from homelab" : "Count as homelab") { change(.mark(item, "homelab", item.fit == 2 ? "out" : "in")) }
            }
            ForEach(item.marks) { mark in
                HStack {
                    Text(line(mark.kind == "deploy" ? "You marked it undeployed" : mark.value == "in" ? "You counted it as homelab" : "You excluded it", ago(mark.createdAt)))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Undo") { change(.undo(mark.id)) }.buttonStyle(.borderless)
                }
            }
        }
    }

    private func belongs(_ item: ItemDetail, _ placed: Mark?) -> String {
        if let placed {
            return placed.value == "in" ? "Counts as part of your homelab, because you said so." : "Doesn’t count as part of your homelab, because you said so."
        }
        let said = switch item.fit {
        case 2: "Counts as part of your homelab."
        case 1: "May or may not belong in a homelab."
        default: "Doesn’t count as part of your homelab."
        }
        return [said, item.fitWhy].compactMap { $0 }.joined(separator: " ")
    }

    @ViewBuilder private func related(_ item: ItemDetail) -> some View {
        if !item.related.isEmpty {
            Section("Related") {
                ForEach(item.related) { one in
                    NavigationLink(value: one.id) {
                        VStack(alignment: .leading) {
                            Text(one.title)
                            Text(line(relation(one), one.why)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func sources(_ item: ItemDetail) -> some View {
        let sources = item.record.sources
        if !sources.isEmpty {
            Section(sources.count == 1 ? "Where it came from" : "\(sources.count) sources") {
                ForEach(sources) { LinkRow(title: $0.title, detail: line(role($0.role), $0.source, hostName($0.link), ago($0.createdAt)), link: $0.link) }
            }
        }
    }
}

private struct LinkRow: View {
    @Environment(\.openURL) private var openURL
    let title: String
    let detail: String
    let link: URL?

    var body: some View {
        Button { if let link { openURL(link) } } label: {
            HStack {
                VStack(alignment: .leading) {
                    Text(title).foregroundStyle(Color.primary)
                    Text(detail).font(.caption).foregroundStyle(Color.secondary)
                }
                Spacer()
                if link != nil { Image(systemName: "arrow.up.right").imageScale(.small) }
            }
        }
        .disabled(link == nil)
    }
}

private struct NoteSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onSave: (String?, String, String) -> Void
    @State private var words = ""
    @State private var about = ""
    @State private var value: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("In your own words") {
                    TextField("What do you think of it?", text: $words, axis: .vertical).lineLimit(3...8).accessibilityIdentifier("note-text")
                }
                Section("What for?") { TextField("Optional", text: $about) }
                Section {
                    Flow {
                        ForEach(reactions, id: \.self) { one in
                            Chip(title: reactionName(one), icon: reactionIcon(one), on: value == one) { value = value == one ? nil : one }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .navigationTitle("Add a note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        dismiss()
                        onSave(value, String(about.prefix(80)), String(words.trimmed.prefix(2000)))
                    }
                    .disabled(words.isBlank && value == nil)
                }
            }
        }
    }
}
