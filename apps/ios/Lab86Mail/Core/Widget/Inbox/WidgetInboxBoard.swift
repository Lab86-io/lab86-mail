import Foundation

/// What one widget draws at one moment. `boards(...)` makes the whole timeline
/// from the last read, the button presses, and the clock, and does no input or
/// output, so tests can check each rule.
struct WidgetInboxBoard: Equatable, Sendable {
    enum Status: Equatable, Sendable {
        case items
        /// The read is good, and nothing needs the person.
        case clear
        /// No token. The person opens the app once.
        case signIn
        /// The chosen account or Area is gone.
        case gone
        /// The first read failed, so there is nothing to show yet.
        case unreachable
    }

    struct Item: Equatable, Identifiable, Sendable {
        enum Phase: Equatable, Sendable {
            case open
            /// The button was pressed. Undo shows until the window ends.
            case closed
            /// The Undo ended and the server did not answer yet, so nothing is done.
            case waiting
            /// The server refused the change, so the row is back.
            case refused
        }

        var row: WidgetInboxRow
        var phase: Phase = .open
        var id: String { row.id }

        /// Why a row that the person closed is still here.
        var note: String? {
            switch phase {
            case .open, .closed: nil
            case .waiting: "Not sent yet"
            case .refused: row.action == .archive ? "Not archived" : "Not done"
            }
        }

        /// The result has the word of the button: "Done" or "Archive".
        var closedWord: String { row.action == .archive ? "Archived" : "Done" }
    }

    var date: Date
    var scope: WidgetInboxScope
    var title: String
    var status: Status
    var items: [Item] = []
    var count = 0
    var more = false
    /// Account names by id. Empty when there is one account, or when the widget shows one.
    var accountNames: [String: String] = [:]
    var readAt: Date?
    var palette = WidgetPalette()

    /// Old rows say so. The widget reads about each half hour, so this is a real gap.
    static let staleAfter: TimeInterval = 2 * 60 * 60

    var isStale: Bool { readAt.map { date.timeIntervalSince($0) >= Self.staleAfter } ?? false }
    /// "8:05 AM" for a read of today, and "Monday" for an older one.
    var readText: String? { readAt.map { WidgetInboxRow.moment($0, from: date) } }
    var lead: Item? { items.first }
    /// "New in Main" goes above the first new row that comes after a reply.
    var hasReplies: Bool { items.contains { $0.row.group == .reply } }

    /// "3", or "30+" when the server stopped its count there.
    var countText: String { more ? "\(count)+" : "\(count)" }

    /// The Smart Stack brings the widget up when something is due today.
    var relevance: Float {
        guard status == .items, let lead else { return 0 }
        if lead.row.isDue(onDayOf: date) { return 80 }
        return lead.row.group == .reply ? 40 : 10
    }

    // MARK: - The timeline

    static func boards(
        page: WidgetInboxPage,
        scope: WidgetInboxScope,
        closes: [WidgetInboxClose] = [],
        hiddenByApp: Set<String> = [],
        palette: WidgetPalette = WidgetPalette(),
        now: Date,
        calendar: Calendar = .current
    ) -> [WidgetInboxBoard] {
        let make = { (date: Date) in
            board(page: page, scope: scope, closes: closes, hiddenByApp: hiddenByApp, palette: palette, date: date, calendar: calendar)
        }
        // The board changes by itself when an Undo ends, when a due time
        // passes, at midnight ("Due today" is no longer true), and when the
        // rows become old.
        var moments: Set<Date> = []
        for close in closes where close.undoUntil > now { moments.insert(close.undoUntil) }
        let horizon = now.addingTimeInterval(12 * 60 * 60)
        for row in page.rows {
            if let due = row.dueDate, due > now, due < horizon { moments.insert(due.addingTimeInterval(1)) }
        }
        if let midnight = calendar.nextDate(after: now, matching: DateComponents(hour: 0), matchingPolicy: .nextTime) {
            moments.insert(midnight)
        }
        let stale = page.readAt.addingTimeInterval(staleAfter)
        if stale > now { moments.insert(stale) }
        return [make(now)] + moments.sorted().prefix(8).map(make)
    }

