import Foundation
import MobileAPI

struct AccountSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let email: String
    let provider: String
    let displayName: String?
    let isPrimary: Bool
    // Set when the mailbox's sign-in ended (`list_accounts` returns it with
    // authed:false). Optional so cached snapshots still decode.
    let reconnectReason: String?

    var needsReconnect: Bool { reconnectReason != nil }

    init?(json: JSONValue) {
        guard let id = json["accountId"]?.stringValue,
              let email = json["email"]?.stringValue else { return nil }
        self.id = id
        self.email = email
        provider = json["provider"]?.stringValue ?? "mail"
        displayName = json["displayName"]?.stringValue
        isPrimary = json["primary"]?.boolValue ?? false
        reconnectReason = json["reconnectReason"]?.stringValue?.nilIfBlank
            ?? (json["authed"]?.boolValue == false ? "Reconnect needed" : nil)
    }
}

struct MailThreadSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let accountID: String
    let subject: String
    let sender: String
    let snippet: String
    let date: Date
    var unread: Bool
    var starred: Bool
    let category: String?
    let categoryReason: String?
    let categoryConfidence: Double?
    // Lowercased sender email, used to look up cached provider photos
    // (MailIdentityStore). New field on an already-Codable struct — synthesized
    // Codable decodes Optionals via decodeIfPresent, so old cached snapshots
    // written before this field existed still decode.
    let senderEmail: String?
    // Secondary built-in categories and custom label ids (audit NAT-3/NAT-4,
    // 2026-09-26). Optional so cached snapshots written before them decode.
    let secondaryCategories: [String]?
    let labelIDs: [String]?

    // What a list row prints: the display name from a `Name <addr>` header.
    // Desktop widths expose the full header's address noise; the web rows
    // already show the name alone.
    var senderDisplayName: String {
        EmailTextNormalizer.displayName(from: sender) ?? sender
    }

    init(
        id: String,
        accountID: String,
        subject: String,
        sender: String,
        snippet: String,
        date: Date,
        unread: Bool,
        starred: Bool,
        category: String? = nil,
        categoryReason: String? = nil,
        categoryConfidence: Double? = nil,
        senderEmail: String? = nil,
        secondaryCategories: [String]? = nil,
        labelIDs: [String]? = nil
    ) {
        self.id = id
        self.accountID = accountID
        self.subject = EmailTextNormalizer.header(subject).nilIfBlank ?? "(No subject)"
        self.sender = EmailTextNormalizer.header(sender).nilIfBlank ?? "Unknown sender"
        self.snippet = EmailTextNormalizer.preview(snippet)
        self.date = date
        self.unread = unread
        self.starred = starred
        self.category = category
        self.categoryReason = categoryReason
        self.categoryConfidence = categoryConfidence
        self.senderEmail = senderEmail ?? EmailTextNormalizer.email(from: sender)
        self.secondaryCategories = secondaryCategories
        self.labelIDs = labelIDs
    }

    /// The stored placement the category views read. Mail a label-move rule
    /// filed reports `custom:<labelId>`, the same string the v1 read sends.
    static func placement(primary: String?, filedUnder: String?) -> String? {
        if let filedUnder = filedUnder?.nilIfBlank { return "custom:\(filedUnder)" }
        return primary
    }

    init?(json: JSONValue, accountID fallbackAccountID: String? = nil) {
        guard let id = json["providerThreadId"]?.stringValue
            ?? json["threadId"]?.stringValue
            ?? json["_id"]?.stringValue else { return nil }
        self.id = id
        // `list_account_threads` returns `accountId`, while the cross-account
        // `corpus_search` contract intentionally calls this field `account`.
        // Accept both so a search result always retains the mailbox required
        // for opening and mutating its provider thread.
        accountID = json["accountId"]?.stringValue
            ?? json["account"]?.stringValue
            ?? fallbackAccountID
            ?? ""
        subject = EmailTextNormalizer.header(json["subject"]?.stringValue).nilIfBlank ?? "(No subject)"
        sender = Self.addressString(json["fromAddress"] ?? json["from"] ?? json["participants"]) ?? "Unknown sender"
        snippet = EmailTextNormalizer.preview(json["snippet"]?.stringValue ?? "")
        date = Self.date(from: json["lastDate"]?.doubleValue ?? json["date"]?.doubleValue)
        unread = json["unread"]?.boolValue ?? false
        starred = json["starred"]?.boolValue ?? false
        category = Self.placement(
            primary: json["smartCategory"]?["primary"]?.stringValue,
            filedUnder: json["smartCategory"]?["filedUnder"]?.stringValue
        )
        secondaryCategories = json["smartCategory"]?["secondary"]?.arrayValue?.compactMap(\.stringValue)
        labelIDs = json["smartCategory"]?["customLabels"]?.arrayValue?.compactMap(\.stringValue)
        categoryReason = json["smartCategory"]?["reason"]?.stringValue?.nilIfBlank
        categoryConfidence = json["smartCategory"]?["confidence"]?.doubleValue
        // Server-derived when present; otherwise fall back to parsing the same
        // header strings the display `sender` was built from. Each header is
        // parsed independently so an empty/unparseable fromAddress still falls
        // through to `from`.
        senderEmail = json["senderEmail"]?.stringValue?.nilIfBlank?.lowercased()
            ?? EmailTextNormalizer.email(from: json["fromAddress"]?.stringValue)
            ?? EmailTextNormalizer.email(from: json["from"]?.stringValue)
    }

    private static func date(from value: Double?) -> Date {
        guard var value else { return .distantPast }
        if value > 10_000_000_000 { value /= 1_000 }
        return Date(timeIntervalSince1970: value)
    }

    static func addressString(_ value: JSONValue?) -> String? {
        guard let value else { return nil }
        if let string = value.stringValue { return EmailTextNormalizer.header(string).nilIfBlank }
        if let array = value.arrayValue {
            return array.compactMap(addressString).joined(separator: ", ").nilIfBlank
        }
        if let name = value["name"]?.stringValue, !name.isEmpty {
            return EmailTextNormalizer.header(name).nilIfBlank
        }
        return EmailTextNormalizer.header(value["email"]?.stringValue ?? value["address"]?.stringValue).nilIfBlank
    }
}

struct MailMessage: Identifiable, Hashable, Sendable {
    let id: String
    let sender: String
    let recipients: String
    let snippet: String
    let textBody: String
    let htmlBody: String?
    let attachments: [MailAttachment]
    let date: Date
    // Lowercased sender email for photo lookups (MailIdentityStore).
    let fromEmail: String?

    var body: String {
        EmailTextNormalizer.readerText(textBody.nilIfBlank ?? snippet)
    }

    init(json: JSONValue, index: Int) {
        id = json["providerMessageId"]?.stringValue ?? json["id"]?.stringValue ?? json["_id"]?.stringValue ?? "message-\(index)"
        sender = MailThreadSummary.addressString(json["from"] ?? json["fromAddress"]) ?? "Unknown sender"
        recipients = MailThreadSummary.addressString(json["to"]) ?? ""
        snippet = EmailTextNormalizer.preview(json["snippet"]?.stringValue ?? "")
        textBody = json["textBody"]?.stringValue
            ?? json["body"]?.stringValue
            ?? ""
        htmlBody = json["htmlBody"]?.stringValue?.nilIfBlank
        attachments = (json["attachments"]?.arrayValue ?? []).compactMap(MailAttachment.init)
        var timestamp = json["receivedAt"]?.doubleValue ?? json["date"]?.doubleValue ?? 0
        if timestamp > 10_000_000_000 { timestamp /= 1_000 }
        date = Date(timeIntervalSince1970: timestamp)
        fromEmail = json["fromEmail"]?.stringValue?.nilIfBlank?.lowercased()
            ?? EmailTextNormalizer.email(from: json["from"]?.stringValue)
            ?? EmailTextNormalizer.email(from: json["fromAddress"]?.stringValue)
    }

    init(payload: LiveMailMessagePayload, index: Int) {
        id = payload.id.nilIfBlank ?? "message-\(index)"
        sender = EmailTextNormalizer.header(payload.from).nilIfBlank ?? "Unknown sender"
        recipients = EmailTextNormalizer.header(payload.to)
        snippet = EmailTextNormalizer.preview(payload.snippet)
        textBody = payload.textBody ?? ""
        htmlBody = payload.htmlBody?.nilIfBlank
        attachments = payload.attachments.map(\.attachment)
        date = Self.date(from: payload.date)
        fromEmail = payload.fromEmail?.nilIfBlank?.lowercased() ?? EmailTextNormalizer.email(from: payload.from)
    }

    private static func date(from rawValue: Double) -> Date {
        var value = rawValue
        if value > 10_000_000_000 { value /= 1_000 }
        return Date(timeIntervalSince1970: value)
    }
}

struct MailAttachment: Identifiable, Hashable, Sendable {
    let id: String
    let filename: String
    let mimeType: String
    let size: Int

    init?(json: JSONValue) {
        guard let id = json["attachmentId"]?.stringValue
            ?? json["id"]?.stringValue
            ?? json["attachment_id"]?.stringValue else { return nil }
        self.id = id
        filename = json["filename"]?.stringValue
            ?? json["name"]?.stringValue
            ?? "Attachment"
        mimeType = json["mimeType"]?.stringValue
            ?? json["contentType"]?.stringValue
            ?? json["content_type"]?.stringValue
            ?? "application/octet-stream"
        size = Int(json["size"]?.doubleValue ?? 0)
    }

    init(id: String, filename: String, mimeType: String, size: Int) {
        self.id = id
        self.filename = filename
        self.mimeType = mimeType
        self.size = size
    }
}

struct MailThreadDetail: Sendable {
    let subject: String
    let messages: [MailMessage]

    init(json: JSONValue) {
        subject = EmailTextNormalizer.header(json["subject"]?.stringValue).nilIfBlank ?? "(No subject)"
        messages = (json["messages"]?.arrayValue ?? []).enumerated().map { MailMessage(json: $0.element, index: $0.offset) }
    }

    init(payload: LiveMailThreadDetailPayload) {
        subject = EmailTextNormalizer.header(payload.subject).nilIfBlank ?? "(No subject)"
        messages = payload.messages.enumerated()
            .map { MailMessage(payload: $0.element, index: $0.offset) }
            .sorted { $0.date < $1.date }
    }
}

struct BulkTriageVerdict: Identifiable, Hashable, Sendable {
    let id: String
    let priority: Int
    let action: String
    let reason: String

    init?(json: JSONValue) {
        guard let id = json["id"]?.stringValue else { return nil }
        self.id = id
        priority = Int(json["priority"]?.doubleValue ?? 2)
        action = json["action"]?.stringValue ?? "read"
        reason = json["reason"]?.stringValue ?? ""
    }
}

struct UndoableOperationNotice: Identifiable, Hashable, Sendable {
    /// What an Undo refreshes afterwards.
    enum Kind: Hashable, Sendable {
        case general
        case mail
    }

    let id: String
    let summary: String
    /// Every operation the notice takes back, oldest first. A bulk action
    /// records one operation for each conversation.
    let operationIDs: [String]
    let kind: Kind

    init(id: String, summary: String, operationIDs: [String]? = nil, kind: Kind = .general) {
        self.id = id
        self.summary = summary
        self.operationIDs = operationIDs ?? [id]
        self.kind = kind
    }
}

struct LiveMailThreadsPayload: Decodable, Sendable {
    let items: [LiveMailThreadPayload]
}

struct LiveMailThreadPayload: Decodable, Sendable {
    let accountID: String
    let providerThreadID: String
    let subject: String
    let fromAddress: String
    let lastDate: Double
    let snippet: String
    let unread: Bool
    let starred: Bool?
    let smartCategory: LiveMailCategoryPayload?
    let senderEmail: String?

    enum CodingKeys: String, CodingKey {
        case account
        case accountID = "accountId"
        case id = "_id"
        case providerThreadID = "providerThreadId"
        case subject
        case fromAddress
        case lastDate
        case snippet
        case unread
        case starred
        case smartCategory
        case senderEmail
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        accountID = try values.decodeIfPresent(String.self, forKey: .accountID)
            ?? values.decode(String.self, forKey: .account)
        providerThreadID = try values.decodeIfPresent(String.self, forKey: .providerThreadID)
            ?? values.decode(String.self, forKey: .id)
        subject = try values.decodeIfPresent(String.self, forKey: .subject) ?? "(No subject)"
        fromAddress = try values.decodeIfPresent(String.self, forKey: .fromAddress) ?? ""
        lastDate = try values.decodeIfPresent(Double.self, forKey: .lastDate) ?? 0
        snippet = try values.decodeIfPresent(String.self, forKey: .snippet) ?? ""
        unread = try values.decodeIfPresent(Bool.self, forKey: .unread) ?? false
        starred = try values.decodeIfPresent(Bool.self, forKey: .starred)
        smartCategory = try values.decodeIfPresent(LiveMailCategoryPayload.self, forKey: .smartCategory)
        senderEmail = try values.decodeIfPresent(String.self, forKey: .senderEmail)
    }

