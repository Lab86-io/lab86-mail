import Foundation

/// The last Needs you list of each owner, on this device. The page opens from
/// it before the network answers. The files sit beside `ProductCache` with the
/// same protection, and sign-out removes both.
///
/// A one-time code never goes to the disk. A row that can hold a code or a
/// password stays out as well, with the same words as the web
/// (`lib/shell/last-seen-rules.ts`). Excerpts of the source messages stay out.
struct NeedsYouCache: Sendable {
    static let standard = NeedsYouCache(directory: ProductCache.defaultDirectory)
    /// An older list says more about last week than about now.
    static let maxAge: TimeInterval = 7 * 24 * 60 * 60
    static let maxRows = 60

    let directory: URL

    /// Reads the list on the caller's thread: the file is small, and the first
    /// frame needs it.
    func load(owner: String, now: Date = .now) -> NeedsYouSnapshot? {
        guard let data = try? Data(contentsOf: fileURL(owner: owner)),
              let json = try? JSONDecoder().decode(JSONValue.self, from: data),
              let savedAt = json["savedAt"]?.doubleValue else { return nil }
        let age = NeedsYouClock.millis(now) - savedAt
        guard age >= 0, age <= Self.maxAge * 1_000 else { return nil }
        return NeedsYouSnapshot(json: json)
    }

    /// Saves the list. An empty list removes the file: a day later it would
    /// say that nothing waits, and that can be false.
    func save(_ snapshot: NeedsYouSnapshot, owner: String, now: Date = .now) {
        let rows = snapshot.items.filter(Self.mayStore).prefix(Self.maxRows).map(Self.json)
        guard snapshot.enabled, !rows.isEmpty else {
            remove(owner: owner)
            return
        }
        let json: JSONValue = .object([
            "savedAt": .number(NeedsYouClock.millis(now)),
            "enabled": .bool(true),
            "timezone": .string(snapshot.timezone),
            "items": .array(Array(rows)),
        ])
        guard let data = try? JSONEncoder().encode(json) else { return }
        try? ProductCache.write(data, to: fileURL(owner: owner), in: directory)
    }

    func remove(owner: String) {
        try? FileManager.default.removeItem(at: fileURL(owner: owner))
    }

    private func fileURL(owner: String) -> URL {
        directory.appending(path: "needs-you-\(ProductCache.fileOwner(owner)).json")
    }

    // MARK: - What the disk may hold

    private static let secretPatterns: [(pattern: String, options: NSRegularExpression.Options)] = [
        (#"\b(codes?|otp|one[-\s]?time|passcodes?|passwords?|pass\s?phrase|pin|verif(?:y|ication)|2fa|mfa|two[-\s]?factor|magic link|sign[-\s]?in|log[-\s]?in|recovery|reset)\b"#, .caseInsensitive),
        // "Enter 482910 to confirm": four to eight digits, "482 910", or
        // "G-482910", but no year, price, or issue number.
        (#"(?<![\w.,#$€£/-])(?!(?:19|20)\d\d(?!\d))(?:\d{4,8}|\d{3}[ -]\d{3})(?![\w/-]|[.,]\d)|\b[A-Z]{1,2}-\d{4,8}\b"#, []),
        // "X7K9QP" and "x7k9qp": letters and digits in one word. "10am" is too
        // short for the second one.
        (#"\b(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z\d]{4,12}\b|\b(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{5,}\b"#, []),
        // "WDJB-MJHT" and "x7k9-qp3d": the groups of a device code.
        (#"\b[A-Z\d]{4}(?:-[A-Z\d]{4})+\b|\b(?=[a-z-]*\d)[a-z\d]{4}(?:-[a-z\d]{4})+\b"#, .caseInsensitive),
        // "Enter WXKQPL to confirm": the sentence names the code, not its form.
        (#"\b(?:enter|type|use|paste)\b.{1,60}\bto\b.{0,24}\b(?:confirm|continue|finish|complete|activate|unlock|access|approve|link|prove)\b|\b(?:confirm|prove)\b.{0,24}\b(?:identity|it['\u2019]?s you|email|account|device)\b"#, .caseInsensitive),
        // A link with a query or a fragment can carry a meeting password or a
        // sign-in token.
        (#"\bhttps?://\S*[?#]\S|[?&](?:pwd|pass\w*|token|key|secret|sig\w*|auth\w*)="#, .caseInsensitive),
    ]
    private static let secrets: [NSRegularExpression] = secretPatterns.compactMap {
        try? NSRegularExpression(pattern: $0.pattern, options: $0.options)
    }

    /// True when the text can carry a secret. It is wide on purpose: a false
    /// hit costs one late row.
    static func mayHoldSecret(_ texts: String?...) -> Bool {
        guard secrets.count == secretPatterns.count else { return true }
        return texts.compactMap { $0 }.flatMap { [$0, shown($0)] }.contains { text in
            secrets.contains { $0.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }
        }
    }

    /// The words as the screen shows them: "482&nbsp;910" reads "482 910"
    /// there. A character that takes no room is left out.
    private static func shown(_ text: String) -> String {
        EmailTextNormalizer.decodeHTMLEntities(text)
            .replacingOccurrences(of: #"[\u00ad\u200b-\u200f\u2060\ufeff]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"[\s\u00a0\u2007\u202f]+"#, with: " ", options: .regularExpression)
    }

    static func mayStore(_ row: ObligationView) -> Bool {
        row.kind != .code && row.code == nil
            && !mayHoldSecret(
                row.title, row.asker, row.askerAddress, row.why, row.excerpt, row.sourceLabel, row.workTitle
            )
    }

    /// The row in the server's own shape, so one reader serves both.
    private static func json(_ row: ObligationView) -> JSONValue {
        var fields: [String: JSONValue] = [
            "id": .string(row.id),
            "kind": .string(row.kind.rawValue),
            "state": .string(row.state.rawValue),
            "source": .string(row.source.rawValue),
            "sourceKey": .string(row.sourceKey),
            "title": .string(row.title),
            "asker": .string(row.asker),
            "due": .string(row.due.rawValue),
            "pushLevel": .string(row.pushLevel.rawValue),
            "probability": .number(row.probability),
            "draftReady": .bool(row.draftReady),
            "createdAt": .number(row.createdAt),
            "updatedAt": .number(row.updatedAt),
            // The link itself stays out: it can hold a meeting password or a
            // sign-in token. With the mark, the row keeps its first button.
            ObligationView.linkFlag: .bool(row.hasLink),
        ]
        let texts: [(String, String?)] = [
            ("sourceLabel", row.sourceLabel), ("accountId", row.accountID), ("threadId", row.threadID), ("messageId", row.messageID),
            ("askerAddress", row.askerAddress), ("why", row.why),
            ("workId", row.workID), ("workTitle", row.workTitle), ("eventId", row.eventID),
            ("closeReason", row.closeReason?.rawValue),
        ]
        for (key, value) in texts { if let value { fields[key] = .string(value) } }
        let moments: [(String, ObligationMillis?)] = [
            ("dueAt", row.dueAt), ("eventStart", row.eventStart),
            ("snoozedUntil", row.snoozedUntil), ("closedAt", row.closedAt),
        ]
        for (key, value) in moments { if let value { fields[key] = .number(value) } }
        return .object(fields)
    }
}
