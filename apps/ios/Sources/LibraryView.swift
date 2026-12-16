import SwiftUI

struct LibraryView: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.openURL) private var openURL
    @Binding var showSettings: Bool

    var body: some View {
        NavigationStack {
            List {
                if let kinds = state.catalog?.kinds, !kinds.isEmpty {
                    Section {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                filterChip(title: "All", active: state.selectedKind == nil) {
                                    state.selectedKind = nil
                                    Task { await state.loadLibrary() }
                                }
                                ForEach(kinds) { facet in
                                    filterChip(
                                        title: "\(facet.name.capitalized) (\(facet.count))",
                                        active: state.selectedKind == facet.name
                                    ) {
                                        state.selectedKind = state.selectedKind == facet.name ? nil : facet.name
                                        Task { await state.loadLibrary() }
                                    }
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                    .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
                }

                if let err = state.libraryError {
                    Text(err).foregroundStyle(.red).font(.footnote)
                }

                if state.isLoadingLibrary && state.records.isEmpty {
                    HStack {
                        Spacer()
                        ProgressView()
                        Spacer()
                    }
                } else {
                    Section(header: Text("\(state.totalMatched) matching records")) {
                        ForEach(state.records) { rec in
                            recordRow(rec)
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Library")
            .searchable(text: $state.searchQuery, prompt: "Search bookmarks, stars, services…")
            .onSubmit(of: .search) {
                Task { await state.loadLibrary() }
            }
            .onChange(of: state.searchQuery) { _, _ in
                state.scheduleLibrarySearch()
            }
            .refreshable {
                await state.refreshAll()
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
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

    private func filterChip(title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.caption.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(active ? Color.accentColor : Color(.tertiarySystemFill), in: Capsule())
                .foregroundStyle(active ? .white : .primary)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func recordRow(_ rec: AtlasRecord) -> some View {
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
                    .lineLimit(3)
            } else if let text = rec.text, !text.isEmpty, text != rec.title {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            if let tags = rec.tags, !tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(tags.prefix(5), id: \.self) { tag in
                            Button {
                                state.selectedTag = state.selectedTag == tag ? nil : tag
                                Task { await state.loadLibrary() }
                            } label: {
                                Text("#\(tag)")
                                    .font(.caption2)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(
                                        state.selectedTag == tag ? Color.accentColor.opacity(0.25) : Color(.tertiarySystemFill),
                                        in: Capsule()
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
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
        .padding(.vertical, 4)
    }
}