    var summary: MailThreadSummary {
        var timestamp = lastDate
        if timestamp > 10_000_000_000 { timestamp /= 1_000 }
        return MailThreadSummary(
            id: providerThreadID,
            accountID: accountID,
            subject: subject,
            sender: fromAddress,
            snippet: snippet,
            date: Date(timeIntervalSince1970: timestamp),
            unread: unread,
            starred: starred ?? false,
            category: MailThreadSummary.placement(
                primary: smartCategory?.primary,
                filedUnder: smartCategory?.filedUnder
            ),
            categoryReason: smartCategory?.reason,
            categoryConfidence: smartCategory?.confidence,
            senderEmail: senderEmail?.nilIfBlank?.lowercased() ?? EmailTextNormalizer.email(from: fromAddress),
            secondaryCategories: smartCategory?.secondary,
            labelIDs: smartCategory?.customLabels
        )
    }
}

struct LiveMailCategoryPayload: Decodable, Sendable {
    let primary: String
    let reason: String?
    let confidence: Double?
    let secondary: [String]?
    let customLabels: [String]?
    let filedUnder: String?
}

struct LiveMailThreadDetailPayload: Decodable, Sendable {
    let threadID: String
    let subject: String
    let messages: [LiveMailMessagePayload]

    enum CodingKeys: String, CodingKey {
        case threadID = "threadId"
        case subject
        case messages
    }
}

struct LiveMailMessagePayload: Decodable, Sendable {
    let id: String
    let from: String
    let to: String
    let date: Double
    let snippet: String
    let textBody: String?
    let htmlBody: String?
    let attachments: [LiveMailAttachmentPayload]
    let fromEmail: String?

    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case from
        case to
        case date
        case snippet
        case textBody
        case htmlBody
        case attachments
        case fromEmail
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        from = try values.decodeIfPresent(String.self, forKey: .from) ?? ""
        to = try values.decodeIfPresent(String.self, forKey: .to) ?? ""
        date = try values.decodeIfPresent(Double.self, forKey: .date) ?? 0
        snippet = try values.decodeIfPresent(String.self, forKey: .snippet) ?? ""
        textBody = try values.decodeIfPresent(String.self, forKey: .textBody)
        htmlBody = try values.decodeIfPresent(String.self, forKey: .htmlBody)
        attachments = try values.decodeIfPresent([LiveMailAttachmentPayload].self, forKey: .attachments) ?? []
        fromEmail = try values.decodeIfPresent(String.self, forKey: .fromEmail)
    }
}

struct LiveMailAttachmentPayload: Decodable, Sendable {
    let id: String
    let filename: String
    let mimeType: String
    let size: Int

    enum CodingKeys: String, CodingKey {
        case id
        case attachmentID = "attachmentId"
        case filename
        case name
        case mimeType
        case contentType
        case size
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decodeIfPresent(String.self, forKey: .attachmentID)
            ?? values.decode(String.self, forKey: .id)
        filename = try values.decodeIfPresent(String.self, forKey: .filename)
            ?? values.decodeIfPresent(String.self, forKey: .name)
            ?? "Attachment"
        mimeType = try values.decodeIfPresent(String.self, forKey: .mimeType)
            ?? values.decodeIfPresent(String.self, forKey: .contentType)
            ?? "application/octet-stream"
        size = try values.decodeIfPresent(Int.self, forKey: .size) ?? 0
    }

    var attachment: MailAttachment {
        MailAttachment(id: id, filename: filename, mimeType: mimeType, size: size)
    }
}

// Robust calendar date parsing. The server emits ISO timestamps from
// `new Date(...).toISOString()`, which ALWAYS carries fractional seconds
// (".000Z"); a default `ISO8601DateFormatter` rejects those, so the previous
// code silently produced 1970 for every event. This accepts ISO8601 with and
// without fractional seconds plus numeric seconds/milliseconds, and returns nil
// on anything it cannot read so a required date can be rejected rather than
// invented.
enum CalendarDateParser {
    static func date(_ json: JSONValue?) -> Date? {
        switch json {
        case .string(let raw): return date(fromString: raw)
        case .number(let value): return date(fromNumber: value)
        default: return nil
        }
    }

    // The format styles are values, so they are shared and parse without a
    // new formatter for each date (K9). ISO8601DateFormatter is a class and
    // is not Sendable; it stays the fallback for the rare offset forms the
    // styles do not read.
    private static let fractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let plainStyle = Date.ISO8601FormatStyle()

    static func date(fromString raw: String) -> Date? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let parsed = try? fractionalStyle.parse(trimmed) { return parsed }
        if let parsed = try? plainStyle.parse(trimmed) { return parsed }
        if let numeric = Double(trimmed) { return date(fromNumber: numeric) }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = formatter.date(from: trimmed) { return parsed }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: trimmed)
    }

    static func date(fromNumber value: Double) -> Date? {
        guard value > 0, value.isFinite else { return nil }
        // Values past year ~2286-in-seconds are milliseconds since the epoch.
        let seconds = value > 10_000_000_000 ? value / 1_000 : value
        return Date(timeIntervalSince1970: seconds)
    }
}

struct CalendarEventSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let accountID: String
    let calendarID: String?
    let title: String
    let start: Date
    let end: Date
    let allDay: Bool
    let location: String?
    // The join link, when the list row carries one (`conferencing.details.url`
    // or the older top-level `url`). The full read has the rest.
    let conferenceURL: URL?

    init(
        id: String,
        accountID: String,
        calendarID: String?,
        title: String,
        start: Date,
        end: Date,
        allDay: Bool,
        location: String?,
        conferenceURL: URL? = nil
    ) {
        self.id = id
        self.accountID = accountID
        self.calendarID = calendarID
        self.title = title
        self.start = start
        self.end = end
        self.allDay = allDay
        self.location = location
        self.conferenceURL = conferenceURL
    }

    init?(json: JSONValue) {
        guard let id = json["eventId"]?.stringValue
            ?? json["providerEventId"]?.stringValue
            ?? json["_id"]?.stringValue else { return nil }
        // A required date that cannot be read rejects the event. Never 1970.
        guard let start = CalendarDateParser.date(json["startIso"] ?? json["startAt"] ?? json["start"]),
              let end = CalendarDateParser.date(json["endIso"] ?? json["endAt"] ?? json["end"]),
              end >= start else { return nil }
        self.id = id
        accountID = json["accountId"]?.stringValue ?? json["account"]?.stringValue ?? ""
        calendarID = json["calendarId"]?.stringValue?.nilIfBlank
        title = json["title"]?.stringValue?.nilIfBlank ?? "Untitled event"
        allDay = json["allDay"]?.boolValue ?? false
        // A stored all-day row is UTC midnight of its date. Every view reads
        // local dates, so the span becomes local midnights here (CAL-3).
        if allDay {
            let span = AllDayDate.localSpan(start: start, end: end)
            self.start = span.start
            self.end = span.end
        } else {
            self.start = start
            self.end = end
        }
        location = json["location"]?.stringValue?.nilIfBlank
        let conference = json["conferencing"]
        let conferenceSources = [conference, conference?["details"]].compactMap { $0 }
        conferenceURL = CalendarEventDetail.conferenceLink(in: conferenceSources).flatMap(URL.init(string:))
    }

    // Backwards-compatible cache decoding: snapshots written before accountID /
    // calendarID / allDay existed still load (new fields default rather than
    // failing the whole ProductSnapshot).
    enum CodingKeys: String, CodingKey {
        case id, accountID, calendarID, title, start, end, allDay, location, conferenceURL
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        accountID = try container.decodeIfPresent(String.self, forKey: .accountID) ?? ""
        calendarID = try container.decodeIfPresent(String.self, forKey: .calendarID)
        title = try container.decode(String.self, forKey: .title)
        start = try container.decode(Date.self, forKey: .start)
        end = try container.decode(Date.self, forKey: .end)
        allDay = try container.decodeIfPresent(Bool.self, forKey: .allDay) ?? false
        location = try container.decodeIfPresent(String.self, forKey: .location)
        conferenceURL = try container.decodeIfPresent(URL.self, forKey: .conferenceURL)
    }
}

// Full event read backing EventDetailView. Populated from `calendar_event_detail`
// (which requires a calendar id) with the untruncated description, attendees,
// conferencing, and organizer that the list result intentionally trims.
struct CalendarEventDetail: Sendable {
    struct Attendee: Identifiable, Hashable, Sendable {
        let name: String
        let email: String?
        let responseStatus: String?
        let isOrganizer: Bool
        var id: String { email ?? name }
    }

    let title: String
    let start: Date?
    let end: Date?
    let allDay: Bool
    let location: String?
    let description: String?
    let calendarName: String?
    let accountID: String?
    let organizerLabel: String?
    let conferenceURL: URL?
    let conferenceLabel: String?
    let attendees: [Attendee]
    let htmlLink: URL?
    let masterEventID: String?
    let recurrence: [String]

    init(json: JSONValue) {
        title = json["title"]?.stringValue?.nilIfBlank ?? "Untitled event"
        let rawStart = CalendarDateParser.date(json["startIso"] ?? json["startAt"] ?? json["start"])
        let rawEnd = CalendarDateParser.date(json["endIso"] ?? json["endAt"] ?? json["end"])
        let isAllDay = json["allDay"]?.boolValue ?? false
        allDay = isAllDay
        if isAllDay, let rawStart, let rawEnd {
            let span = AllDayDate.localSpan(start: rawStart, end: rawEnd)
            start = span.start
            end = span.end
        } else if isAllDay, let rawStart {
            start = AllDayDate.localDay(of: rawStart)
            end = rawEnd
        } else {
            start = rawStart
            end = rawEnd
        }
        location = json["location"]?.stringValue?.nilIfBlank
        description = json["description"]?.stringValue?.nilIfBlank
        calendarName = (json["calendarName"] ?? json["calendarId"])?.stringValue?.nilIfBlank
        accountID = json["accountId"]?.stringValue?.nilIfBlank ?? json["account"]?.stringValue?.nilIfBlank
        organizerLabel = MailThreadSummary.addressString(json["organizer"])
        htmlLink = json["htmlLink"]?.stringValue.flatMap(URL.init(string:))
        masterEventID = json["masterEventId"]?.stringValue?.nilIfBlank
        recurrence = (json["recurrence"]?.arrayValue ?? []).compactMap(\.stringValue)

        // The server sends the join link under `conferencing.details`; older
        // rows put it at the top. Both read (feature audit).
        let conference = json["conferencing"]
        let conferenceSources = [conference, conference?["details"]].compactMap { $0 }
        let rawConferenceURL = Self.conferenceLink(in: conferenceSources)
        conferenceURL = rawConferenceURL.flatMap(URL.init(string:))
        conferenceLabel = Self.conferenceLabel(in: conferenceSources)
            ?? (rawConferenceURL != nil ? "Video call" : nil)

        attendees = (json["participants"]?.arrayValue ?? json["attendees"]?.arrayValue ?? []).compactMap { row in
            let email = row["email"]?.stringValue?.nilIfBlank ?? row["address"]?.stringValue?.nilIfBlank
            let name = row["name"]?.stringValue?.nilIfBlank ?? email
            guard let name else { return nil }
            return Attendee(
                name: name,
                email: email,
                responseStatus: row["responseStatus"]?.stringValue?.nilIfBlank
                    ?? row["status"]?.stringValue?.nilIfBlank,
                isOrganizer: row["organizer"]?.boolValue ?? false
            )
        }
    }

    static func conferenceLink(in sources: [JSONValue]) -> String? {
        for source in sources {
            for key in ["url", "uri", "link"] {
                if let link = source[key]?.stringValue?.nilIfBlank { return link }
            }
            if let entry = source["entryPoints"]?.arrayValue?.compactMap({ $0["uri"]?.stringValue?.nilIfBlank }).first {
                return entry
            }
        }
        return nil
    }

