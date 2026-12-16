import SwiftUI
import UIKit
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let rootView = ShareExtensionRootView(
            extensionContext: extensionContext,
            onDismiss: { [weak self] in
                self?.extensionContext?.completeRequest(returningItems: nil)
            },
            onCancel: { [weak self] in
                self?.extensionContext?.cancelRequest(
                    withError: NSError(domain: "dev.denatlas.ios.share", code: 0)
                )
            }
        )
        let host = UIHostingController(rootView: rootView)
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
    }
}

private struct ShareExtensionRootView: View {
    let extensionContext: NSExtensionContext?
    let onDismiss: () -> Void
    let onCancel: () -> Void

    @State private var sharedText = ""
    @State private var why = ""
    @State private var loadingAttachment = true
    @State private var saving = false
    @State private var saved = false
    @State private var errorMessage: String?
    @State private var hasConfig = false

    var body: some View {
        NavigationStack {
            Form {
                if saved {
                    Section {
                        HStack(spacing: 12) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.title2)
                                .foregroundStyle(.green)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Saved to DenAtlas")
                                    .font(.headline)
                                Text("AI is indexing and tagging this item.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(.vertical, 6)
                    }
                } else {
                    Section("Shared Item") {
                        if loadingAttachment {
                            HStack(spacing: 10) {
                                ProgressView()
                                Text("Reading page from Safari…")
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            TextField("URL or note", text: $sharedText, axis: .vertical)
                                .lineLimit(3...6)
                        }
                    }

                    Section("Context (Optional)") {
                        TextField("Why are you saving this?", text: $why)
                    }

                    if !hasConfig && !loadingAttachment {
                        Section {
                            Text("Open DenAtlas once to sign in, or hand this link off to the app.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Button {
                                openInMainApp()
                            } label: {
                                Label("Open in DenAtlas App", systemImage: "arrow.up.forward.app")
                            }
                        }
                    }

                    if let errorMessage {
                        Section {
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundStyle(.red)
                        }
                    }
                }
            }
            .navigationTitle("Save to DenAtlas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { onCancel() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saved {
                        Button("Done") { onDismiss() }
                    } else {
                        Button {
                            Task { await saveItem() }
                        } label: {
                            if saving {
                                ProgressView()
                            } else {
                                Text("Save")
                                    .fontWeight(.semibold)
                            }
                        }
                        .disabled(
                            loadingAttachment ||
                            saving ||
                            !hasConfig ||
                            sharedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        )
                    }
                }
            }
        }
        .task {
            hasConfig = KeychainStore.load() != nil
            await extractSharedContent()
        }
    }

    private func extractSharedContent() async {
        defer { loadingAttachment = false }
        guard let items = extensionContext?.inputItems as? [NSExtensionItem] else { return }

        var pageTitle = ""
        var foundURL: URL?
        var foundText = ""

        for item in items {
            if pageTitle.isEmpty, let title = item.attributedTitle?.string.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
                pageTitle = title
            }
            if pageTitle.isEmpty, let content = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines),
               !content.isEmpty, !content.lowercased().hasPrefix("http") {
                pageTitle = content
            }
            for provider in item.attachments ?? [] {
                if foundURL == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let url = await loadURL(from: provider) {
                        foundURL = url
                    }
                }
                if foundText.isEmpty, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let text = await loadText(from: provider) {
                        foundText = text
                    }
                }
            }
        }

        if let url = foundURL {
            if !pageTitle.isEmpty && !pageTitle.contains(url.absoluteString) {
                sharedText = "\(pageTitle)\n\(url.absoluteString)"
            } else {
                sharedText = url.absoluteString
            }
        } else if !foundText.isEmpty {
            sharedText = foundText
        } else if !pageTitle.isEmpty {
            sharedText = pageTitle
        }
    }

    private func loadURL(from provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                if let url = item as? URL {
                    continuation.resume(returning: url)
                } else if let data = item as? Data, let str = String(data: data, encoding: .utf8), let url = URL(string: str) {
                    continuation.resume(returning: url)
                } else if let str = item as? String, let url = URL(string: str) {
                    continuation.resume(returning: url)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private func loadText(from provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                if let str = item as? String {
                    continuation.resume(returning: str.trimmingCharacters(in: .whitespacesAndNewlines))
                } else if let data = item as? Data, let str = String(data: data, encoding: .utf8) {
                    continuation.resume(returning: str.trimmingCharacters(in: .whitespacesAndNewlines))
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private func saveItem() async {
        guard let cfg = KeychainStore.load() else {
            hasConfig = false
            return
        }
        saving = true
        errorMessage = nil
        defer { saving = false }
        let client = AtlasClient(config: cfg)
        do {
            if cfg.authMode == .password {
                try await client.signIn()
            }
            _ = try await client.capture(text: sharedText, why: why)
            saved = true
            try? await Task.sleep(nanoseconds: 700_000_000)
            onDismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func openInMainApp() {
        var comps = URLComponents()
        comps.scheme = "denatlas"
        comps.host = "capture"
        comps.queryItems = [
            URLQueryItem(name: "text", value: sharedText),
            URLQueryItem(name: "why", value: why),
        ]
        guard let url = comps.url else { return }
        extensionContext?.open(url) { _ in
            onDismiss()
        }
    }
}
