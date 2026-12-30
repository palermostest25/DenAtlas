import Foundation

/// Something to save that the server hasn't confirmed yet.
struct Waiting: Codable, Identifiable, Equatable, Sendable {
    /// The server ignores repeats of it.
    let id: String
    let text: String
    let why: String?
    let server: String
    var refused: String?
    var at = Date()
}

/// Everything is written to the phone first, so nothing is lost without a connection.
enum Outbox {
    private static var folder: URL { AppGroup.folder.appending(path: "Waiting", directoryHint: .isDirectory) }
    private static func file(_ id: String) -> URL { folder.appending(path: "\(id).json") }

    private static func write(_ item: Waiting) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(item).write(to: file(item.id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func list() -> [Waiting] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }
            .compactMap { try? JSONDecoder().decode(Waiting.self, from: Data(contentsOf: $0)) }
            .sorted { $0.at < $1.at }
    }

    static func discard(_ id: String) { try? FileManager.default.removeItem(at: file(id)) }

    /// Nil when it couldn't be sent. It's still on the phone then, and goes out later.
    static func save(_ text: String, why: String?, with client: AtlasClient) async throws -> Receipt? {
        let item = Waiting(id: UUID().uuidString.lowercased(), text: text.trimmed, why: why, server: client.config.normalizedAddress)
        try write(item)
        do {
            let receipt = try await client.capture(id: item.id, text: item.text, why: item.why)
            discard(item.id)
            return receipt
        } catch let error as ServerError where error.refusal {
            // Trying again can't help, and it's still on screen to change.
            discard(item.id)
            throw error
        } catch {
            return nil
        }
    }

    /// Sends what's waiting for this server, up to the first that can't be sent.
    static func flush(with client: AtlasClient) async {
        for var item in list() where item.server == client.config.normalizedAddress && item.refused == nil {
            do {
                _ = try await client.capture(id: item.id, text: item.text, why: item.why)
                discard(item.id)
            } catch let error as ServerError where error.refusal {
                item.refused = error.message
                try? write(item)
            } catch {
                return
            }
        }
    }
}