    static func conferenceLabel(in sources: [JSONValue]) -> String? {
        for source in sources {
            for key in ["provider", "name"] {
                if let label = source[key]?.stringValue?.nilIfBlank { return label }
            }
        }
        return nil
    }
}

struct CalendarChoice: Identifiable, Hashable, Sendable {
    let accountID: String
    let calendarID: String
    let name: String
    let isPrimary: Bool
    let isReadOnly: Bool
    // A calendar the provider hides from the person's list. The Calendar
    // page leaves it out of its pickers (feature audit).
    let isHidden: Bool
    let hexColor: String?

    var id: String { "\(accountID):\(calendarID)" }

    init?(json: JSONValue) {
        guard let accountID = json["accountId"]?.stringValue,
              let calendarID = json["calendarId"]?.stringValue else { return nil }
        self.accountID = accountID
        self.calendarID = calendarID
        name = json["name"]?.stringValue?.nilIfBlank ?? "Calendar"
        isPrimary = json["isPrimary"]?.boolValue ?? false
        isReadOnly = json["readOnly"]?.boolValue ?? json["isReadOnly"]?.boolValue ?? false
        isHidden = json["hidden"]?.boolValue ?? json["isHidden"]?.boolValue ?? false
        hexColor = json["hexColor"]?.stringValue?.nilIfBlank
    }
}

struct TaskBoardSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let owned: Bool
    let hasPublicLink: Bool
    let isDefault: Bool

    init?(json: JSONValue) {
        guard let id = json["boardId"]?.stringValue ?? json["_id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue?.nilIfBlank ?? "Board"
        owned = json["owned"]?.boolValue ?? false
        hasPublicLink = json["hasPublicLink"]?.boolValue ?? false
        isDefault = json["isDefault"]?.boolValue ?? false
    }

    /// The board new tasks go to when the user has not chosen one: the
    /// user's own default board, else the first board the user owns. A
    /// shared board of another person is never the default (TSK-1). Nil lets
    /// the server create the user's default board.
    static func defaultBoardID(in boards: [TaskBoardSummary]) -> String? {
        boards.first(where: { $0.owned && $0.isDefault })?.id
            ?? boards.first(where: \.owned)?.id
    }
}

struct TaskColumnSummary: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let order: Double

    init(id: String, name: String, order: Double) {
        self.id = id
        self.name = name
        self.order = order
    }

    init?(json: JSONValue) {
        guard let id = json["columnId"]?.stringValue, let name = json["name"]?.stringValue else { return nil }
        self.id = id
        self.name = name
        order = json["order"]?.doubleValue ?? 0
    }
}

struct TaskAttachmentSummary: Identifiable, Hashable, Codable, Sendable {
    let name: String
    let url: URL?
    let contentType: String?
    let size: Int?

    var id: String { "\(name):\(url?.absoluteString ?? "")" }

    init(json: JSONValue) {
        name = json["name"]?.stringValue?.nilIfBlank ?? "Attachment"
        url = json["url"]?.stringValue.flatMap(URL.init(string:))
        contentType = json["contentType"]?.stringValue?.nilIfBlank
        size = json["size"]?.doubleValue.map(Int.init)
    }
}

struct TaskCommentSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let author: String
    let body: String
    let createdAt: Date?

    init?(json: JSONValue) {
        guard let id = json["id"]?.stringValue, let body = json["body"]?.stringValue else { return nil }
        self.id = id
        author = json["authorEmail"]?.stringValue?.nilIfBlank ?? "Collaborator"
        self.body = body
        createdAt = CalendarDateParser.date(json["createdAt"])
    }
}

struct TaskActivitySummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let kind: String
    let detail: String?
    let actor: String?
    let createdAt: Date?

    init?(json: JSONValue) {
        kind = json["kind"]?.stringValue ?? json["action"]?.stringValue ?? "updated"
        detail = json["detail"]?.stringValue?.nilIfBlank
        actor = json["actorEmail"]?.stringValue?.nilIfBlank ?? json["authorEmail"]?.stringValue?.nilIfBlank
        createdAt = CalendarDateParser.date(json["createdAt"])
        id = json["id"]?.stringValue
            ?? "\(kind):\(createdAt?.timeIntervalSince1970 ?? 0):\(detail ?? "")"
    }
}

struct TaskSourceSummary: Hashable, Codable, Sendable {
    let kind: String
    let accountID: String?
    let threadID: String?
    let calendarID: String?
    let eventID: String?
    let url: URL?
    let title: String?

    init?(json: JSONValue?) {
        guard let json, let kind = json["kind"]?.stringValue else { return nil }
        self.kind = kind
        accountID = json["accountId"]?.stringValue?.nilIfBlank
        threadID = json["threadId"]?.stringValue?.nilIfBlank
        calendarID = json["calendarId"]?.stringValue?.nilIfBlank
        eventID = json["eventId"]?.stringValue?.nilIfBlank
        url = json["url"]?.stringValue.flatMap(URL.init(string:))
        title = json["title"]?.stringValue?.nilIfBlank
    }
}

struct TaskDraftSuggestion: Sendable {
    let title: String
    let details: String
    let priority: String?
    let due: Date?

    init?(json: JSONValue?) {
        guard let json, let title = json["title"]?.stringValue?.nilIfBlank else { return nil }
        self.title = title
        details = json["description"]?.stringValue ?? ""
        priority = json["priority"]?.stringValue?.nilIfBlank
        due = CalendarDateParser.date(json["dueIso"])
    }
}

struct CaptureSuggestion: Identifiable, Hashable, Sendable {
    let id: UUID
    var title: String
    var rawText: String

    init(id: UUID = UUID(), title: String, rawText: String) {
        self.id = id
        self.title = title
        self.rawText = rawText
    }

    init?(json: JSONValue) {
        guard let title = json["title"]?.stringValue?.nilIfBlank,
              let rawText = json["rawText"]?.stringValue?.nilIfBlank else { return nil }
        id = UUID()
        self.title = title
        self.rawText = rawText
    }
}

// One project's pane state: the linked board tasks plus load bookkeeping.
// Projects are metadata and links over existing tasks — this never copies a
// card into a project-owned record.
struct ProjectPaneState: Hashable, Sendable {
    var tasks: [TaskSummary] = []
    var isLoading = false
    var error: String?
    var lastRefreshed: Date?
}

struct ProjectSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let status: String
    let areaID: String?

    init?(json: JSONValue) {
        guard let id = json["projectId"]?.stringValue ?? json["_id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue?.nilIfBlank
            ?? json["name"]?.stringValue?.nilIfBlank
            ?? "Untitled project"
        status = json["status"]?.stringValue ?? "active"
        areaID = json["areaId"]?.stringValue?.nilIfBlank
    }
}

struct TaskSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let column: String
    let due: Date?
    let completed: Bool
    let details: String?
    let priority: String?
    let labels: [String]
    let order: Double
    let weight: Int?
    let assignees: [String]
    let attachments: [TaskAttachmentSummary]
    let comments: [TaskCommentSummary]
    let activity: [TaskActivitySummary]
    let source: TaskSourceSummary?

    init(
        id: String,
        title: String,
        column: String,
        due: Date?,
        completed: Bool,
        details: String? = nil,
        priority: String? = nil,
        labels: [String] = [],
        order: Double = 0,
        weight: Int? = nil,
        assignees: [String] = [],
        attachments: [TaskAttachmentSummary] = [],
        comments: [TaskCommentSummary] = [],
        activity: [TaskActivitySummary] = [],
        source: TaskSourceSummary? = nil
    ) {
        self.id = id
        self.title = title
        self.column = column
        self.due = due
        self.completed = completed
        self.details = details
        self.priority = priority
        self.labels = labels
        self.order = order
        self.weight = weight
        self.assignees = assignees
        self.attachments = attachments
        self.comments = comments
        self.activity = activity
        self.source = source
    }

    init?(json: JSONValue, column: String = "Tasks") {
        guard let id = json["cardId"]?.stringValue
            ?? json["_id"]?.stringValue
            ?? json["id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue?.nilIfBlank ?? "Untitled task"
        self.column = column
        if var timestamp = json["dueAt"]?.doubleValue {
            if timestamp > 10_000_000_000 { timestamp /= 1_000 }
            due = Date(timeIntervalSince1970: timestamp)
        } else { due = nil }
        completed = json["completed"]?.boolValue
            ?? (json["completedAt"]?.doubleValue != nil || column.lowercased() == "done")
        details = json["description"]?.stringValue?.nilIfBlank
        priority = json["priority"]?.stringValue?.nilIfBlank
        labels = (json["labels"]?.arrayValue ?? []).compactMap(\.stringValue)
        order = json["order"]?.doubleValue ?? 0
        weight = json["weight"]?.doubleValue.map(Int.init)
        assignees = (json["assignees"]?.arrayValue ?? []).compactMap(\.stringValue)
        attachments = (json["attachments"]?.arrayValue ?? []).map(TaskAttachmentSummary.init)
        comments = (json["comments"]?.arrayValue ?? []).compactMap(TaskCommentSummary.init)
        activity = (json["activity"]?.arrayValue ?? []).compactMap(TaskActivitySummary.init)
        source = TaskSourceSummary(json: json["source"])
    }

    // Copy with selective changes — optimistic updates must not drop the
    // fields they don't touch.
    func with(
        column: String? = nil,
        due: Date?? = nil,
        completed: Bool? = nil,
        order: Double? = nil
    ) -> TaskSummary {
        TaskSummary(
            id: id,
            title: title,
            column: column ?? self.column,
            due: due ?? self.due,
            completed: completed ?? self.completed,
            details: details,
            priority: priority,
            labels: labels,
            order: order ?? self.order,
            weight: weight,
            assignees: assignees,
            attachments: attachments,
            comments: comments,
            activity: activity,
            source: source
        )
    }
}

struct AreaOverviewCounts: Hashable, Codable, Sendable {
    let verifiedFacts: Int
    let candidateFacts: Int
    let needsYou: Int
    let plans: Int
    let events: Int
    let tasks: Int
    let unreadMail: Int
    let overdueTasks: Int

    init(workCounts: JSONValue?, factCounts: JSONValue?) {
        verifiedFacts = Int(
            workCounts?["facts"]?["verified"]?.doubleValue ?? factCounts?["verified"]?.doubleValue ?? 0
        )
        candidateFacts = Int(
            workCounts?["facts"]?["candidate"]?.doubleValue ?? factCounts?["candidate"]?.doubleValue ?? 0
        )
        needsYou = Int(workCounts?["needsYou"]?.doubleValue ?? 0)
        plans = Int(workCounts?["plans"]?.doubleValue ?? 0)
        events = Int(workCounts?["events"]?.doubleValue ?? 0)
        tasks = Int(workCounts?["tasks"]?.doubleValue ?? 0)
        unreadMail = Int(workCounts?["unreadMail"]?.doubleValue ?? 0)
        overdueTasks = Int(workCounts?["overdueTasks"]?.doubleValue ?? 0)
    }

    // A compact operational status line for the Work list, most-urgent first.
    var statusLine: String {
        var parts: [String] = []
        if needsYou > 0 { parts.append("\(needsYou) need\(needsYou == 1 ? "s" : "") you") }
        if overdueTasks > 0 { parts.append("\(overdueTasks) overdue") }
        if unreadMail > 0 { parts.append("\(unreadMail) unread") }
        if plans > 0 { parts.append("\(plans) plan\(plans == 1 ? "" : "s")") }
        if events > 0 { parts.append("\(events) event\(events == 1 ? "" : "s")") }
        if tasks > 0 { parts.append("\(tasks) task\(tasks == 1 ? "" : "s")") }
        if parts.isEmpty {
            let waiting = candidateFacts
            return waiting > 0 ? "\(verifiedFacts) verified · \(waiting) suggested" : "Quiet right now"
        }
        return parts.prefix(3).joined(separator: " · ")
    }

    var needsAttention: Bool { needsYou > 0 || overdueTasks > 0 }
}

