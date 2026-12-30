import SwiftUI

private let opinions: [(value: String?, name: String)] = [
    (nil, "Any opinion"), ("love", "Loved"), ("like", "Liked"), ("meh", "Meh"), ("dislike", "Disliked"), ("noted", "Has notes"), ("none", "Unrated"),
]

struct LibraryView: View {
    @Environment(AppState.self) private var state
    @Binding var settings: Bool

    var body: some View {
        @Bindable var state = state
        NavigationStack(path: $state.libraryPath) {
            List {
                Section {
                    ScrollView(.horizontal) { filters }
                        .scrollIndicators(.hidden)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
                if let problem = state.libraryProblem { Text(problem).foregroundStyle(.red) }
                if let library = state.library {
                    Section {
                        ForEach(library.records) { RecordRow(record: $0) }
                    } header: {
                        Text(library.records.isEmpty ? "Nothing here matches" : library.total == 1 ? "1 item" : "\(library.total) items").textCase(nil)
                    } footer: {
                        if library.total > library.records.count { Text("Showing the first \(library.records.count). Search to narrow it down.") }
                    }
                } else if state.libraryProblem == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .listSectionSpacing(.compact)
            .searchable(text: $state.libraryWords, prompt: "Filter your library")
            .onChange(of: state.libraryWords) { state.browse() }
            .refreshable { await state.refresh() }
            .navigationTitle("Library")
            .navigationDestination(for: String.self) { ItemView(id: $0) }
            .atlasToolbar(settings: $settings, state: state)
        }
    }

    private var filters: some View {
        HStack(spacing: 8) {
            Menu {
                Picker("Opinion", selection: Binding(get: { state.opinion }, set: { state.pick(opinion: $0) })) {
                    ForEach(opinions, id: \.value) { Text($0.name).tag($0.value) }
                }
            } label: {
                HStack(spacing: 5) {
                    Text(opinions.first { $0.value == state.opinion }?.name ?? "Any opinion")
                    Image(systemName: "chevron.down").imageScale(.small)
                }
                .font(.subheadline.weight(state.opinion == nil ? .regular : .semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(state.opinion == nil ? AnyShapeStyle(.fill.tertiary) : AnyShapeStyle(.tint.opacity(0.2)), in: .capsule)
            }
            if let tag = state.tag { Chip(title: "#\(tag)", icon: "xmark", on: true) { state.pick(tag: tag) } }
            Chip(title: state.catalog.map { "All \($0.total)" } ?? "All", on: state.kind == nil) { state.pick(kind: nil) }
            ForEach(state.catalog?.kinds ?? []) { facet in
                Chip(title: "\(facet.name.capitalized) \(facet.count)", on: state.kind == facet.name) { state.pick(kind: facet.name) }
            }
        }
        .padding(.vertical, 4)
    }
}