    static func message(
        _ status: Status, scope: WidgetInboxScope, names: WidgetInboxFiles.Choices = .init(),
        palette: WidgetPalette = WidgetPalette(), date: Date
    ) -> WidgetInboxBoard {
        WidgetInboxBoard(
            date: date, scope: scope, title: scope.title(accounts: names.accounts, areas: names.areas),
            status: status, palette: palette
        )
    }

    private static func board(
        page: WidgetInboxPage, scope: WidgetInboxScope, closes: [WidgetInboxClose],
        hiddenByApp: Set<String>, palette: WidgetPalette, date: Date, calendar: Calendar
    ) -> WidgetInboxBoard {
        var items: [Item] = []
        var gone = 0
        for var row in page.rows {
            // "Today" was true on the day of the answer, and it can be another day now.
            if row.due == .today, row.dueAt == nil {
                let setAt = row.dueSetAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? page.readAt
                if !calendar.isDate(setAt, inSameDayAs: date) { row.due = .soon }
            }
            // The server has the same guard. A saved page can be older than the rule.
            if OneTimeCodeText.hasCode(row.sender, row.title, row.detail) { continue }
            let phase = closes.last { $0.covers(row) }.map { phase(of: $0, at: date) }
            let hidden = phase.map { $0 == nil } ?? hiddenByApp.contains(row.id)
            if hidden || phase == .some(.closed) {
                if row.group == .reply || scope == .main { gone += 1 }
            }
            if !hidden { items.append(Item(row: row, phase: (phase ?? nil) ?? .open)) }
        }
        // A read during the Undo window can come back without the row. Undo stays.
        for close in closes where close.scope == scope.key && phase(of: close, at: date) == .closed
            && !page.rows.contains(where: { $0.id == close.row.id }) {
            items.insert(Item(row: close.row, phase: .closed), at: 0)
        }
        let single = if case .account = scope { true } else { page.accounts.count < 2 }
        return WidgetInboxBoard(
            date: date,
            scope: scope,
            title: scope.title(accounts: page.accounts, areas: page.areas),
            status: !page.available ? .gone : items.isEmpty ? .clear : .items,
            items: items,
            count: max(0, page.count - gone),
            more: page.more,
            accountNames: single ? [:] : Dictionary(page.accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }),
            readAt: page.readAt,
            palette: palette
        )
    }

    /// Nil when the row is gone for good. Only an answer of the server makes it go.
    private static func phase(of close: WidgetInboxClose, at date: Date) -> Item.Phase? {
        if close.state == .refused { return .refused }
        if close.wantsUndo { return .open }
        if date < close.undoUntil { return .closed }
        return close.state == .sending ? .waiting : nil
    }
}

extension WidgetInboxScope {
    func title(accounts: [WidgetInboxPage.Choice], areas: [WidgetInboxPage.Choice]) -> String {
        switch self {
        case .needsReply: "Needs reply"
        case .main: "Main"
        case .account(let id): accounts.first { $0.id == id }?.name ?? "Inbox"
        case .area(let id): areas.first { $0.id == id }?.name ?? "Area"
        }
    }
}

// MARK: - Words

extension WidgetInboxBoard {
    /// One line for the Lock Screen and for VoiceOver.
    var lockLine: String {
        switch status {
        case .signIn: return "Open Albatross"
        case .gone: return "Choose again"
        case .unreachable: return "No connection"
        case .clear:
            // An old "nothing" is not a promise.
            if isStale, let checkedText { return checkedText }
            return clearTitle
        case .items:
            if !items.contains(where: { $0.phase != .closed }) { return clearTitle }
            if isStale, count > 0, let whenRead {
                return scope == .main ? "\(countText) unread in Main \(whenRead)" : "\(countText) needed a reply \(whenRead)"
            }
            if scope == .main { return "\(countText) unread in Main" }
            if count == 0 { return "New mail in \(newMailPlace)" }
            return count == 1 && !more ? "1 needs a reply" : "\(countText) need a reply"
        }
    }