struct AreaSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let name: String
    let kind: String
    let detail: String?
    // New optional fields keep old ProductSnapshot caches decodable (synthesized
    // Codable uses decodeIfPresent for Optionals). `imageURL` is the area's own
    // image only; `faviconURL` is the separate favicon fallback — callers that
    // render an identity mark should try imageURL, then faviconURL (see
    // AreaImageSource.ordered). Older cached snapshots wrote the merged
    // imageUrl||faviconUrl value into `imageURL` with no `faviconURL`, which
    // still decodes fine and simply skips straight to the monogram fallback.
    let imageURL: String?
    let faviconURL: String?
    let overview: AreaOverviewCounts?

    init?(json: JSONValue) {
        guard let id = json["_id"]?.stringValue ?? json["id"]?.stringValue,
              let name = json["name"]?.stringValue else { return nil }
        self.id = id
        self.name = name
        kind = json["kind"]?.stringValue ?? "area"
        detail = json["description"]?.stringValue?.nilIfBlank
        imageURL = json["imageUrl"]?.stringValue?.nilIfBlank
        faviconURL = json["faviconUrl"]?.stringValue?.nilIfBlank
        let workCounts = json["workCounts"]
        let factCounts = json["factCounts"]
        overview = (workCounts?.objectValue != nil || factCounts?.objectValue != nil)
            ? AreaOverviewCounts(workCounts: workCounts, factCounts: factCounts)
            : nil
    }
}

// Typed Daily Report. Owns the artifact html/status/progress plus a structured
// fallback (narrative, stats, section counts) so Today never reduces the report
// to one lossy string. Codable so the cached edition survives relaunch/offline;
// `init?(json:)` decodes the `get_latest_daily_report` tool result.
// The deterministic edition artwork the server derives from generatedAt —
// the same museum piece and fallback order desktop renders, so the two
// platforms can never disagree about an edition's masthead.
struct DailyBriefArt: Hashable, Codable, Sendable {
    let imageURL: URL
    let fallbackURLs: [URL]
    let credit: String?
    let source: String?

    // Ordered candidate list the masthead walks on load failure.
    var orderedURLs: [URL] { [imageURL] + fallbackURLs }

    init(imageURL: URL, fallbackURLs: [URL], credit: String?, source: String?) {
        self.imageURL = imageURL
        self.fallbackURLs = fallbackURLs
        self.credit = credit
        self.source = source
    }

    init?(json: JSONValue?) {
        guard let json, json.objectValue != nil,
              let urlString = json["imageUrl"]?.stringValue?.nilIfBlank,
              let url = URL(string: urlString) else { return nil }
        imageURL = url
        fallbackURLs = (json["fallbacks"]?.arrayValue ?? []).compactMap {
            $0.stringValue?.nilIfBlank.flatMap(URL.init(string:))
        }
        credit = json["credit"]?.stringValue?.nilIfBlank
        source = json["source"]?.stringValue?.nilIfBlank
    }
}

/// One short fact from the morning (`DailyReportWorthKnowing`). The live Today
/// page shows at most two.
struct WorthKnowingFact: Identifiable, Hashable, Codable, Sendable {
    let title: String
    let line: String

    var id: String { "\(title):\(line)" }

    init?(json: JSONValue) {
        guard let title = json["title"]?.stringValue?.nilIfBlank else { return nil }
        self.title = title
        line = json["line"]?.stringValue?.nilIfBlank ?? ""
    }
}

/// One mail thread the brief says matters today. Today shows at most four.
struct ImportantMailItem: Identifiable, Hashable, Codable, Sendable {
    let accountID: String
    let threadID: String
    let subject: String
    let sender: String
    /// Why it matters, in one line. The model's line first, then the reason.
    let reason: String?

    var id: String { "\(accountID):\(threadID)" }

    init?(json: JSONValue) {
        guard let accountID = json["account"]?.stringValue?.nilIfBlank,
              let threadID = json["threadId"]?.stringValue?.nilIfBlank else { return nil }
        self.accountID = accountID
        self.threadID = threadID
        subject = json["subject"]?.stringValue?.nilIfBlank ?? "Untitled"
        let people = (json["people"]?.arrayValue ?? []).compactMap { $0.stringValue?.nilIfBlank }
        sender = json["sender"]?.stringValue?.nilIfBlank ?? people.first ?? "Unknown sender"
        reason = json["line"]?.stringValue?.nilIfBlank ?? json["whyItMatters"]?.stringValue?.nilIfBlank
    }

    /// The brief's own attention index: the "answer" lane on editions from
    /// 2026-09-03, "replyOwed" on older ones. Today builds no second index.
    static func fromSections(_ sections: JSONValue?, limit: Int = 4) -> [ImportantMailItem] {
        let lane = sections?["answer"]?.arrayValue ?? sections?["replyOwed"]?.arrayValue ?? []
        var seen = Set<String>()
        var items: [ImportantMailItem] = []
        for row in lane {
            guard let item = ImportantMailItem(json: row), !seen.contains(item.id) else { continue }
            seen.insert(item.id)
            items.append(item)
            if items.count == limit { break }
        }
        return items
    }
}

/// One conversation that met the brief criteria and fell past the edition's
/// highlight limit (`sections.overflow`, brief round 2026-09-22).
struct BriefOverflowItem: Identifiable, Hashable, Codable, Sendable {
    let accountID: String
    let threadID: String
    let subject: String
    let whyItMatters: String

    var id: String { "\(accountID):\(threadID)" }

    init?(json: JSONValue) {
        guard let accountID = json["account"]?.stringValue?.nilIfBlank,
              let threadID = json["threadId"]?.stringValue?.nilIfBlank else { return nil }
        self.accountID = accountID
        self.threadID = threadID
        subject = json["subject"]?.stringValue?.nilIfBlank ?? "(no subject)"
        whyItMatters = json["whyItMatters"]?.stringValue?.nilIfBlank ?? ""
    }

    static func fromSections(_ sections: JSONValue?) -> [BriefOverflowItem] {
        var seen = Set<String>()
        var items: [BriefOverflowItem] = []
        for row in sections?["overflow"]?.arrayValue ?? [] {
            guard let item = BriefOverflowItem(json: row), !seen.contains(item.id) else { continue }
            seen.insert(item.id)
            items.append(item)
        }
        return items
    }

    // The disclosure line of the backlog. Mirrors the web copy.
    static func summary(count: Int) -> String {
        "\(count) more \(count == 1 ? "conversation" : "conversations") worth your attention"
    }

    static let note = "These met your Brief criteria and are beyond this edition’s highlight limit."
}

struct DailyReportModel: Hashable, Codable, Sendable {
    enum Status: String, Codable, Sendable { case partial, ready }

    struct Progress: Hashable, Codable, Sendable {
        let stage: String
        let done: Int
        let total: Int

        var fraction: Double { total > 0 ? min(1, max(0, Double(done) / Double(total))) : 0 }
    }

    struct Stats: Hashable, Codable, Sendable {
        let scannedThreads: Int
        let needsReply: Int
        let replyOwed: Int
        let dueSoon: Int
        let unread: Int
        let openTasks: Int
        let completedTasks: Int
        let calendarEvents: Int
        // Budget editions (2026-09-03) count the mail that did not earn a
        // place (`noise`) and the items that did (`selected`). Optional so
        // older editions and cached snapshots keep decoding.
        var noise: Int? = nil
        var selected: Int? = nil

        // A budget edition writes both counts. Older editions write neither.
        var isBudgetEdition: Bool { noise != nil && selected != nil }
    }

    struct SectionCounts: Hashable, Codable, Sendable {
        let replyOwed: Int
        let followUpOwed: Int
        let newPeople: Int
        let timeSensitive: Int
        let tracked: Int
        let fyi: Int
        let tasks: Int
        let calendar: Int

        var total: Int {
            replyOwed + followUpOwed + newPeople + timeSensitive + tracked + fyi + tasks + calendar
        }
    }

    let id: String
    let kind: String
    let generatedAt: Date
    let status: Status?
    let progress: Progress?
    let title: String
    let narrative: String
    let html: String?
    let document: BriefDocumentV2?
    let artifactStatus: String?
    let artifactSource: String?
    let hasAreaBrief: Bool
    let stats: Stats
    let sectionCounts: SectionCounts
    let errors: [String]
    // Optional additions (server ≥ this build attaches them); Optional storage
    // keeps pre-existing cached snapshots decodable.
    let art: DailyBriefArt?
    private let services: [String]?
    // Mail that matters today, from the brief's own attention index. Optional
    // in the cache so editions saved before 2026-09-03 keep decoding.
    private let importantMailItems: [ImportantMailItem]?
    // The overflow backlog. Optional in the cache so older snapshots decode.
    private let overflowItems: [BriefOverflowItem]?
    // Round 2 edition flags: a light weekend edition and the first edition
    // after a mailbox connects. Optional so older snapshots decode.
    private let lightEdition: Bool?
    private let firstEdition: Bool?
    // The short facts of a live-page edition. Older editions have none, and
    // snapshots saved before 2026-11-04 keep decoding.
    private let worthKnowingFacts: [WorthKnowingFact]?

    var worthKnowing: [WorthKnowingFact] { worthKnowingFacts ?? [] }
    var isLightEdition: Bool { lightEdition == true }
    var isFirstEdition: Bool { firstEdition == true }
    // The Sunday weekly review (round 2, FEATURES item 9).
    var isWeeklyReview: Bool { kind == "weekly" }

    var importantMail: [ImportantMailItem] { importantMailItems ?? [] }
    var overflow: [BriefOverflowItem] { overflowItems ?? [] }

    // Raw service ids the edition drew from (mail providers, mcp servers…).
    // The footer derives its final list from these plus section content.
    var serviceIDs: [String] { services ?? [] }

    var hasArtifact: Bool { document != nil || !(html ?? "").isEmpty }

    // The edition is still being written when the doc is a partial or the
    // artifact is composing/enriching — Today shows a bounded progress note.
    var isGenerating: Bool {
        status == .partial || artifactStatus == "composing" || artifactStatus == "enriching"
    }

    // Legacy single-string fallback kept for pre-typed caches and the summary
    // fallback surface.
    var legacyText: String? { narrative.nilIfBlank ?? title.nilIfBlank }

    init?(json: JSONValue?) {
        guard let json, json.objectValue != nil,
              let id = json["_id"]?.stringValue ?? json["id"]?.stringValue else { return nil }
        self.id = id
        kind = json["kind"]?.stringValue ?? "manual"
        generatedAt = CalendarDateParser.date(json["generatedAt"]) ?? .now
        status = json["status"]?.stringValue.flatMap(Status.init(rawValue:))
        if let progress = json["progress"], progress.objectValue != nil {
            self.progress = Progress(
                stage: progress["stage"]?.stringValue ?? "working",
                done: Int(progress["done"]?.doubleValue ?? 0),
                total: Int(progress["total"]?.doubleValue ?? 0)
            )
        } else {
            progress = nil
        }
        title = json["title"]?.stringValue?.nilIfBlank ?? "Daily Report"
        narrative = json["narrative"]?.stringValue ?? ""
        html = json["html"]?.stringValue?.nilIfBlank
        if let documentJSON = json["document"],
           let data = try? JSONEncoder().encode(documentJSON) {
            document = BriefDocumentV2.decode(data)
        } else {
            document = nil
        }
        artifactStatus = json["artifactStatus"]?.stringValue?.nilIfBlank
        artifactSource = json["artifactSource"]?.stringValue?.nilIfBlank
        let sections = json["sections"]
        hasAreaBrief = sections?["albatross"]?.objectValue != nil
        importantMailItems = ImportantMailItem.fromSections(sections)
        overflowItems = BriefOverflowItem.fromSections(sections)
        let stats = json["stats"]
        self.stats = Stats(
            scannedThreads: Int(stats?["scannedThreads"]?.doubleValue ?? 0),
            needsReply: Int(stats?["needsReply"]?.doubleValue ?? 0),
            replyOwed: Int(stats?["replyOwed"]?.doubleValue ?? 0),
            dueSoon: Int(stats?["dueSoon"]?.doubleValue ?? 0),
            unread: Int(stats?["unread"]?.doubleValue ?? 0),
            openTasks: Int(stats?["openTasks"]?.doubleValue ?? 0),
            completedTasks: Int(stats?["completedTasks"]?.doubleValue ?? 0),
            calendarEvents: Int(stats?["calendarEvents"]?.doubleValue ?? 0),
            noise: stats?["noise"]?.doubleValue.map { Int($0) },
            selected: stats?["selected"]?.doubleValue.map { Int($0) }
        )
        sectionCounts = SectionCounts(
            replyOwed: sections?["replyOwed"]?.arrayValue?.count ?? 0,
            followUpOwed: sections?["followUpOwed"]?.arrayValue?.count ?? 0,
            newPeople: sections?["newPeople"]?.arrayValue?.count ?? 0,
            timeSensitive: sections?["timeSensitive"]?.arrayValue?.count ?? 0,
            tracked: sections?["tracked"]?.arrayValue?.count ?? 0,
            fyi: sections?["fyi"]?.arrayValue?.count ?? 0,
            tasks: sections?["tasks"]?.arrayValue?.count ?? 0,
            calendar: sections?["calendar"]?.arrayValue?.count ?? 0
        )
        errors = (json["errors"]?.arrayValue ?? []).compactMap { $0.stringValue?.nilIfBlank }
        art = DailyBriefArt(json: json["art"])
        services = json["services"]?.arrayValue.map { $0.compactMap { $0.stringValue?.nilIfBlank } }
        lightEdition = json["light"]?.boolValue
        firstEdition = json["first"]?.boolValue
        worthKnowingFacts = json["worthKnowing"]?.arrayValue?.compactMap(WorthKnowingFact.init(json:))
    }
}

