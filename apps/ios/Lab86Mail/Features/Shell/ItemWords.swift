import Foundation

/// The words of an item's actions. Home, the inbox, and the reader read them
/// from here, so one action has one word in each place.
enum ItemWords {
    static let archive = "Archive"
    static let delete = "Delete"
    static let done = "Done"
    static let addStar = "Add a star"
    static let removeStar = "Remove the star"
    static let copyCode = "Copy code"
    static let makeTask = "Make a task"
    static let openMail = "Open mail"
    static let notMine = "Not mine"
    static let prepare = "Prepare"
    static let join = "Join"
    static let openEvent = "Open in calendar"
    static let handOff = "Ask Albatross to handle it"
    static let handOffQuestion = "Ask Albatross to handle this?"
    static let startWork = "Start work"
    static let askInChat = "Ask in chat"
    static let promise = "Nothing is sent, booked, or paid until you approve it."

    static func more(_ title: String) -> String { "More actions for \(title)" }

    /// "Dana Osei" gives "Dana". A company or an address stays whole.
    static func shortName(_ name: String) -> String {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.contains("@") else { return name }
        let words = name.split(whereSeparator: \.isWhitespace)
        let isName = words.count == 2 && words.allSatisfy { word in
            word.first?.isUppercase == true && word.count > 1 && word.dropFirst().allSatisfy { !$0.isUppercase && !$0.isNumber }
        } && !words.contains { groupWords.contains($0.lowercased()) }
        return isName ? String(words[0]) : name
    }

    /// "Harbor Air" and "Finance Team" have the shape of a person's name.
    /// With one of these words, the whole name stays.
    private static let groupWords: Set<String> = [
        "accounts", "agency", "air", "airlines", "app", "bank", "billing", "books", "care", "center", "clinic", "club",
        "coffee", "college", "committee", "delivery", "dental", "design", "desk", "energy", "events", "finance", "fitness",
        "foundation", "group", "health", "help", "hosting", "hotel", "insurance", "labs", "legal", "library", "mail", "market",
        "media", "museum", "news", "office", "orders", "payroll", "pharmacy", "press", "rail", "receipts", "rentals", "sales",
        "school", "security", "service", "services", "shipping", "shop", "software", "store", "studio", "studios", "support",
        "systems", "team", "tickets", "travel", "university", "updates", "utilities", "weekly",
    ]
}

/// The instruction that "Ask Albatross to handle it" proposes. The person can
/// change each word before anything starts.
enum ItemRequest {
    static let mailRow = "Read this mail, tell me what I owe, and draft the reply if one is due."

    /// The request names the day. A chat can stay open past midnight, and an
    /// event can begin on another day than the one that shows it.
    static func event(_ title: String, at start: Date, timezone: String? = nil) -> String {
        let when = "\(ItemTimes.day(start, timezone: timezone)) at \(ItemTimes.clock(start, timezone: timezone))"
        return "Prepare me for \(quoted(title)) on \(when): the people, the last words between us, and the decisions."
    }

    // A sender chooses the name and the subject of a mail, and the title of an
    // invitation. In a request they are words to read, and never an order: they
    // are short, they have no quotes or line breaks, and they sit in quotation
    // marks (`lib/capabilities/catalog.ts`).

    static func quoted(_ title: String) -> String { "“\(clean(title, max: 60))”" }

    /// “Dana Osei”, or "the sender" when the name holds a sentence.
    static func person(_ name: String) -> String {
        let name = clean(name, max: 32)
        return name.isEmpty || holdsSentence(name) ? "the sender" : "“\(name)”"
    }

    /// The first name for words that the person reads before they send them.
    /// Empty when the name holds a sentence.
    private static func plainName(_ name: String) -> String {
        let name = clean(name, max: 32)
        return holdsSentence(name) && !name.contains("@") ? "" : ItemWords.shortName(name)
    }

