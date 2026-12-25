import Foundation

/// A small, expiring projection of the signed-in app's unified inbox. The
/// widget reads its rows from the server (Inbox/WidgetInboxService.swift) and
/// uses these when it has no token yet. They never have a message body.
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
    /// Conversations that the app archived or deleted a moment ago
    /// (`<account>:<thread>`). The server can still list them.
    var hidden: [String]?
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


#if os(iOS)
import ActivityKit

// The Lock Screen and widget only receive aggregate state, never names, ids,
// recipients, instructions, mail subjects, or the text of a recommendation.
struct WorkPulse: Codable, Hashable, Sendable {
    let needsReview: Bool
    let isWorking: Bool
    let hasResult: Bool
    var label: String {
        if needsReview { return "Review a decision" }
        if hasResult { return "Result ready" }
        if isWorking { return "Working" }
        return "Open Work"
    }
    static let agents = URL(string: "lab86://mail?view=agents")
    static let kind = "AlbatrossDecisions"
    static var file: URL? { InboxWidgetSnapshot.containerURL()?.deletingLastPathComponent().appending(path: "work-pulse.json") }
}

struct WorkActivity: ActivityAttributes {
    typealias ContentState = WorkPulse
}

struct TimedWorkPulse: Codable, Sendable {
    let state: WorkPulse
    let date: Date
    var expires: Date { date.addingTimeInterval(1800) }

    static func read() -> Self? {
        guard let url = WorkPulse.file, let data = try? Data(contentsOf: url),
              let entry = try? JSONDecoder().decode(Self.self, from: data), entry.expires > .now else { return nil }
        return entry
    }
}
#endif