struct MailFollowUps: Sendable {
    struct Item: Identifiable, Sendable {
        let id: String
        let title: String
        let requirement: String
        let route: ThreadRoute
        let startedAt: Date?

        var subject: String {
            let prefix = "Waiting for a reply · "
            return title.hasPrefix(prefix) ? String(title.dropFirst(prefix.count)) : title
        }
    }

    struct Reply: Identifiable, Sendable {
        let id: String
        let sender: String
        let subject: String
        let reason: String
        let route: ThreadRoute
        let receivedAt: Date?
    }

    let paused: Bool
    var items: [Item]
    let replies: [Reply]

    init(_ response: JSONValue) throws {
        guard let rows = response["items"]?.arrayValue, let paused = response["paused"]?.boolValue
        else { throw BackendError.invalidResponse }
        self.paused = paused
        items = try rows.map { row in
            guard let id = row["workId"]?.stringValue?.nilIfBlank,
                  let title = row["title"]?.stringValue,
                  let requirement = row["requirement"]?.stringValue else { throw BackendError.invalidResponse }
            return Item(id: id, title: title, requirement: requirement, route: try Self.thread(row),
                        startedAt: CalendarDateParser.date(row["startedAt"]))
        }
        replies = try (response["replies"]?.arrayValue ?? []).map { row in
            guard let id = row["workId"]?.stringValue?.nilIfBlank,
                  let message = row["messageId"]?.stringValue?.nilIfBlank,
                  let from = row["from"]?.stringValue,
                  let reason = row["reason"]?.stringValue else { throw BackendError.invalidResponse }
            return Reply(id: id, sender: EmailTextNormalizer.displayName(from: from) ?? from,
                         subject: row["subject"]?.stringValue?.nilIfBlank ?? "No subject", reason: reason,
                         route: try Self.thread(row, messageID: message),
                         receivedAt: CalendarDateParser.date(row["receivedAt"]))
        }
    }

    private static func thread(_ row: JSONValue, messageID: String? = nil) throws -> ThreadRoute {
        guard let account = row["accountId"]?.stringValue?.nilIfBlank,
              let thread = row["threadId"]?.stringValue?.nilIfBlank else { throw BackendError.invalidResponse }
        return ThreadRoute(accountID: account, threadID: thread, messageID: messageID)
    }
}

struct ReplyWatchTarget: Identifiable, Sendable {
    let route: ThreadRoute
    let subject: String
    var areaID: String?
    var id: String { route.id }

    static let defaultRequirement = "A substantive reply to my latest sent message in this conversation."

    static func requirement(_ input: String) -> String? {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.utf16.count <= 600 else { return nil }
        return value.isEmpty ? defaultRequirement : value
    }
}

struct ReplyWatchReceipt: Sendable {
    let workID: String
    let requirement: String
    let created: Bool
    let outsideArea: Bool
}

// One area's home surface, decoded from the read-only `area_home` server tool
// (convex albatross.areaHome). Views read these typed rows; no JSONValue reaches
// SwiftUI. Server data is authoritative — nothing here is invented on a miss.
struct AreaDetail: Hashable, Codable, Sendable {
    struct Identity: Hashable, Codable, Sendable {
        let id: String
        let name: String
        let kind: String
        let description: String?
        let primaryDomain: String?
        // Split the same way as AreaSummary: imageURL is the area's own image,
        // faviconURL the separate fallback. Both optional so old cached details
        // (which only ever wrote imageURL) keep decoding.
        let imageURL: String?
        let faviconURL: String?
    }

    struct LivingBrief: Hashable, Codable, Sendable {
        let status: String
        let lede: String
        let summary: String
        let generatedAt: Date?
        // Older editions stored their complete HTML artifact; current ones are
        // structured prose. When present, the artifact renders verbatim.
        let artifactHtml: String?
        let document: BriefDocumentV2?
        let artifactSource: String?

        var isReady: Bool { status == "ready" }
    }

    struct Fact: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let kind: String
        let value: String
        let status: String
    }

    struct MailRow: Identifiable, Hashable, Codable, Sendable {
        let linkID: String?
        let accountID: String
        let threadID: String
        let subject: String
        let sender: String
        let snippet: String
        let date: Date
        let unread: Bool
        let linkStatus: String
        var needsReply: Bool? = nil
        var starred: Bool? = nil
        var id: String { "\(accountID):\(threadID)" }
    }

    struct EventRow: Identifiable, Hashable, Codable, Sendable {
        let accountID: String
        let eventID: String
        let title: String
        let start: Date
        let end: Date
        let allDay: Bool
        let location: String?
        let linkStatus: String
        var id: String { "\(accountID):\(eventID)" }

        var summary: CalendarEventSummary {
            CalendarEventSummary(
                id: eventID,
                accountID: accountID,
                calendarID: nil,
                title: title,
                start: start,
                end: end,
                allDay: allDay,
                location: location
            )
        }
    }

    struct TaskRow: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let title: String
        let due: Date?
        let completed: Bool
        let linkStatus: String
    }

    struct PlanRow: Identifiable, Hashable, Codable, Sendable {
        let intentID: String
        let title: String
        let status: String
        let outcome: String?
        let summary: String?
        var id: String { intentID }
    }

    struct WorkRow: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let title: String
        let rawText: String
        let status: String
        let workState: String
        let agentState: String
        let updatedAt: Date?

        var stateLabel: String {
            switch agentState {
            case "needs_input": "Needs you"
            case "researching": "Researching"
            case "applying": "Creating"
            case "error": "Needs attention"
            default: workState == "done" ? "Done" : workState.replacingOccurrences(of: "_", with: " ").capitalized
            }
        }
    }

    struct ProjectRow: Identifiable, Hashable, Codable, Sendable {
        let projectID: String
        let title: String
        let outcome: String?
        let status: String
        let taskCount: Int
        let completedTaskCount: Int
        var id: String { projectID }
    }

    struct PlaceRow: Identifiable, Hashable, Codable, Sendable {
        let name: String
        let detail: String?
        let address: String?
        let mapsURL: String?
        var id: String { "\(name):\(address ?? "")" }
    }

    struct Counts: Hashable, Codable, Sendable {
        let verifiedFacts: Int
        let candidateFacts: Int
        let mail: Int
        let events: Int
        let tasks: Int
        let plans: Int
        let projects: Int
        let places: Int
    }

    let identity: Identity
    let livingBrief: LivingBrief?
    let verifiedFacts: [Fact]
    let candidateFacts: [Fact]
    let mail: [MailRow]
    let hasMoreMail: Bool?
    let events: [EventRow]
    let tasks: [TaskRow]
    let plans: [PlanRow]
    // Optional preserves decoding of Area snapshots written before durable Work
    // was included in the Area read model.
    let work: [WorkRow]?
    let projects: [ProjectRow]
    let places: [PlaceRow]
    let counts: Counts

    var hasAnyLinkedContent: Bool {
        !mail.isEmpty || !events.isEmpty || !tasks.isEmpty || !(work ?? []).isEmpty || !plans.isEmpty || !projects.isEmpty
            || !places.isEmpty || !verifiedFacts.isEmpty || !candidateFacts.isEmpty
    }

    init(json: JSONValue) {
        let area = json["area"]
        identity = Identity(
            id: area?["_id"]?.stringValue ?? area?["id"]?.stringValue ?? "",
            name: area?["name"]?.stringValue?.nilIfBlank ?? "Area",
            kind: area?["kind"]?.stringValue?.nilIfBlank ?? "area",
            description: area?["description"]?.stringValue?.nilIfBlank,
            primaryDomain: area?["primaryDomain"]?.stringValue?.nilIfBlank,
            imageURL: area?["imageUrl"]?.stringValue?.nilIfBlank,
            faviconURL: area?["faviconUrl"]?.stringValue?.nilIfBlank
        )

        if let brief = json["livingBrief"], brief.objectValue != nil {
            let document: BriefDocumentV2?
            if let documentJSON = brief["document"],
               let data = try? JSONEncoder().encode(documentJSON) {
                document = BriefDocumentV2.decode(data)
            } else {
                document = nil
            }
            livingBrief = LivingBrief(
                status: brief["status"]?.stringValue ?? "ready",
                lede: brief["lede"]?.stringValue ?? "",
                summary: brief["summary"]?.stringValue ?? "",
                generatedAt: CalendarDateParser.date(brief["generatedAt"]),
                artifactHtml: brief["artifactHtml"]?.stringValue?.nilIfBlank,
                document: document,
                artifactSource: brief["artifactSource"]?.stringValue?.nilIfBlank
            )
        } else {
            livingBrief = nil
        }

        let facts = json["facts"]
        verifiedFacts = (facts?["verified"]?.arrayValue ?? []).compactMap(Self.fact)
        candidateFacts = (facts?["candidate"]?.arrayValue ?? []).compactMap(Self.fact)

        hasMoreMail = json["counts"]?["evidence"]?["mail"]?["hasMore"]?.boolValue
        let decodedMail = Self.decodeMail(json["mail"]?.arrayValue ?? [])
        mail = Self.uniqueMailRows(decodedMail)

        events = (json["events"]?.arrayValue ?? []).compactMap { row in
            guard let eventID = row["providerEventId"]?.stringValue ?? row["eventId"]?.stringValue,
                  let start = CalendarDateParser.date(row["startAt"] ?? row["startIso"] ?? row["start"]),
                  let end = CalendarDateParser.date(row["endAt"] ?? row["endIso"] ?? row["end"]),
                  end >= start else { return nil }
            let allDay = row["allDay"]?.boolValue ?? false
            let span = allDay ? AllDayDate.localSpan(start: start, end: end) : (start: start, end: end)
            return EventRow(
                accountID: row["accountId"]?.stringValue ?? "",
                eventID: eventID,
                title: row["title"]?.stringValue?.nilIfBlank ?? "Untitled event",
                start: span.start,
                end: span.end,
                allDay: allDay,
                location: row["location"]?.stringValue?.nilIfBlank,
                linkStatus: row["linkStatus"]?.stringValue ?? "verified"
            )
        }

        tasks = (json["tasks"]?.arrayValue ?? []).compactMap { row in
            guard let id = row["cardId"]?.stringValue ?? row["_id"]?.stringValue else { return nil }
            return TaskRow(
                id: id,
                title: row["title"]?.stringValue?.nilIfBlank ?? "Untitled task",
                due: CalendarDateParser.date(row["dueAt"]),
                completed: row["completedAt"]?.doubleValue != nil,
                linkStatus: row["linkStatus"]?.stringValue ?? "verified"
            )
        }

        plans = (json["plans"]?.arrayValue ?? []).compactMap { row in
            guard let intentID = row["intentId"]?.stringValue ?? row["_id"]?.stringValue else { return nil }
            return PlanRow(
                intentID: intentID,
                title: row["title"]?.stringValue?.nilIfBlank ?? "Plan",
                status: row["status"]?.stringValue ?? "active",
                outcome: row["outcome"]?.stringValue?.nilIfBlank,
                summary: row["summary"]?.stringValue?.nilIfBlank
            )
        }

        work = (json["work"]?.arrayValue ?? []).compactMap { row in
            guard let id = row["_id"]?.stringValue ?? row["id"]?.stringValue else { return nil }
            let rawText = row["rawText"]?.stringValue?.nilIfBlank ?? ""
            return WorkRow(
                id: id,
                title: row["title"]?.stringValue?.nilIfBlank ?? rawText.nilIfBlank ?? "Work",
                rawText: rawText,
                status: row["status"]?.stringValue ?? "captured",
                workState: row["workState"]?.stringValue ?? "active",
                agentState: row["agentState"]?.stringValue ?? "idle",
                updatedAt: CalendarDateParser.date(row["updatedAt"])
            )
        }

        projects = (json["projects"]?.arrayValue ?? []).compactMap { row in
            guard let projectID = row["projectId"]?.stringValue ?? row["_id"]?.stringValue else { return nil }
            return ProjectRow(
                projectID: projectID,
                title: row["title"]?.stringValue?.nilIfBlank ?? "Project",
                outcome: row["outcome"]?.stringValue?.nilIfBlank,
                status: row["status"]?.stringValue ?? "active",
                taskCount: Int(row["taskCount"]?.doubleValue ?? 0),
                completedTaskCount: Int(row["completedTaskCount"]?.doubleValue ?? 0)
            )
        }

        places = (json["places"]?.arrayValue ?? []).compactMap { row in
            guard let name = row["name"]?.stringValue?.nilIfBlank else { return nil }
            return PlaceRow(
                name: name,
                detail: row["detail"]?.stringValue?.nilIfBlank,
                address: row["address"]?.stringValue?.nilIfBlank,
                mapsURL: row["mapsUrl"]?.stringValue?.nilIfBlank
            )
        }

        let counts = json["counts"]
        self.counts = Counts(
            verifiedFacts: Int(counts?["facts"]?["verified"]?.doubleValue ?? Double(verifiedFacts.count)),
            candidateFacts: Int(counts?["facts"]?["candidate"]?.doubleValue ?? Double(candidateFacts.count)),
            mail: Int(counts?["mail"]?.doubleValue ?? Double(mail.count)),
            events: Int(counts?["events"]?.doubleValue ?? Double(events.count)),
            tasks: Int(counts?["tasks"]?.doubleValue ?? Double(tasks.count)),
            plans: Int(counts?["plans"]?.doubleValue ?? Double(plans.count)),
            projects: Int(counts?["projects"]?.doubleValue ?? Double(projects.count)),
            places: Int(counts?["places"]?.doubleValue ?? Double(places.count))
        )
    }

    private static func fact(_ row: JSONValue) -> Fact? {
        guard let id = row["_id"]?.stringValue ?? row["id"]?.stringValue,
              let value = row["value"]?.stringValue?.nilIfBlank else { return nil }
        return Fact(
            id: id,
            kind: row["kind"]?.stringValue?.nilIfBlank ?? "note",
            value: value,
            status: row["status"]?.stringValue ?? "candidate"
        )
    }

    static func decodeMail(_ rows: [JSONValue]) -> [MailRow] {
        rows.compactMap { row -> MailRow? in
            guard let threadID = row["providerThreadId"]?.stringValue ?? row["threadId"]?.stringValue else {
                return nil
            }
            return MailRow(
                linkID: row["linkId"]?.stringValue,
                accountID: row["accountId"]?.stringValue ?? "",
                threadID: threadID,
                subject: EmailTextNormalizer.header(row["subject"]?.stringValue).nilIfBlank ?? "(No subject)",
                sender: MailThreadSummary.addressString(row["fromAddress"] ?? row["from"]) ?? "Unknown sender",
                snippet: EmailTextNormalizer.preview(row["snippet"]?.stringValue ?? ""),
                date: CalendarDateParser.date(row["lastDate"]) ?? .distantPast,
                unread: row["unread"]?.boolValue ?? false,
                linkStatus: row["linkStatus"]?.stringValue ?? "verified",
                needsReply: row["needsReply"]?.boolValue,
                starred: row["starred"]?.boolValue
            )
        }
    }

    static func uniqueMailRows(_ rows: [MailRow]) -> [MailRow] {
        var indexByID: [String: Int] = [:]
        var unique: [MailRow] = []
        for row in rows {
            if let index = indexByID[row.id] {
                if unique[index].linkStatus != "verified", row.linkStatus == "verified" {
                    unique[index] = row
                }
            } else {
                indexByID[row.id] = unique.count
                unique.append(row)
            }
        }
        return unique
    }
}

