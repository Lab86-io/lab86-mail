import Foundation

// The Inbox widget (docs/inbox-widget.md). These files are compiled into the
// app and the widget extension both, so they depend on system frameworks only.
// The widget answers one question: "what in my inbox needs me?"

/// What one widget shows. The person picks it in the widget settings.
enum WidgetInboxScope: Hashable, Sendable {
    case needsReply
    case main
    case account(String)
    case area(String)

    /// The `scope` value of `GET /api/mobile/widget/inbox`, and the id of the choice.
    var key: String {
        switch self {
        case .needsReply: "needs_reply"
        case .main: "main"
        case .account(let id): "account:\(id)"
        case .area(let id): "area:\(id)"
        }
    }

    init?(key: String) {
        if key == "needs_reply" { self = .needsReply; return }
        if key == "main" { self = .main; return }
        guard let colon = key.firstIndex(of: ":") else { return nil }
        let id = String(key[key.index(after: colon)...])
        guard !id.isEmpty else { return nil }
        switch key[..<colon] {
        case "account": self = .account(id)
        case "area": self = .area(id)
        default: return nil
        }
    }

    /// The part of the app behind the heading of the widget.
    var link: URL? {
        switch self {
        case .area(let id):
            var components = URLComponents()
            components.scheme = "lab86"
            components.host = "area"
            components.queryItems = [URLQueryItem(name: "area", value: id)]
            return components.url
        default:
            return InboxWidgetSnapshot.mailLink
        }
    }
}

struct WidgetInboxRow: Codable, Equatable, Identifiable, Sendable {
    enum Group: String, Codable, Sendable { case reply, new }
    enum Due: String, Codable, Sendable { case today, soon, later }
    enum Action: String, Codable, Sendable { case done, archive }

    let id: String
    let accountId: String
    let threadId: String
    var messageId: String?
    let group: Group
    let sender: String
    let title: String
    var detail: String?
    /// Milliseconds since 1970, as the server sends it.
    let date: Double
    var unread: Bool = false
    var due: Due?
    var dueAt: Double?
    /// Nil when the row came from the app and not from the server: it has no button.
    var action: Action?
    var obligationId: String?

    var sentAt: Date { Date(timeIntervalSince1970: date / 1000) }
    var dueDate: Date? { dueAt.map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// Opens the conversation. With `reply`, the app also opens the reply.
    func link(reply: Bool = false) -> URL? {
        var components = URLComponents()
        components.scheme = "lab86"
        components.host = "thread"
        components.queryItems = [
            URLQueryItem(name: "account", value: accountId),
            URLQueryItem(name: "thread", value: threadId),
        ]
        if let messageId { components.queryItems?.append(URLQueryItem(name: "message", value: messageId)) }
        if reply { components.queryItems?.append(URLQueryItem(name: "reply", value: "1")) }
        return components.url
    }
}

/// One answer of `GET /api/mobile/widget/inbox`, and the file that keeps it.
struct WidgetInboxPage: Codable, Equatable, Sendable {
    struct Choice: Codable, Equatable, Sendable {
        let id: String
        let name: String
    }

    static let version = 1

    let version: Int
    let scope: String
    /// False when the chosen account or Area is gone.
    let available: Bool
    let generatedAt: Double
    let count: Int
    let more: Bool
    var rows: [WidgetInboxRow]
    let accounts: [Choice]
    let areas: [Choice]

    var readAt: Date { Date(timeIntervalSince1970: generatedAt / 1000) }
}

/// The last guard against a sign-in code on a Home Screen. The server applies
/// the same rule first (lib/mobile/widget/inbox.ts); the rows that the app
/// writes by itself pass only through this one. It is wide on purpose: a wrong
/// yes hides one row, and a wrong no shows a code.
enum OneTimeCodeText {
    static func hasCode(_ parts: String?...) -> Bool {
        let text = parts.compactMap(\.self).joined(separator: "\n")
            .replacingOccurrences(of: year, with: " ", options: [.regularExpression, .caseInsensitive])
        let hasWords = text.range(of: words, options: [.regularExpression, .caseInsensitive]) != nil
        if hasWords, text.range(of: digits, options: .regularExpression) != nil { return true }
        if text.range(of: typed, options: [.regularExpression, .caseInsensitive]) != nil { return true }
        if parts.contains(where: { $0?.range(of: onlyDigits, options: .regularExpression) != nil }) { return true }
        return isNear(text, noun, digits) || isNear(text, ask, digits) || isNear(text, noun, letters) || isNear(text, words, letters)
    }

