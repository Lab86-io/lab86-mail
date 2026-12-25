import Foundation

/// What a gated call sends out, read from the call itself. The server writes
/// the approval card (`approvalSummary` in lib/ai/approval.ts). A run can stop
/// before that text arrives, and an old conversation can miss it. Then the card
/// still names each person, file, time, and word, with the server's labels.
struct ApprovalFacts: Equatable, Sendable {
    typealias Row = AssistantInlineApproval.Metadata

    var description: String?
    var rows: [Row] = []
    var message: String?
    /// The call has people that this card cannot read, so a yes would be blind.
    var hidesPeople = false

    static let hiddenPeopleNote =
        "The people of this event do not show here, so you cannot approve it yet. Cancel, and ask Albatross who gets it."

    init(toolName: String, input: JSONValue, timeZone: TimeZone = .current) {
        func text(_ key: String) -> String? {
            input[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfBlank
        }
        func add(_ label: String, _ value: String?) {
            if let value { rows.append(Row(label: label, value: value)) }
        }
        func when(_ key: String) -> String? { Self.when(input[key], timeZone: timeZone) }

        switch toolName {
        case "schedule_send":
            add("To", text("to"))
            add("Cc", text("cc"))
            add("Bcc", text("bcc"))
            add("Subject", text("subject"))
            add("Send at", when("scheduledFor"))
            add("From", text("from") ?? text("account"))
            rows += Self.outgoingParts(input: input, named: [])
            message = AssistantInlineApproval.plainMessage(toolName: toolName, input: input)
        case "calendar_create_event", "calendar_update_event":
            let isNew = toolName == "calendar_create_event"
            let notifies = input["notifyParticipants"]?.boolValue == true
            description = isNew
                ? "This creates the event and emails an invitation to each attendee."
                : notifies ? "Each attendee gets an email about the change." : nil
            add("Event", isNew ? text("title") : text("matchTitle") ?? text("title"))
            if !isNew, let old = text("matchTitle"), text("title") != old { add("New title", text("title")) }
            add("Starts", when("startIso"))
            add("Ends", when("endIso"))
            add("Repeats", Self.repeats(input))
            add("Where", input["location"]?.stringValue == "" ? "No place" : text("location"))
            if text("conferencing") == "google_meet" { add("Video call", "Google Meet") }
            let people = Self.people(input["attendees"])
            add("Invitees", people?.joined(separator: ", ").nilIfBlank)
            hidesPeople = people == nil
            if isNew { add("Calendar", text("account")) }
            message = text("description")
        case "calendar_delete_event", "calendar_delete_recurring_series":
            let series = toolName == "calendar_delete_recurring_series" || input["deleteSeries"]?.boolValue == true
            description = series
                ? "This deletes every event in the series and emails a cancellation to each attendee."
                : "This deletes the event and emails a cancellation to each attendee."
            add("Event", text("title") ?? text("matchTitle"))
        case "calendar_rsvp_event":
            description = "The organizer gets your answer by email."
            add("Answer", text("status").map { $0.prefix(1).uppercased() + $0.dropFirst() })
            add("Calendar", text("account"))
        default:
            break
        }
    }

    /// The parts of a scheduled mail that its words do not show. The server
    /// names them; an older answer does not, and then the call itself does.
    static func outgoingParts(input: JSONValue, named: [Row]) -> [Row] {
        func isNamed(_ label: String) -> Bool { named.contains { $0.label == label } }
        var parts: [Row] = []
        let files = input["attachments"]?.arrayValue ?? []
        if !files.isEmpty, !isNamed("Files") {
            let names = files.compactMap { ($0["name"] ?? $0["url"])?.stringValue?.nilIfBlank }
            parts.append(Row(
                label: "Files",
                value: names.count == files.count ? names.joined(separator: ", ") : "\(files.count)"
            ))
        }
        if !isNamed("Signature") {
            let isLeftOff = input["includeSignature"]?.boolValue == false
            parts.append(Row(label: "Signature", value: isLeftOff ? "Left off" : "Added below, if this mailbox has one"))
        }
        return parts
    }

    /// Each invited person, or nil when one of them cannot be read. The server
    /// also runs a list that comes as JSON text.
    static func people(_ value: JSONValue?) -> [String]? {
        guard let value else { return [] }
        switch value {
        case .null:
            return []
        case .string(let raw):
            guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
            guard let list = try? JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8)), list.arrayValue != nil else { return nil }
            return people(list)
        case .array(let entries):
            let names = entries.map { entry -> String? in
                let email = (entry["email"]?.stringValue ?? entry.stringValue)?.nilIfBlank
                let name = entry["name"]?.stringValue?.nilIfBlank
                guard let email else { return name }
                return name.map { "\($0) <\(email)>" } ?? email
            }
            return names.contains(nil) ? nil : names.compactMap(\.self)
        default:
            return nil
        }
    }

    /// A time with a zone shows in the person's zone. A time without one is the
    /// person's own clock time already, so it shows as the call has it.
    static func when(_ value: JSONValue?, timeZone: TimeZone) -> String? {
        if let raw = value?.stringValue {
            let raw = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !raw.isEmpty else { return nil }
            guard raw.range(of: #"(?:Z|[+-]\d{2}:?\d{2})$"#, options: .regularExpression) != nil else {
                return String(raw.replacingOccurrences(of: "T", with: " ").prefix(16))
            }
        }
        guard let date = CalendarDateParser.date(value) else { return value?.stringValue?.nilIfBlank }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened)
        style.timeZone = timeZone
        return date.formatted(style)
    }

    private static func repeats(_ input: JSONValue) -> String? {
        if input["clearRecurrence"]?.boolValue == true { return "Never" }
        let units = ["DAILY": "Every day", "WEEKLY": "Every week", "MONTHLY": "Every month", "YEARLY": "Every year"]
        let rules = (input["recurrence"]?.arrayValue ?? []).compactMap { $0.stringValue?.nilIfBlank }.map { rule in
            // The words say all of a plain rule. Another rule shows as it is.
            let plain = rule.uppercased().replacingOccurrences(of: "RRULE:", with: "")
            return plain.hasPrefix("FREQ=") ? units[String(plain.dropFirst(5))] ?? rule : rule
        }
        return rules.joined(separator: ", ").nilIfBlank
    }
}
