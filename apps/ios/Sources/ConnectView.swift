import SwiftUI

struct ConnectView: View {
    @Environment(AppState.self) private var state
    @State private var address = ""
    @State private var email = ""
    @State private var secret = ""
    @State private var withKey = false
    @State private var trustHome = true
    @State private var busy = false
    @State private var problem: String?

    private var ready: Bool { !busy && !address.isBlank && !secret.isBlank && (withKey || !email.isBlank) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("atlas.example.com", text: $address)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .accessibilityIdentifier("address")
                } header: {
                    Text("Server address")
                } footer: {
                    Text("Sign in with the same details as on the web.")
                }
                Section(withKey ? "API key" : "Account") {
                    if !withKey {
                        TextField("Email", text: $email)
                            .keyboardType(.emailAddress)
                            .textContentType(.username)
                            .accessibilityIdentifier("email")
                    }
                    SecureField(withKey ? "API key" : "Password", text: $secret)
                        .textContentType(withKey ? nil : .password)
                        .submitLabel(.go)
                        .onSubmit(connect)
                        .accessibilityIdentifier("password")
                    if let problem { Text(problem).foregroundStyle(.red) }
                }
                Section {
                    Button(action: connect) {
                        HStack {
                            Text("Connect").fontWeight(.semibold)
                            if busy { ProgressView() }
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .disabled(!ready)
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                    Button(withKey ? "Use your email and password" : "Use an API key instead") {
                        withKey.toggle()
                        secret = ""
                    }
                    .frame(maxWidth: .infinity)
                }
                Section {
                    Toggle("Trust my home network", isOn: $trustHome)
                } footer: {
                    Text("Accepts a self-made certificate at 192.168…, 10… and 172.16… addresses only.")
                }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle("Connect to DenAtlas")
        }
    }

    private func connect() {
        guard ready else { return }
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await state.connect(
                    ServerConfig(address: address, authMode: withKey ? .apiKey : .password, email: email, secret: secret, allowSelfSignedLan: trustHome)
                )
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}
