import SwiftUI

struct ConnectView: View {
    @EnvironmentObject private var state: AppState
    @State private var address = "https://192.168.1.10:8443"
    @State private var authMode: AuthMode = .password
    @State private var email = ""
    @State private var secret = ""
    @State private var allowSelfSignedLan = true
    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 10) {
                            Image(systemName: "compass.drawing")
                                .font(.title2)
                                .foregroundStyle(.tint)
                            Text("DenAtlas")
                                .font(.title2.bold())
                        }
                        Text("Connect to your self-hosted DenAtlas server to search, ask AI, and open homelab services.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }

                Section("Server") {
                    TextField("https://192.168.1.10:8443", text: $address)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Toggle("Allow self-signed LAN HTTPS", isOn: $allowSelfSignedLan)
                }

                Section("Account") {
                    Picker("Sign in with", selection: $authMode) {
                        ForEach(AuthMode.allCases) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)

                    if authMode == .password {
                        TextField("Email", text: $email)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("Password", text: $secret)
                    } else {
                        SecureField("API Key", text: $secret)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(.red)
                            .font(.footnote)
                    }
                }

                Section {
                    Button {
                        Task { await submit() }
                    } label: {
                        HStack {
                            Spacer()
                            if busy {
                                ProgressView()
                            } else {
                                Text("Connect to DenAtlas")
                                    .fontWeight(.semibold)
                            }
                            Spacer()
                        }
                    }
                    .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty || secret.isEmpty || (authMode == .password && email.trimmingCharacters(in: .whitespaces).isEmpty))
                }
            }
            .navigationTitle("Sign In")
        }
    }

    private func submit() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        let cfg = ServerConfig(
            address: address,
            authMode: authMode,
            email: email,
            secret: secret,
            allowSelfSignedLan: allowSelfSignedLan
        )
        do {
            try await state.connect(with: cfg)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