    /// True when `shape` is within some words of a match of `word`.
    private static func isNear(_ text: String, _ word: String, _ shape: String) -> Bool {
        var rest = text.startIndex..<text.endIndex
        while let match = text.range(of: word, options: [.regularExpression, .caseInsensitive], range: rest) {
            let from = text.index(match.lowerBound, offsetBy: -40, limitedBy: text.startIndex) ?? text.startIndex
            let to = text.index(match.upperBound, offsetBy: 40, limitedBy: text.endIndex) ?? text.endIndex
            if String(text[from..<to]).range(of: shape, options: .regularExpression) != nil { return true }
            rest = match.upperBound..<text.endIndex
        }
        return false
    }

    private static let words =
        #"\b(?:one[-\s]?time|verification|security|confirmation|authentication|access|log[-\s]?in|sign[-\s]?in|2fa|mfa|two[-\s]?factor|otp|pass\s?code|pin)\b"#
    private static let noun = #"\bcodes?\b"#
    private static let digits = #"(?<![\d$€£#.,/-])(?:\d{4,8}|\d{3}[-\s]\d{3})(?![\d/]|[.,]\d)"#
    /// "Enter 482910 to confirm your identity" has no word for a code.
    private static let ask =
        #"\b(?:confirm|verify|validate)\s+(?:that\s+)?(?:your\s+(?:identity|account|e-?mail|address|device|phone|number)|you\b|it['’]?s\s+you|this\s+is\s+you)"#
    private static let typed = #"\b(?:enter|type|use)\s+(?:\d{4,8}|\d{3}[-\s]\d{3})\b"#
    private static let onlyDigits = #"^\W*(?:\d{4,8}|\d{3}[-\s]\d{3})\W*$"#
    /// "Booking confirmation for 14 March 2026" has a year, and not a code.
    private static let year =
        #"\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?|(?:in|for|since|of|by|the)\s+)(?:19|20)\d{2}\b"#
    /// "G7K2Q9", "KTX-RWM", or "G-482913". Capitals only, so ordinary words do not match.
    private static let letters =
        #"\b(?:[A-Z]{1,3}-\d{4,8}|(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,8}|(?=[A-Z0-9-]{7,9}\b)[A-Z0-9]{3,4}-[A-Z0-9]{3,4})\b"#
}

/// A button press on the widget. The row leaves at once; this keeps what to
/// send, what Undo needs, and when the change is settled.
struct WidgetInboxClose: Codable, Equatable, Sendable {
    enum State: String, Codable, Sendable {
        /// Pressed, and not confirmed by the server yet.
        case sending
        case sent
        /// The server refused it, so the row is back with a note.
        case refused
    }

    static let undoWindow: TimeInterval = 10
    /// The next reads can still have the row: the mail index follows the change.
    static let settleTime: TimeInterval = 10 * 60
    /// A change that never reached the server is dropped after this, and the row comes back.
    static let retryTime: TimeInterval = 24 * 60 * 60

    let row: WidgetInboxRow
    let startedAt: Date
    /// The widget that has the button. Only a widget with this content shows the Undo.
    let scope: String
    var state: State = .sending
    var undoUntil: Date
    /// When the server answered. A press can wait hours for a connection.
    var answeredAt: Date?
    var undoOperationID: String?
    var wantsUndo = false

    init(row: WidgetInboxRow, scope: WidgetInboxScope, startedAt: Date) {
        self.row = row
        self.scope = scope.key
        self.startedAt = startedAt
        undoUntil = startedAt.addingTimeInterval(Self.undoWindow)
    }

    func isLive(at now: Date) -> Bool {
        state == .sending
            ? now.timeIntervalSince(startedAt) < Self.retryTime
            : now.timeIntervalSince(answeredAt ?? startedAt) < Self.settleTime
    }

    /// A new message in the same conversation is a new reason to show it.
    func covers(_ other: WidgetInboxRow) -> Bool {
        other.id == row.id && other.sentAt <= max(startedAt, row.sentAt)
    }
}

/// The numbers of the person's palette (ThemeStore), so the widget has the same
/// paper and the same accent as the app.
struct WidgetPalette: Codable, Equatable, Sendable {
    var accentHue = 156.0
    var accentChroma = 0.09
    var billHue = 45.0
    var billChroma = 0.11
    var paperHue = 95.0
    var tint = 0.22
    var depth = 1.0
    /// `serif`, `sans`, or `rounded`.
    var display = "serif"
}