    /// The words when there is nothing to show. Older mail in Main can still be
    /// unread, so they speak only about new mail.
    var clearTitle: String {
        switch scope {
        case .main: isStale ? "Main had no new mail" : "No new mail in Main"
        default: isStale ? "Nothing needed a reply" : "Nothing needs a reply"
        }
    }

    /// The lines for a title with large text. A title of two words gets two lines, so a
    /// word that is too wide makes the title smaller and does not break.
    static func titleLines(_ title: String) -> Int { min(3, title.split(separator: " ").count) }

    /// "at 8:05 AM" for a read of today, and "yesterday" for an older one.
    private var whenRead: String? {
        guard let readAt, let readText else { return nil }
        return Calendar.current.isDate(readAt, inSameDayAs: date) ? "at \(readText)" : readText
    }

    var checkedText: String? { whenRead.map { "Checked \($0)" } }

    /// VoiceOver says the account also when there is no room to show it.
    func spokenName(of row: WidgetInboxRow) -> String {
        accountNames[row.accountId].map { "\(row.sender), in \($0)" } ?? row.sender
    }

    var countNoun: String { scope == .main ? "unread" : count == 1 && !more ? "reply" : "replies" }
    var newMailPlace: String { scope == .needsReply ? "Main" : title }
}

extension WidgetInboxRow {
    func isDue(onDayOf date: Date, calendar: Calendar = .current) -> Bool {
        if let dueDate { return dueDate < date || calendar.isDate(dueDate, inSameDayAs: date) }
        return due == .today
    }

    func isLate(at date: Date, calendar: Calendar = .current) -> Bool {
        guard let dueDate else { return false }
        // A day without a time is late only when the day is over.
        return Self.isWholeDay(dueDate, calendar) ? calendar.startOfDay(for: date) > dueDate : dueDate < date
    }

    /// Why it matters now, in two or three words. Nil when it has no due date.
    func dueText(at date: Date, calendar: Calendar = .current, locale: Locale = .current) -> String? {
        guard let dueDate else { return due == .today ? "Due today" : nil }
        let late = isLate(at: date, calendar: calendar)
        let day = Self.day(dueDate, from: date, calendar, locale)
        if day == nil {
            if Self.isWholeDay(dueDate, calendar) { return "Due today" }
            return (late ? "Was due " : "Due ") + Self.time(dueDate, calendar, locale)
        }
        return (late ? "Was due " : "Due ") + (day ?? "")
    }

    /// The age of the mail: a time today, then a day.
    func sentText(at date: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
        let text = Self.moment(sentAt, from: date, calendar, locale)
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    static func moment(_ value: Date, from date: Date, _ calendar: Calendar = .current, _ locale: Locale = .current) -> String {
        day(value, from: date, calendar, locale) ?? time(value, calendar, locale)
    }

    private static func isWholeDay(_ date: Date, _ calendar: Calendar) -> Bool {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour == 0 && parts.minute == 0) || (parts.hour == 23 && parts.minute == 59)
    }

    /// Nil for today.
    private static func day(_ value: Date, from date: Date, _ calendar: Calendar, _ locale: Locale) -> String? {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: value)).day ?? 0
        switch days {
        case 0: return nil
        case 1: return "tomorrow"
        case -1: return "yesterday"
        case -6...6: return value.formatted(style(calendar, locale).weekday(.wide))
        default: return value.formatted(style(calendar, locale).month(.abbreviated).day())
        }
    }

    /// "11 AM" on the hour, and "11:05 AM" at other times. A region that writes
    /// the hour as a number only, such as "11", keeps the minutes.
    static func time(_ value: Date, _ calendar: Calendar = .current, _ locale: Locale = .current) -> String {
        if calendar.component(.minute, from: value) == 0 {
            let hour = value.formatted(style(calendar, locale).hour())
            if hour.contains(where: \.isLetter) { return hour }
        }
        return value.formatted(style(calendar, locale).hour().minute())
    }

    private static func style(_ calendar: Calendar, _ locale: Locale) -> Date.FormatStyle {
        Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    }
}
