import SwiftUI

struct OrganiseView: View {
    @Environment(AppState.self) private var state
    @Binding var settings: Bool
    @State private var rules = ""
    @State private var keep = true
    @State private var edited = false
    @State private var busy = false
    @State private var asking = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                if let librarian = state.librarian {
                    progress(librarian)
                    if let problem { Text(problem).foregroundStyle(.red) }
                    Section { actions(librarian) }.disabled(busy)
                    Section("Organise it your way") {
                        TextField("How should it be organised?", text: $rules, axis: .vertical).lineLimit(3...8)
                        Toggle("Do this for new items too", isOn: $keep)
                        Toggle("Include items I edited", isOn: $edited)
                        Button("Reorganise everything") { asking = true }.disabled(busy)
                    }
                } else {
                    Text("Organising is for the person who runs the server.").foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Organise")
            .atlasToolbar(settings: $settings, state: state)
            // Progress moves on while it's on screen.
            .task { await state.followLibrarian() }
            .onChange(of: state.librarian?.instructions, initial: true) { rules = state.librarian?.instructions ?? "" }
            .confirmationDialog("Every item gets a new title, summary and tags from the AI. Links and notes stay as they are.", isPresented: $asking, titleVisibility: .visible) {
                Button("Reorganise everything") { act("reorganize", rules) }
            }
        }
    }

    private func progress(_ librarian: LibrarianStatus) -> some View {
        // What you organised yourself is done too.
        let done = librarian.total - librarian.remaining
        return Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(librarian.running ? "Organising…" : librarian.remaining > 0 ? "\(librarian.remaining) still to organise" : "Everything is organised").font(.headline)
                ProgressView(value: librarian.total > 0 ? Double(done) / Double(librarian.total) : 1)
                Text("\(done) of \(librarian.total) items").font(.footnote).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
        } footer: {
            if librarian.syncHours > 0 {
                Text(librarian.syncHours == 1 ? "Syncs by itself every hour." : "Syncs by itself every \(librarian.syncHours) hours.")
            }
        }
    }

    @ViewBuilder private func actions(_ librarian: LibrarianStatus) -> some View {
        Button("Sync everything now", systemImage: "arrow.triangle.2.circlepath") { act("sync_all") }
        if librarian.running {
            Button("Stop organising", systemImage: "stop.circle") { act("stop") }
        } else if librarian.remaining > 0 {
            Button("Organise what’s left", systemImage: "wand.and.stars") { act("start") }
        }
        if librarian.unsyncedBookmarks > 0 {
            Button("Add \(librarian.unsyncedBookmarks) imported bookmarks", systemImage: "square.and.arrow.down") { act("sync_bookmarks") }
        }
    }

    private func act(_ action: String, _ instructions: String? = nil) {
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await state.organise(action, instructions: instructions, keep: keep && instructions != nil, edited: edited && instructions != nil)
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}