// One durable Work item and the plan brief generated for it. This is decoded at
// the repository boundary from `work_home`; views never inspect JSONValue.
struct WorkDetail: Hashable, Codable, Sendable {
    struct Work: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let title: String
        let rawText: String
        let status: String
        let workState: String
        let agentState: String
        let planError: String?
        let updatedAt: Date?
        // Optional so cached details from older servers keep decoding.
        var horizon: WorkHorizon?
        // The shape and the data it owns. All optional for the same reason.
        // `shape` is the raw word; `resolvedShape` reads a missing one as quick.
        var shape: WorkShape?
        var listItems: [WorkListEntry]?
        var metric: WorkMetric?
        var milestones: [WorkMilestone]?
        var lastUserTouchAt: Date?

        init(
            id: String,
            title: String,
            rawText: String,
            status: String,
            workState: String,
            agentState: String,
            planError: String?,
            updatedAt: Date?,
            horizon: WorkHorizon? = nil,
            shape: WorkShape? = nil,
            listItems: [WorkListEntry]? = nil,
            metric: WorkMetric? = nil,
            milestones: [WorkMilestone]? = nil,
            lastUserTouchAt: Date? = nil
        ) {
            self.id = id
            self.title = title
            self.rawText = rawText
            self.status = status
            self.workState = workState
            self.agentState = agentState
            self.planError = planError
            self.updatedAt = updatedAt
            self.horizon = horizon
            self.shape = shape
            self.listItems = listItems
            self.metric = metric
            self.milestones = milestones
            self.lastUserTouchAt = lastUserTouchAt
        }

        var resolvedShape: WorkShape { shape ?? .default }

