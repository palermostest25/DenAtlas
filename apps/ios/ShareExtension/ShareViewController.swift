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

    @State private var draft = CaptureDraft()
    @State private var client = KeychainStore.load().map(AtlasClient.init)
    @State private var loading = true
    @State private var busy = false
    @State private var todos = false
    @State private var saved: String?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                if let saved {
                    Label(saved, systemImage: "checkmark.circle.fill").font(.headline)
                } else if loading {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    if client == nil {
                        Section {
                            Button("Sign in to DenAtlas first", systemImage: "arrow.up.forward.app", action: openInMainApp)
                        }
                    }
                    CaptureForm(draft: $draft, todos: todos, problem: problem)
                }
            }
            .navigationTitle(draft.todo ? "Add to-do" : "Save to DenAtlas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if saved == nil {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel).disabled(busy) }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(draft.todo ? "Add" : "Save") { Task { await save() } }
                            .disabled(loading || busy || client == nil || draft.text.isBlank)
                    }
                }
            }
        }
        .task {
            await extractSharedContent()
            todos = (try? await client?.hasTodos()) ?? false
        }
    }

    private func extractSharedContent() async {
        defer { loading = false }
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
                draft.text = "\(pageTitle)\n\(url.absoluteString)"
            } else {
                draft.text = url.absoluteString
            }
        } else if !foundText.isEmpty {
            draft.text = foundText
        } else if !pageTitle.isEmpty {
            draft.text = pageTitle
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

    private func save() async {
        guard let client else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let result = try await draft.save(with: client)
            saved = result.text
            // Long enough to read that it's only on the phone so far.
            try? await Task.sleep(for: .seconds(result.receipt == nil && !draft.todo ? 2.5 : 0.8))
            onDismiss()
        } catch {
            problem = error.localizedDescription
        }
    }

    private func openInMainApp() {
        var comps = URLComponents()
        comps.scheme = "denatlas"
        comps.host = "capture"
        comps.queryItems = [
            URLQueryItem(name: "text", value: draft.text),
            URLQueryItem(name: "why", value: draft.why),
        ]
        guard let url = comps.url else { return }
        extensionContext?.open(url) { _ in
            onDismiss()
        }
    }
}
