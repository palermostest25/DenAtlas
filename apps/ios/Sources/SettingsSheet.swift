import SwiftUI

struct SettingsSheet: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let config = state.client?.config {
                    Section {
                        LabeledContent("Server", value: hostName(URL(string: config.normalizedAddress)) ?? config.address)
                        LabeledContent("Signed in", value: config.authMode == .password ? config.email : "With an API key")
                        if let setup = URL(string: config.normalizedAddress + "/admin/setup") {
                            Link("Set up your server", destination: setup)
                        }
                    }
                }
                Section {
                    Button("Sign out", role: .destructive) {
                        dismiss()
                        state.signOut()
                    }
                } footer: {
                    Text("DenAtlas \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