        var stateLabel: String {
            switch agentState {
            case "needs_input": "Needs you"
            case "researching": "Researching"
            case "applying": "Creating"
            case "error": "Needs attention"
            default: workState == "done" ? "Done" : workState.replacingOccurrences(of: "_", with: " ").capitalized
            }
        }
    }

    struct Source: Identifiable, Hashable, Codable, Sendable {
        let kind: String
        let referenceID: String
        let label: String?
        let url: String?
        var id: String { "\(kind):\(referenceID)" }
    }

    struct Action: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let kind: String
        let title: String
        let detail: String?
    }

    struct ExecutionStep: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let kind: String
        let title: String
        let detail: String?
        let url: String?
        let done: Bool
        let cardID: String?
        // The step contract, written at plan time. All optional so cached
        // snapshots from older servers keep decoding.
        let stepMode: String?
        let doneWhen: String?
        let evidenceKind: String?
        let verificationLevel: String?
        let verificationEvidenceTitle: String?
        // The step runner. The newest run of this step, and whether the user
        // may press "Handle it". Both optional so cached snapshots and older
        // servers keep decoding; a missing word reads as "no run controls".
        let run: StepRunView?
        let runnable: Bool?

        var isRunnable: Bool { runnable ?? false }

        /// The honest words for how a completed step earned its check.
        var verificationLabel: String? {
            switch verificationLevel {
            case "reported": return "Marked done"
            case "artifact": return "Noted"
            case "observed": return "Verified on the page"
            case "confirmed": return "Confirmed"
            default: return nil
            }
        }

        var isOffline: Bool {
            stepMode == "you_do_offline" || (stepMode == nil && kind == "physical")
        }

        private init(
            id: String,
            kind: String,
            title: String,
            detail: String?,
            url: String?,
            done: Bool,
            cardID: String?,
            stepMode: String?,
            doneWhen: String?,
            evidenceKind: String?,
            verificationLevel: String?,
            verificationEvidenceTitle: String?,
            run: StepRunView?,
            runnable: Bool?
        ) {
            self.id = id
            self.kind = kind
            self.title = title
            self.detail = detail
            self.url = url
            self.done = done
            self.cardID = cardID
            self.stepMode = stepMode
            self.doneWhen = doneWhen
            self.evidenceKind = evidenceKind
            self.verificationLevel = verificationLevel
            self.verificationEvidenceTitle = verificationEvidenceTitle
            self.run = run
            self.runnable = runnable
        }

        init?(json: JSONValue) {
            guard let id = json["key"]?.stringValue,
                  let title = json["title"]?.stringValue?.nilIfBlank else { return nil }
            self.id = id
            kind = json["kind"]?.stringValue ?? "task"
            self.title = title
            detail = json["detail"]?.stringValue?.nilIfBlank
            url = json["url"]?.stringValue?.nilIfBlank
            done = json["done"]?.boolValue ?? false
            cardID = json["cardId"]?.stringValue?.nilIfBlank
            stepMode = json["stepMode"]?.stringValue?.nilIfBlank
            doneWhen = json["doneWhen"]?.stringValue?.nilIfBlank
            evidenceKind = json["evidenceKind"]?.stringValue?.nilIfBlank
            verificationLevel = json["verification"]?["level"]?.stringValue?.nilIfBlank
            verificationEvidenceTitle = json["verification"]?["evidenceTitle"]?.stringValue?.nilIfBlank
            run = json["run"].flatMap { StepRunView(json: $0) }
            runnable = json["runnable"]?.boolValue
        }

        func completing() -> ExecutionStep {
            ExecutionStep(
                id: id,
                kind: kind,
                title: title,
                detail: detail,
                url: url,
                done: true,
                cardID: cardID,
                stepMode: stepMode,
                doneWhen: doneWhen,
                evidenceKind: evidenceKind,
                verificationLevel: verificationLevel ?? "reported",
                verificationEvidenceTitle: verificationEvidenceTitle,
                run: run,
                runnable: runnable
            )
        }

        /// The same step with a new run on it. The optimistic write after a
        /// run action, before the next `work_home` read settles it.
        func withRun(_ run: StepRunView?) -> ExecutionStep {
            ExecutionStep(
                id: id,
                kind: kind,
                title: title,
                detail: detail,
                url: url,
                done: done,
                cardID: cardID,
                stepMode: stepMode,
                doneWhen: doneWhen,
                evidenceKind: evidenceKind,
                verificationLevel: verificationLevel,
                verificationEvidenceTitle: verificationEvidenceTitle,
                run: run,
                runnable: runnable
            )
        }
    }

    struct Execution: Hashable, Codable, Sendable {
        let currentStep: ExecutionStep?
        let guideSteps: [ExecutionStep]
        let remainingSteps: Int
        let totalSteps: Int
        let scheduledStartAt: Date?
        let scheduledEndAt: Date?
        // The step runner: the open run of the Work (queued or running), and
        // whether the server shows run controls at all. Optional so cached
        // snapshots and older servers keep decoding.
        let activeRun: StepRunView?
        let runnerEnabled: Bool?
        /// The newest goal run of the Work (docs/albatross-goal-runs.md).
        /// Optional so cached snapshots and older servers keep decoding.
        var goalRun: StepRunView?

        var runnerIsEnabled: Bool { runnerEnabled ?? false }

        private init(
            currentStep: ExecutionStep?,
            guideSteps: [ExecutionStep],
            remainingSteps: Int,
            totalSteps: Int,
            scheduledStartAt: Date?,
            scheduledEndAt: Date?,
            activeRun: StepRunView?,
            runnerEnabled: Bool?,
            goalRun: StepRunView? = nil
        ) {
            self.currentStep = currentStep
            self.guideSteps = guideSteps
            self.remainingSteps = remainingSteps
            self.totalSteps = totalSteps
            self.scheduledStartAt = scheduledStartAt
            self.scheduledEndAt = scheduledEndAt
            self.activeRun = activeRun
            self.runnerEnabled = runnerEnabled
            self.goalRun = goalRun
        }

        init(json: JSONValue?) {
            currentStep = json?["currentStep"].flatMap(ExecutionStep.init)
            guideSteps = (json?["guideSteps"]?.arrayValue ?? []).compactMap(ExecutionStep.init)
            remainingSteps = max(0, Int(json?["remainingSteps"]?.doubleValue ?? 0))
            totalSteps = max(0, Int(json?["totalSteps"]?.doubleValue ?? 0))
            scheduledStartAt = CalendarDateParser.date(json?["scheduledStartAt"])
            scheduledEndAt = CalendarDateParser.date(json?["scheduledEndAt"])
            activeRun = json?["activeRun"].flatMap { StepRunView(json: $0) }
            runnerEnabled = json?["runner"]?["enabled"]?.boolValue
            goalRun = json?["goalRun"].flatMap { StepRunView(json: $0) }
        }

        func completing(stepID: String) -> Execution {
            let nextSteps = guideSteps.map { step in
                step.id == stepID ? step.completing() : step
            }
            return Execution(
                currentStep: nextSteps.first { !$0.done },
                guideSteps: nextSteps,
                remainingSteps: nextSteps.filter { !$0.done }.count,
                totalSteps: totalSteps,
                scheduledStartAt: scheduledStartAt,
                scheduledEndAt: scheduledEndAt,
                activeRun: activeRun,
                runnerEnabled: runnerEnabled,
                goalRun: goalRun
            )
        }

        /// The same execution with one run written on its step. An open run
        /// becomes the Work's active run; a run that ended clears it.
        func withStepRun(_ run: StepRunView) -> Execution {
            let nextSteps = guideSteps.map { step in
                step.id == run.stepKey ? step.withRun(run) : step
            }
            let nextCurrent = currentStep.map { step in
                step.id == run.stepKey ? step.withRun(run) : step
            }
            let nextActive: StepRunView?
            if run.state.isOpen {
                nextActive = run
            } else if activeRun?.id == run.id {
                nextActive = nil
            } else {
                nextActive = activeRun
            }
            return Execution(
                currentStep: nextCurrent,
                guideSteps: nextSteps,
                remainingSteps: remainingSteps,
                totalSteps: totalSteps,
                scheduledStartAt: scheduledStartAt,
                scheduledEndAt: scheduledEndAt,
                activeRun: nextActive,
                runnerEnabled: runnerEnabled,
                goalRun: run.isGoal ? run : goalRun
            )
        }
    }

    struct Plan: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let status: String
        let outcome: String?
        let summary: String?
        let artifactHTML: String?
        let document: BriefDocumentV2?
        let artifactSource: String?
        let artifactTitle: String?
        let assumptions: [String]
        let sources: [Source]
        let actions: [Action]
        let appliedStepKeys: Set<String>
    }

    struct Project: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let title: String
        let outcome: String?
        let status: String
    }

    struct Question: Identifiable, Hashable, Codable, Sendable {
        struct Option: Identifiable, Hashable, Codable, Sendable {
            let id: String
            let label: String
            let detail: String?
        }

        let id: String
        let status: String
        let prompt: String
        let reason: String?
        let options: [Option]
    }

    struct Application: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let status: String
        let operationIDs: [String]
    }

    // The outcome contract. Albatross may not say a thing is done until it has
    // written down what done means and what would settle it.
    struct Contract: Hashable, Codable, Sendable {
        struct Proof: Identifiable, Hashable, Codable, Sendable {
            let id: String
            let what: String
            let satisfiedBy: String?
            let satisfiedAt: Date?
            var isMet: Bool { satisfiedAt != nil }
        }

        let outcome: String
        let proofs: [Proof]
        let closeWhen: String

        var outstanding: [Proof] { proofs.filter { !$0.isMet } }

        var closeWhenLabel: String {
            switch closeWhen {
            case "action_succeeded": "When the action goes through"
            case "outcome_likely": "When it looks done"
            case "outcome_confirmed": "Only when something confirms it"
            default: "Never without asking me"
            }
        }

        var statusLine: String {
            if proofs.isEmpty { return "Nothing named yet that would settle this." }
            let left = outstanding.count
            if left == 0 { return "Everything this needs has been settled." }
            // The singular is checked before the nothing-yet sentence, or one
            // outstanding condition reads as "any of the 1 things this needs".
            if left == 1 {
                return proofs.count == 1
                    ? "Nothing has settled this yet."
                    : "One thing left to settle this."
            }
            if left == proofs.count { return "Nothing has settled any of the \(proofs.count) things this needs." }
            return "\(left) things left to settle this."
        }
    }

    // One piece of proof, and what it is claimed to prove.
    struct Evidence: Identifiable, Hashable, Codable, Sendable {
        let id: String
        let title: String
        let summary: String?
        let claim: String?
        let limits: String?
        let url: String?
        let sourceKind: String
        let occurredAt: Date?
        let trust: String

        var isRejected: Bool { trust == "rejected" }
        var isConfirmed: Bool { trust == "confirmed" }

        var sourceLabel: String {
            switch sourceKind {
            case "mail_thread": "An email"
            case "calendar_event": "A calendar event"
            case "question_answer": "Your answer"
            case "manual": "You"
            default: "A connected service"
            }
        }
    }

    let work: Work
    let plan: Plan?
    let project: Project?
    let questions: [Question]
    let application: Application?
    let execution: Execution
    let contract: Contract?
    let evidence: [Evidence]
    // Shape-owned data for the detail body. Entries are newest first.
    let metricEntries: [WorkMetricEntry]
    let metricSummary: WorkMetricSummary?
    // Goal runs (docs/albatross-goal-runs.md): the Work has no step plan, and
    // the newest run's checklist. Both optional so cached details and older
    // servers keep decoding.
    var goalRuns: Bool?
    var checklist: [ChecklistItem]?

    private enum CodingKeys: String, CodingKey {
        case work, plan, project, questions, application, execution, contract, evidence
        case metricEntries, metricSummary, goalRuns, checklist
    }

    private init(
        work: Work,
        plan: Plan?,
        project: Project?,
        questions: [Question],
        application: Application?,
        execution: Execution,
        contract: Contract?,
        evidence: [Evidence],
        metricEntries: [WorkMetricEntry],
        metricSummary: WorkMetricSummary?,
        goalRuns: Bool? = nil,
        checklist: [ChecklistItem]? = nil
    ) {
        self.work = work
        self.plan = plan
        self.project = project
        self.questions = questions
        self.application = application
        self.execution = execution
        self.contract = contract
        self.evidence = evidence
        self.metricEntries = metricEntries
        self.metricSummary = metricSummary
        self.goalRuns = goalRuns
        self.checklist = checklist
    }

    /// The server says the Work works as one goal, with no step plan.
    var isGoalWork: Bool { goalRuns ?? false }

    private func copy(
        work: Work? = nil,
        execution: Execution? = nil,
        metricEntries: [WorkMetricEntry]? = nil,
        metricSummary: WorkMetricSummary?? = nil
    ) -> WorkDetail {
        WorkDetail(
            work: work ?? self.work,
            plan: plan,
            project: project,
            questions: questions,
            application: application,
            execution: execution ?? self.execution,
            contract: contract,
            evidence: evidence,
            metricEntries: metricEntries ?? self.metricEntries,
            metricSummary: metricSummary ?? self.metricSummary,
            goalRuns: goalRuns,
            checklist: checklist
        )
    }

    func completing(stepID: String) -> WorkDetail {
        copy(execution: execution.completing(stepID: stepID))
    }

    /// The same detail with one run written on its step. The optimistic write
    /// after "Handle it", "Stop", or "Dismiss", before the server confirms.
    func withStepRun(_ run: StepRunView) -> WorkDetail {
        copy(execution: execution.withStepRun(run))
    }

    /// The same detail with a new horizon. The optimistic write while the
    /// server confirms.
    func withHorizon(_ horizon: WorkHorizon?) -> WorkDetail {
        var nextWork = work
        nextWork.horizon = horizon
        return copy(work: nextWork)
    }

    /// The same detail with a new shape. The body routes on it at once.
    func withShape(_ shape: WorkShape) -> WorkDetail {
        var nextWork = work
        nextWork.shape = shape
        return copy(work: nextWork)
    }

    func withListItems(_ items: [WorkListEntry]) -> WorkDetail {
        var nextWork = work
        nextWork.listItems = items
        return copy(work: nextWork)
    }

    func withMilestones(_ milestones: [WorkMilestone]) -> WorkDetail {
        var nextWork = work
        nextWork.milestones = milestones
        return copy(work: nextWork)
    }

    /// The same detail with one more log. Entries stay newest first and the
    /// summary is recomputed on device, so the number ticks before the
    /// server answers.
    func appendingMetricEntry(_ entry: WorkMetricEntry, now: Date) -> WorkDetail {
        let entries = (metricEntries + [entry]).sorted { $0.at > $1.at }
        return copy(metricEntries: entries, metricSummary: .some(PracticeReview.summary(entries, now: now)))
    }

    // Snapshots written before guided execution carry no `execution` key.
    // Keep the in-memory model non-optional while decoding that older cache.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        work = try container.decode(Work.self, forKey: .work)
        plan = try container.decodeIfPresent(Plan.self, forKey: .plan)
        project = try container.decodeIfPresent(Project.self, forKey: .project)
        questions = try container.decodeIfPresent([Question].self, forKey: .questions) ?? []
        application = try container.decodeIfPresent(Application.self, forKey: .application)
        execution = try container.decodeIfPresent(Execution.self, forKey: .execution) ?? Execution(json: nil)
        contract = try container.decodeIfPresent(Contract.self, forKey: .contract)
        evidence = try container.decodeIfPresent([Evidence].self, forKey: .evidence) ?? []
        metricEntries = try container.decodeIfPresent([WorkMetricEntry].self, forKey: .metricEntries) ?? []
        metricSummary = try container.decodeIfPresent(WorkMetricSummary.self, forKey: .metricSummary)
        goalRuns = try container.decodeIfPresent(Bool.self, forKey: .goalRuns)
        checklist = try container.decodeIfPresent([ChecklistItem].self, forKey: .checklist)
    }

    /// Where the outcome stands. This is a state, not a sentence: the views test
    /// it to decide colour, weight and whether the contract may close, so a copy
    /// edit must not be able to change behaviour without the compiler noticing.
    enum ProofStanding: String, Sendable {
        case none, seen, likely, confirmed
        case nothingYet, partly, waitingOnYou

        var label: String {
            switch self {
            case .none: "No proof yet"
            case .seen: "Something happened"
            case .likely: "Looks done"
            case .confirmed: "Confirmed done"
            case .nothingYet: "Nothing has settled this yet"
            case .partly: "Partly settled"
            case .waitingOnYou: "Settled — waiting on you"
            }
        }

        /// The only standing that lets Albatross call an outcome done.
        var isConfirmed: Bool { self == .confirmed }
    }

    /// What the outcome as a whole stands at. A single confirmed receipt is not
    /// a confirmed outcome while contract conditions remain outstanding — the
    /// same clamp the web applies, so the two clients cannot disagree.
    var proofStanding: ProofStanding {
        // The strongest thing the proof supports. Rejected proof proves nothing,
        // so it never raises the level — it only stops a claim from standing.
        var level = "none"
        for row in evidence {
            if row.trust == "confirmed" { level = "confirmed"; break }
            if row.trust == "inferred" { level = "likely" }
            else if row.trust == "observed" && level == "none" { level = "seen" }
        }
        if let contract, !contract.proofs.isEmpty {
            if !contract.outstanding.isEmpty {
                return level == "none" ? .nothingYet : .partly
            }
            if contract.closeWhen == "never_automatically" { return .waitingOnYou }
        }
        switch level {
        case "confirmed": return .confirmed
        case "likely": return .likely
        case "seen": return .seen
        default: return .none
        }
    }

    init?(json: JSONValue) {
        guard let workID = json["work"]?["_id"]?.stringValue ?? json["work"]?["id"]?.stringValue else {
            return nil
        }
        let workJSON = json["work"]
        let rawText = workJSON?["rawText"]?.stringValue?.nilIfBlank ?? ""
        work = Work(
            id: workID,
            title: workJSON?["title"]?.stringValue?.nilIfBlank ?? rawText.nilIfBlank ?? "Work",
            rawText: rawText,
            status: workJSON?["status"]?.stringValue ?? "captured",
            workState: workJSON?["workState"]?.stringValue ?? "active",
            agentState: workJSON?["agentState"]?.stringValue ?? "idle",
            planError: workJSON?["planError"]?.stringValue?.nilIfBlank,
            updatedAt: CalendarDateParser.date(workJSON?["updatedAt"]),
            horizon: WorkHorizon(json: workJSON?["horizon"]),
            shape: workJSON?["shape"]?.stringValue.flatMap(WorkShape.init(rawValue:)),
            listItems: workJSON?["listItems"]?.arrayValue.map { $0.compactMap(WorkListEntry.init) },
            metric: WorkMetric(json: workJSON?["metric"]),
            milestones: workJSON?["milestones"]?.arrayValue.map { $0.compactMap(WorkMilestone.init) },
            lastUserTouchAt: CalendarDateParser.date(workJSON?["lastUserTouchAt"])
        )
        execution = Execution(json: json["execution"])
        metricEntries = (json["metricEntries"]?.arrayValue ?? [])
            .compactMap(WorkMetricEntry.init)
            .sorted { $0.at > $1.at }
        metricSummary = WorkMetricSummary(json: json["metricSummary"])
        goalRuns = json["goalRuns"]?.boolValue
        checklist = json["checklist"]?.arrayValue.map { $0.compactMap(ChecklistItem.init(json:)) }

        if let planJSON = json["plan"], planJSON.objectValue != nil,
           let planID = planJSON["_id"]?.stringValue ?? planJSON["id"]?.stringValue {
            let document: BriefDocumentV2?
            if let documentJSON = planJSON["document"],
               let data = try? JSONEncoder().encode(documentJSON) {
                document = BriefDocumentV2.decode(data)
            } else {
                document = nil
            }
            let digital = (planJSON["digitalActions"]?.arrayValue ?? []).compactMap { row -> Action? in
                guard let title = row["title"]?.stringValue?.nilIfBlank else { return nil }
                let key = row["key"]?.stringValue ?? row["actionKey"]?.stringValue ?? title
                return Action(id: key, kind: row["kind"]?.stringValue ?? "action", title: title, detail: nil)
            }
            let physical = (planJSON["physicalActions"]?.arrayValue ?? []).compactMap { row -> Action? in
                guard let title = row["title"]?.stringValue?.nilIfBlank else { return nil }
                return Action(
                    id: "physical:\(title)",
                    kind: "physical",
                    title: title,
                    detail: row["detail"]?.stringValue?.nilIfBlank
                )
            }
            plan = Plan(
                id: planID,
                status: planJSON["status"]?.stringValue ?? "draft",
                outcome: planJSON["outcome"]?.stringValue?.nilIfBlank,
                summary: planJSON["summary"]?.stringValue?.nilIfBlank,
                artifactHTML: planJSON["artifactHtml"]?.stringValue?.nilIfBlank,
                document: document,
                artifactSource: planJSON["artifactSource"]?.stringValue?.nilIfBlank,
                artifactTitle: planJSON["artifactTitle"]?.stringValue?.nilIfBlank,
                assumptions: (planJSON["assumptions"]?.arrayValue ?? []).compactMap { $0.stringValue?.nilIfBlank },
                sources: (planJSON["sourceRefs"]?.arrayValue ?? []).compactMap { row in
                    guard let referenceID = row["id"]?.stringValue else { return nil }
                    return Source(
                        kind: row["kind"]?.stringValue ?? "source",
                        referenceID: referenceID,
                        label: row["label"]?.stringValue?.nilIfBlank,
                        url: row["url"]?.stringValue?.nilIfBlank
                    )
                },
                actions: digital + physical,
                appliedStepKeys: Set((planJSON["appliedSteps"]?.arrayValue ?? []).compactMap { $0["stepKey"]?.stringValue })
            )
        } else {
            plan = nil
        }

        if let projectJSON = json["project"], projectJSON.objectValue != nil,
           let projectID = projectJSON["_id"]?.stringValue ?? projectJSON["id"]?.stringValue {
            project = Project(
                id: projectID,
                title: projectJSON["title"]?.stringValue?.nilIfBlank ?? "Project",
                outcome: projectJSON["outcome"]?.stringValue?.nilIfBlank,
                status: projectJSON["status"]?.stringValue ?? "active"
            )
        } else {
            project = nil
        }

        if let contractJSON = json["contract"], contractJSON.objectValue != nil,
           let outcome = contractJSON["outcome"]?.stringValue?.nilIfBlank {
            contract = Contract(
                outcome: outcome,
                // A condition that will not parse is still a condition. Dropping
                // it would shrink the contract, and a contract with every
                // remaining condition met reads as "Confirmed done" — the exact
                // lie the contract exists to prevent. It is kept, named plainly,
                // and left outstanding.
                proofs: (contractJSON["proofs"]?.arrayValue ?? []).enumerated().map { index, row in
                    let id = row["id"]?.stringValue?.nilIfBlank
                    let what = row["what"]?.stringValue?.nilIfBlank
                    guard let id, let what else {
                        return Contract.Proof(
                            id: id ?? "unreadable_\(index)",
                            what: what ?? "Something Albatross could not read",
                            satisfiedBy: nil,
                            satisfiedAt: nil
                        )
                    }
                    return Contract.Proof(
                        id: id,
                        what: what,
                        satisfiedBy: row["satisfiedBy"]?.stringValue?.nilIfBlank,
                        satisfiedAt: CalendarDateParser.date(row["satisfiedAt"])
                    )
                },
                closeWhen: contractJSON["closeWhen"]?.stringValue ?? "outcome_confirmed"
            )
        } else {
            contract = nil
        }

        evidence = (json["evidence"]?.arrayValue ?? []).compactMap { row in
            guard let id = row["_id"]?.stringValue ?? row["id"]?.stringValue,
                  let title = row["title"]?.stringValue?.nilIfBlank else { return nil }
            return Evidence(
                id: id,
                title: title,
                summary: row["summary"]?.stringValue?.nilIfBlank,
                claim: row["claim"]?.stringValue?.nilIfBlank,
                limits: row["limits"]?.stringValue?.nilIfBlank,
                url: row["url"]?.stringValue?.nilIfBlank,
                sourceKind: row["sourceKind"]?.stringValue ?? "manual",
                occurredAt: CalendarDateParser.date(row["occurredAt"]),
                trust: row["trust"]?.stringValue ?? "observed"
            )
        }

        questions = (json["questions"]?.arrayValue ?? []).compactMap { row in
            guard let id = row["_id"]?.stringValue ?? row["id"]?.stringValue,
                  let prompt = row["prompt"]?.stringValue?.nilIfBlank else { return nil }
            return Question(
                id: id,
                status: row["status"]?.stringValue ?? "pending",
                prompt: prompt,
                reason: row["reason"]?.stringValue?.nilIfBlank,
                options: (row["options"]?.arrayValue ?? []).compactMap { option in
                    guard let optionID = option["id"]?.stringValue,
                          let label = option["label"]?.stringValue?.nilIfBlank
                            ?? option["title"]?.stringValue?.nilIfBlank else { return nil }
                    return Question.Option(
                        id: optionID,
                        label: label,
                        detail: option["description"]?.stringValue?.nilIfBlank
                            ?? option["detail"]?.stringValue?.nilIfBlank
                    )
                }
            )
        }

        if let applicationJSON = json["application"], applicationJSON.objectValue != nil,
           let applicationID = applicationJSON["_id"]?.stringValue ?? applicationJSON["id"]?.stringValue {
            application = Application(
                id: applicationID,
                status: applicationJSON["status"]?.stringValue ?? "pending",
                operationIDs: (applicationJSON["operationIds"]?.arrayValue ?? []).compactMap(\.stringValue)
            )
        } else {
            application = nil
        }
    }
}

