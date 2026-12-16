import SwiftUI

struct SettingsSheet: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            List {
                if let cfg = state.config {
                    Section("Connection") {
                        LabeledContent("Server", value: cfg.normalizedAddress)
                        LabeledContent("Auth", value: cfg.authMode.label)
                        if cfg.authMode == .password {
                            LabeledContent("Account", value: cfg.email)
                        }
                        LabeledContent("LAN Self-Signed TLS", value: cfg.allowSelfSignedLan ? "Allowed" : "Strict")
                    }

                    if let setupUrl = URL(string: cfg.normalizedAddress + "/admin/setup") {
                        Section("Web Administration") {
                            Button {
                                openURL(setupUrl)
                            } label: {
                                Label("Open DenAtlas Web Setup", systemImage: "safari")
                            }
                        }
                    }
                }

                Section {
                    Button("Sign Out", role: .destructive) {
                        state.signOut()
                        dismiss()
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
