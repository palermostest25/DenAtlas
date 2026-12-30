import SwiftUI

@main
struct DenAtlasApp: App {
    @State private var state = AppState.shared
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if state.client == nil { ConnectView() } else { MainView() }
            }
            .environment(state)
            .onOpenURL { state.open($0) }
            .onChange(of: phase, initial: true) { if phase == .active { Task { await state.refresh() } } }
        }
    }
}

private struct MainView: View {
    @Environment(AppState.self) private var state
    @State private var settings = false
    @State private var showWaiting = false

    var body: some View {
        @Bindable var state = state
        TabView(selection: $state.tab) {
            SearchView(settings: $settings).bars { bars }.tabItem { Label("Search", systemImage: "magnifyingglass") }.tag(AppTab.search)
            LibraryView(settings: $settings).bars { bars }.tabItem { Label("Library", systemImage: "books.vertical") }.tag(AppTab.library)
            OrganiseView(settings: $settings).bars { bars }.tabItem { Label("Organise", systemImage: "wand.and.stars") }.tag(AppTab.organise)
        }
        .sheet(item: $state.capture) { CaptureSheet(draft: $0) }
        .sheet(isPresented: $settings) { SettingsSheet() }
        .sheet(isPresented: $showWaiting) { WaitingSheet() }
    }

    @ViewBuilder private var bars: some View {
        VStack(spacing: 8) {
            if !state.waiting.isEmpty {
                Button { showWaiting = true } label: {
                    Label("\(state.waiting.count) waiting to be saved", systemImage: "icloud.slash").frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .bar()
            }
            if let notice = state.notice {
                HStack {
                    Text(notice.text).frame(maxWidth: .infinity, alignment: .leading)
                    if notice.undo != nil { Button("Undo") { Task { await state.undo(notice) } } }
                }
                .bar()
                .task(id: notice.id) {
                    try? await Task.sleep(for: .seconds(notice.undo == nil ? 4 : 8))
                    if !Task.isCancelled, state.notice == notice { state.notice = nil }
                }
            }
        }
        .padding(.horizontal)
        .padding(.bottom, 8)
        .animation(.default, value: state.notice)
    }
}

private extension View {
    func bar() -> some View {
        font(.subheadline).padding(12).background(.regularMaterial, in: .rect(cornerRadius: 14)).shadow(color: .black.opacity(0.12), radius: 6, y: 2)
    }

    func bars(@ViewBuilder _ content: () -> some View) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0, content: content)
    }
}

private struct WaitingSheet: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(state.waiting) { item in
                        VStack(alignment: .leading) {
                            Text(item.text).lineLimit(3)
                            if let refused = item.refused { Text(refused).font(.footnote).foregroundStyle(.red) }
                        }
                        .swipeActions { Button("Delete", role: .destructive) { state.discard(item) } }
                    }
                } footer: {
                    Text("These are on this device, and are sent when you open DenAtlas and your server can be reached.")
                }
            }
            .navigationTitle("Waiting to be saved")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send now") {
                        dismiss()
                        Task { await state.refresh() }
                    }
                }
            }
        }
    }
}