struct ApprovalSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let detail: String
    /// What goes out and to whom, as the queue wrote it. Older rows have none.
    let queueDetail: String?
    let status: String

    /// The line under the title: the queue's words, else the older fallback.
    var line: String { queueDetail ?? detail }

    init?(json: JSONValue) {
        guard let id = json["_id"]?.stringValue ?? json["id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue
            ?? json["toolName"]?.stringValue
            ?? "Review action"
        detail = json["summary"]?.stringValue
            ?? json["description"]?.stringValue
            ?? "Albatross needs your approval before continuing."
        queueDetail = json["detail"]?.stringValue?.nilIfBlank
        status = json["status"]?.stringValue ?? "pending"
    }
}

struct PendingWorkQuestionSummary: Identifiable, Hashable, Sendable {
    let question: WorkDetail.Question
    let workID: String?
    let workTitle: String
    var id: String { question.id }

    init?(json: JSONValue) {
        let row = json["question"]
        guard let id = row?["_id"]?.stringValue ?? row?["id"]?.stringValue,
              let prompt = row?["prompt"]?.stringValue?.nilIfBlank else { return nil }
        question = WorkDetail.Question(
            id: id,
            status: row?["status"]?.stringValue ?? "pending",
            prompt: prompt,
            reason: row?["reason"]?.stringValue?.nilIfBlank,
            options: (row?["options"]?.arrayValue ?? []).compactMap { option in
                guard let optionID = option["id"]?.stringValue,
                      let label = option["label"]?.stringValue?.nilIfBlank else { return nil }
                return WorkDetail.Question.Option(
                    id: optionID,
                    label: label,
                    detail: option["description"]?.stringValue?.nilIfBlank
                )
            }
        )
        workID = json["work"]?["_id"]?.stringValue
        workTitle = json["work"]?["title"]?.stringValue?.nilIfBlank
            ?? json["project"]?["title"]?.stringValue?.nilIfBlank
            ?? "Albatross"
    }
}

struct SuggestionSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let sender: String
    let kind: String
    let accountID: String?
    let threadID: String?
    let start: Date?

    init?(json: JSONValue) {
        guard let id = json["_id"]?.stringValue ?? json["id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue?.nilIfBlank ?? "Calendar suggestion"
        sender = json["payload"]?["from"]?.stringValue?.nilIfBlank ?? "From your mail"
        kind = json["kind"]?.stringValue ?? "event"
        accountID = json["provenance"]?["accountId"]?.stringValue
        threadID = json["provenance"]?["threadId"]?.stringValue
        if var timestamp = json["payload"]?["event"]?["startAt"]?.doubleValue {
            if timestamp > 10_000_000_000 { timestamp /= 1_000 }
            start = Date(timeIntervalSince1970: timestamp)
        } else {
            start = nil
        }
    }
}

struct CheckinCandidateSummary: Identifiable, Hashable, Codable, Sendable {
    let kind: String
    let sourceID: String
    let title: String
    let suggestedState: String?

    var id: String { "\(kind):\(sourceID)" }

    init?(json: JSONValue) {
        guard let kind = json["kind"]?.stringValue,
              let sourceID = json["id"]?.stringValue,
              let title = json["title"]?.stringValue else { return nil }
        self.kind = kind
        self.sourceID = sourceID
        self.title = title
        suggestedState = json["suggestedState"]?.stringValue
    }
}

struct CheckinSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let localDate: String
    let status: String
    let candidates: [CheckinCandidateSummary]
    let reflectionText: String?
    let tomorrowIntentText: String?
    let reflectionReconcileStatus: String?
    let tomorrowPlanStatus: String?

    init?(json: JSONValue) {
        guard let id = json["_id"]?.stringValue ?? json["id"]?.stringValue else { return nil }
        self.id = id
        localDate = json["localDate"]?.stringValue ?? "Today"
        status = json["status"]?.stringValue ?? "open"
        candidates = (json["candidateItems"]?.arrayValue ?? []).compactMap(CheckinCandidateSummary.init)
        reflectionText = json["responseText"]?.stringValue?.nilIfBlank
        tomorrowIntentText = json["tomorrowIntentText"]?.stringValue?.nilIfBlank
        reflectionReconcileStatus = json["reflectionReconcileStatus"]?.stringValue?.nilIfBlank
        tomorrowPlanStatus = json["tomorrowPlanStatus"]?.stringValue?.nilIfBlank
    }
}

// A server-paged mail list: one account, one category or label, or both
// (audit NAT-2, 2026-09-26). The unified scope is the plain inbox.
struct MailListScope: Hashable, Sendable {
    let accountID: String?
    let category: String?

    static let unified = MailListScope(accountID: nil, category: nil)

    var isUnified: Bool { accountID == nil && category == nil }
    var key: String { "\(accountID ?? "*")/\(category ?? "*")" }
}

struct MailScopeCursor: Hashable, Sendable {
    let cursor: String?
    let hasMore: Bool
}

// A custom label the user shows as a mail view (NAT-4). Its threads are
// queried with `category=custom:<id>`.
struct MailLabelSummary: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let name: String

    var rawCategory: String { "custom:\(id)" }

    /// Enabled labels marked "Show in sidebar", from `list_smart_labels`.
    static func sidebarLabels(from result: JSONValue) -> [MailLabelSummary] {
        (result["custom"]?.arrayValue ?? []).compactMap { row in
            guard let id = row["_id"]?.stringValue?.nilIfBlank,
                  let name = row["name"]?.stringValue?.nilIfBlank,
                  row["enabled"]?.boolValue != false,
                  row["sidebarVisible"]?.boolValue != false else { return nil }
            return MailLabelSummary(id: id, name: name)
        }
    }
}
