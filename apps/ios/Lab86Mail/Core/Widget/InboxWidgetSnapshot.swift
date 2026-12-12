import Foundation

/// A small, expiring projection of the signed-in app's unified inbox. The
/// extension has no mail credentials and never receives message bodies.
struct InboxWidgetSnapshot: Codable, Equatable, Sendable {
    struct Row: Codable, Equatable, Sendable {
        let accountID: String
        let threadID: String
        let sender: String
        let subject: String
        let date: Date

        var link: URL? {
            var components = URLComponents()
            components.scheme = "lab86"
            components.host = "thread"
            components.queryItems = [
                URLQueryItem(name: "account", value: accountID),
                URLQueryItem(name: "thread", value: threadID)
            ]
            return components.url
        }
    }

    static let kind = "AlbatrossInbox"
    static let mailLink = URL(string: "lab86://mail?view=mail")
    static let askLink = URL(string: "lab86://ask")
    let rows: [Row]
    let fetchedAt: Date
    var expiresAt: Date { fetchedAt.addingTimeInterval(24 * 60 * 60) }

    static func containerURL() -> URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: TodayWidgetSnapshot.appGroup)?
            .appending(path: "inbox-widget.json")
    }

    static func read(from url: URL?, at now: Date) -> Self? {
        guard let url, let data = try? Data(contentsOf: url),
              let snapshot = try? JSONDecoder().decode(Self.self, from: data),
              snapshot.expiresAt > now else { return nil }
        return snapshot
    }

    func write(to url: URL) throws {
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
        let options: Data.WritingOptions = .atomic
        #endif
        try JSONEncoder().encode(self).write(to: url, options: options)
    }

    static func remove(at url: URL?) {
        if let url { try? FileManager.default.removeItem(at: url) }
    }
}
