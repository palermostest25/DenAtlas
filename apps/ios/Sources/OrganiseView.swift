import SwiftUI

struct OrganiseView: View {
    @EnvironmentObject private var state: AppState
    @Binding var showSettings: Bool
    @State private var instructions = ""
    @State private var saveAsDefault = true
    @State private var includeEdited = false

    var body: some View {
        NavigationStack {
            List {
                if let lib = state.librarian {
                    Section("AI Librarian Status") {
                        let total = max(1, lib.total ?? 0)
                        let done = lib.organised ?? 0
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text(lib.running == true ? "Organising (\(lib.phase ?? "active"))…" : "Idle")
                                    .font(.headline)
                                Spacer()
                                Text("\(done) / \(lib.total ?? 0)")
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                            ProgressView(value: Double(done), total: Double(total))
                            if let model = lib.model {
                                Text("Model: \(model)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            if let sync = lib.sync, let hours = sync.intervalHours, hours > 0 {
                                Text("Auto-sync enabled every \(hours)h")
                                    .font(.caption)
                                    .foregroundStyle(.tint)
                            }
                        }
                        .padding(.vertical, 4)
                    }

                    Section("Actions") {
                        Button {
                            Task { await state.triggerLibrarian(action: "sync_all") }
                        } label: {
                            Label("Sync all sources now (Arcane, Proxmox, TrueNAS, LAN, GitHub)", systemImage: "arrow.triangle.2.circlepath")
                        }
                        .disabled(state.isSyncing)

                        if let unsynced = lib.unsyncedBookmarks, unsynced > 0 {
                            Button {
                                Task { await state.triggerLibrarian(action: "sync_bookmarks") }
                            } label: {
                                Label("Unify \(unsynced) imported bookmarks", systemImage: "tray.and.arrow.down")
                            }
                            .disabled(state.isSyncing)
                        }

                        if lib.running == true {
                            Button(role: .destructive) {
                                Task { await state.triggerLibrarian(action: "stop") }
                            } label: {
                                Label("Stop AI Librarian", systemImage: "stop.circle")
                            }
                        } else {
                            Button {
                                Task { await state.triggerLibrarian(action: "start") }
                            } label: {
                                Label("Organise unindexed items", systemImage: "sparkles")
                            }
                            .disabled(state.isSyncing)
                        }
                    }
                } else {
                    Section {
                        HStack {
                            Spacer()
                            ProgressView()
                            Spacer()
                        }
                    }
                }

                Section("Ask AI to Organise") {
                    TextField(
                        "e.g. Group homelab apps by role, tag GitHub stars by language…",
                        text: $instructions,
                        axis: .vertical
                    )
                    .lineLimit(3...6)
                    Toggle("Save as default AI rules", isOn: $saveAsDefault)
                    Toggle("Reorganise edited items too", isOn: $includeEdited)

                    Button {
                        Task {
                            await state.triggerLibrarian(
                                action: "reorganize",
                                instructions: instructions,
                                saveInstructions: saveAsDefault,
                                includeEdited: includeEdited
                            )
                        }
                    } label: {
                        HStack {
                            Spacer()
                            Label("Reorganise Library with AI", systemImage: "wand.and.stars")
                                .fontWeight(.semibold)
                            Spacer()
                        }
                    }
                    .disabled(state.isSyncing)
                }

                if let err = state.librarianError {
                    Section {
                        Text(err).foregroundStyle(.red).font(.footnote)
                    }
                }
            }
            .navigationTitle("Organise & Sync")
            .refreshable {
                await state.loadLibrarian()
            }
            .task {
                await state.loadLibrarian()
                if instructions.isEmpty, let saved = state.librarian?.organizeInstructions {
                    instructions = saved
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                }
            }
        }
    }
}