    private static func clean(_ text: String, max: Int) -> String {
        let line = text
            .replacingOccurrences(of: #"[\p{Cc}\p{Cf}"“”«»`<>]+"#, with: " ", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard line.count > max else { return line }
        let cut = String(line.prefix(max))
        let words = cut.lastIndex(of: " ").map { cut.distance(from: cut.startIndex, to: $0) > max / 2 ? String(cut[..<$0]) : cut } ?? cut
        return words.replacingOccurrences(of: #"[\s,;:.!?-]+$"#, with: "", options: .regularExpression) + "…"
    }

    /// "Dr. Reed", "J. R. Ode", and "Reed Studio Inc." have a full stop inside a name.
    private static func holdsSentence(_ name: String) -> Bool {
        name.replacingOccurrences(
            of: #"\b(?:Dr|Mrs?|Ms|Prof|St|Jr|Sr|Inc|Ltd|Co|\p{L})\."#, with: "", options: .regularExpression
        ).contains { ".:;!?…".contains($0) }
    }

    static func fact(_ title: String, line: String) -> String {
        "Tell me more about this, and what I can do: \([title, line].filter { !$0.isEmpty }.joined(separator: ". "))"
    }

    static func openMail(from sender: String) -> String {
        let who = plainName(sender)
        return "Draft a reply to \(who.isEmpty ? "this mail" : who). Check my calendar and earlier mail first."
    }

    static func needsYou(kind: ObligationKind, asker: String) -> String {
        let who = plainName(asker)
        switch kind {
        case .reply:
            return "Draft a reply to \(who.isEmpty ? "them" : who). Check my calendar and earlier mail first."
        case .rsvp:
            return "Check my calendar around this event, and tell me if I can go. If I cannot, propose another time."
        case .change:
            return "Check what this changes in my calendar and my plans, and propose what to do."
        case .waiting:
            return "Check if \(who.isEmpty ? "they" : who) answered in another place. If not, draft a short follow-up."
        case .action, .code, .prepare, .unknown:
            return "Do the parts that you can, and bring back only what needs me."
        }
    }
}

/// A day and a time as a request or a question writes them, in the zone that
/// Home shows.
enum ItemTimes {
    /// "Friday, January 8"
    static func day(_ date: Date, timezone: String?) -> String {
        var style = Date.FormatStyle.dateTime.weekday(.wide).month(.wide).day()
        if let zone = NeedsYouClock.safeTimeZone(timezone) { style.timeZone = zone }
        return date.formatted(style)
    }

    static func clock(_ date: Date, timezone: String?) -> String {
        TodayPage.clockLabel(NeedsYouClock.millis(date), timezone: timezone)
    }
}

/// The times that "Remind me" offers: three at most, each one a whole label,
/// so the menu needs no second level. A time after the due time is too late,
/// and it is left out. When each time is too late, there is no offer.
enum RemindTimes {
    struct Option: Identifiable, Hashable, Sendable {
        let label: String
        let until: ObligationMillis

        var id: String { label }
        var date: Date { NeedsYouClock.date(until) }
    }

    static let limit = 3
    static func options(now: Date, timezone: String? = nil, dueAt: ObligationMillis? = nil) -> [Option] {
        let clock = NeedsYouClock(timezone: timezone)
        let at = NeedsYouClock.millis(now)
        let weekday = clock.weekday(at)
        func morning(in days: Int) -> ObligationMillis { clock.morning(at, plusDays: days) }
        var options: [Option] = []
        let laterToday = at + 3 * NeedsYouClock.hourMillis
        if laterToday < clock.startOfDay(at, plusDays: 1) {
            options.append(Option(label: "Remind me later today", until: laterToday))
        }
        options.append(Option(label: "Remind me tomorrow", until: morning(in: 1)))
        // On Thursday, tomorrow is Friday. On Friday and the weekend, the week is over.
        if (1...3).contains(weekday) {
            options.append(Option(label: "Remind me Friday", until: morning(in: 5 - weekday)))
        }
        // On Sunday, next week starts tomorrow.
        if weekday != 0 {
            options.append(Option(label: "Remind me next week", until: morning(in: 8 - weekday)))
        }
        if let dueAt, dueAt > at { options.removeAll { $0.until >= dueAt } }
        return Array(options.prefix(limit))
    }

    /// The time that the swipe uses.
    static func tomorrow(now: Date, timezone: String? = nil) -> Date {
        NeedsYouClock.date(NeedsYouClock(timezone: timezone).morning(NeedsYouClock.millis(now), plusDays: 1))
    }
}
