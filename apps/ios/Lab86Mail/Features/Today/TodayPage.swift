import Foundation
import Observation

// The live Today page (docs/research/today-live-2026-11-04.md), a port of
// `lib/obligations/today-page.ts` and the row rules of
// `components/needs-you/NeedsYouRow.tsx`. The same live sources feed the list
// and the day's schedule. TodayPageTests holds it to the web's answers.

/// One row of the Today list: the entry, and the other notices from the same
/// sender. Done and Later close them with the row.
struct TodayRow: Identifiable, Hashable, Sendable {
    let entry: NeedsYouEntry
    var others: [ObligationView] = []
    /// Due now or today. The row's first action carries the accent only then.
    var urgent = false
    var reviewID: String?

    var id: String { entry.id }
    var otherIDs: [String] { others.map(\.id) }
}

struct TodayRows: Hashable, Sendable {
    let rows: [TodayRow]
    /// Open rows that the list does not show.
    let more: Int
    /// Every open row, shown or not. The notices of one sender count once.
    let open: Int
    /// The open rows that are due now or today.
    let dueToday: Int
}

/// Home combines the live sources by identity. Keep the original item for
/// each action so opening it uses the same review as its source.
enum TodayAction: Identifiable {
    case row(TodayRow)
    case decision(MailAgentDesk.Item)
    case handoff(StepHandoffItem)

    var id: String {
        switch self {
        case .row(let row): row.id
        case .decision(let item): "decision:\(item.id)"
        case .handoff(let item): "handoff:\(item.id)"
        }
    }
}

/// The moment of an event, as `scheduleLines` reads it.
enum TodayScheduleState: Hashable, Sendable {
    case past
    case now
    case next
    case later
}

struct TodayScheduleEvent: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let startAt: ObligationMillis
    let endAt: ObligationMillis
    var allDay = false
    var location: String?
    var status: String?
    /// The calendar row a tap opens.
    var summary: CalendarEventSummary?

    init(
        id: String,
        title: String,
        startAt: ObligationMillis,
        endAt: ObligationMillis,
        allDay: Bool = false,
        location: String? = nil,
        status: String? = nil,
        summary: CalendarEventSummary? = nil
    ) {
        self.id = id
        self.title = title
        self.startAt = startAt
        self.endAt = endAt
        self.allDay = allDay
        self.location = location
        self.status = status
        self.summary = summary
    }

    /// One event id can repeat across accounts, so the row id names both.
    init(summary: CalendarEventSummary) {
        self.init(
            id: "\(summary.accountID):\(summary.id)",
            title: summary.title,
            startAt: NeedsYouClock.millis(summary.start),
            endAt: NeedsYouClock.millis(summary.end),
            allDay: summary.allDay,
            location: summary.location,
            summary: summary
        )
    }
}

enum TodayScheduleLine: Identifiable, Hashable, Sendable {
    case event(TodayScheduleEvent, state: TodayScheduleState)
    case open(id: String, until: ObligationMillis)

    var id: String {
        switch self {
        case .event(let event, _): event.id
        case .open(let id, _): id
        }
    }
}

/// The two lines of the note: what needs the person, and what the day does next.
struct TodayNoteLines: Hashable, Sendable {
    let lead: String
    let day: String
}

/// The tone of the status word on a row. On this list a due word says one
/// thing: time is short. An urgent item with no due word has a tag.
enum TodayStatusTone: Hashable, Sendable {
    case plain
    case hot
    case tag
}

/// The words of one row, so the row and the tests agree.
struct TodayRowWords: Hashable, Sendable {
    let name: String
    let place: String
    let line: String
    let status: String
    let statusTone: TodayStatusTone
    /// The digits of an open code, spaced. They replace the line.
    let code: String?
}

/// What a button of a row does.
enum TodayRowAction: Hashable, Sendable {
    case reply
    case copy
    case accept
    case decline
    case startInAlbatross
    case open
    case answer
    case done
    case handOff
    case askInChat
}

/// An answer to an invitation that waits for one more look: it goes to other
/// people, and it has no Undo.
struct TodayInvitationAnswer: Hashable, Sendable {
    let row: TodayRow
    let index: Int
    let response: ObligationAction.RSVPResponse

    var verb: String { response == .no ? "Decline" : "Accept" }
    var word: String { response == .no ? "Declined" : "Accepted" }

    /// "Friday, January 8 at 3 PM. Dana gets your answer. …" The server answers
    /// a series as one event, and it does not say here if there is a series.
    /// So the question says it each time.
    func message(timezone: String?) -> String {
        var parts: [String] = []
        if let start = row.entry.obligation?.eventStart.map(NeedsYouClock.date) {
            parts.append("\(ItemTimes.day(start, timezone: timezone)) at \(ItemTimes.clock(start, timezone: timezone)).")
        }
        let who = ItemWords.shortName(row.entry.obligation?.asker ?? "")
        let address = row.entry.obligation?.askerAddress?.nilIfBlank.map { " (\($0))" } ?? ""
        parts.append("\(who.isEmpty ? "The organizer" : who)\(address) gets your answer. You cannot undo it.")
        parts.append("If the event repeats, the answer is for every date.")
        return parts.joined(separator: " ")
    }

    /// The question can stand open while the list reads again. The answer goes
    /// only to the invitation that the person read.
    func isCurrent(_ current: ObligationView?) -> Bool {
        guard let asked = row.entry.obligation, let current, !current.isClosed else { return false }
        return current.id == asked.id && current.title == asked.title && current.asker == asked.asker
            && current.askerAddress == asked.askerAddress && current.eventStart == asked.eventStart && current.dueAt == asked.dueAt
    }
}

/// The mail that a reply answers. One item can move to a newer mail of its
/// thread, and the server answers the newest one. So the words keep the mail
/// that they were written for.
struct TodayReplyTarget: Hashable, Sendable {
    let accountID: String?
    let threadID: String?
    let messageID: String?
    let asker: String
    let askerAddress: String?

    init(_ item: ObligationView) {
        accountID = item.accountID
        threadID = item.threadID
        messageID = item.messageID
        asker = item.asker
        askerAddress = item.askerAddress
    }

    static func changedNote(asker: String) -> String {
        let who = ItemWords.shortName(asker)
        guard !who.isEmpty else { return "This conversation has a newer mail. Read it, then send the reply." }
        return "This conversation has a newer mail from \(who). The reply now goes to \(who). Read the mail, then send."
    }

    /// The delay is the person's own setting, and zero means no Undo.
    static func sendNote(undoSeconds: Int?) -> String {
        switch undoSeconds {
        case nil: "Sends in the thread."
        case 0?: "Sends in the thread at once. You cannot undo it."
        case let seconds? where seconds >= 60 && seconds % 60 == 0:
            "Sends in the thread. Undo for \(seconds == 60 ? "1 minute" : "\(seconds / 60) minutes")."
        case let seconds?: "Sends in the thread. Undo for \(seconds) seconds."
        }
    }
}

/// The prepared reply of one row, while the card is open.
struct TodayReplyDraft: Equatable {
    enum Status: Equatable {
        case loading
        case ready
        case failed
    }

    var status: Status
    var body: String
    /// The mail that the person answers, and who gets the answer. A newer mail
    /// in the thread can change both while the words stay in the card.
    var target: TodayReplyTarget
    /// The words that Albatross prepared. Until the person changes them, a new
    /// mail gets new words.
    var prepared = ""

    var isUntouched: Bool { body == prepared }
}

/// The replies that the person writes on Home. The environment holds them, so a
/// look at the mail in the inbox does not lose the words.
@MainActor
@Observable
final class TodayReplyDrafts {
    /// The row with the open card.
    var openID: String?
    /// The row with a reply on its way to the server.
    var sendingID: String?
    private var cards: [String: TodayReplyDraft] = [:]

    func card(_ id: String) -> TodayReplyDraft? { cards[id] }

    /// Opens the card of a row. True when the words for its mail are still to
    /// prepare. Words that nobody changed belong to the mail that they answer.
    func open(_ item: ObligationView) -> Bool {
        openID = item.id
        let target = TodayReplyTarget(item)
        if let kept = cards[item.id], kept.target == target || !kept.isUntouched { return false }
        cards[item.id] = TodayReplyDraft(status: .loading, body: "", target: target)
        return true
    }

    /// The prepared words, or nil when there are none. They come late: the
    /// person can have written their own, and a newer mail can have its own.
    func prepared(_ words: String?, for id: String, target: TodayReplyTarget) {
        guard let open = cards[id], open.status == .loading, open.target == target else { return }
        cards[id] = TodayReplyDraft(
            status: words == nil ? .failed : .ready, body: words ?? "", target: target, prepared: words ?? ""
        )
    }

    func edit(_ id: String, body: String) {
        cards[id]?.body = body
        cards[id]?.status = .ready
    }

    /// A newer mail came. The words stay, and the next Send is for that mail.
    func retarget(_ item: ObligationView) {
        cards[item.id]?.target = TodayReplyTarget(item)
    }

    /// The reply went out, or the row closed.
    func remove(_ id: String) {
        cards[id] = nil
        if openID == id { openID = nil }
    }

    func clear() {
        openID = nil
        sendingID = nil
        cards = [:]
    }
}

struct TodayRowButton: Identifiable, Hashable, Sendable {
    let title: String
    let action: TodayRowAction
    let isPrimary: Bool

    var id: String { title }
}

/// A row that the user closed. It stays in its old place for the Undo window.
struct TodayLeavingRow: Hashable, Sendable {
    let row: TodayRow
    let index: Int
    /// The word beside Undo: "Done", "Put off", "Replied", "Not mine".
    let word: String
    /// An answer to an invitation has left already. It has no Undo.
    var canUndo = true
    /// The server has not answered yet. The row says its word at once, and
    /// Undo waits for the answer.
    var isClosing = false
    /// The notices that closed with the row. Undo opens them too.
    var otherIDs: [String] = []
}

/// The rows that the person closed and that still have a place on Home. Each
/// one has its own Undo, so a second Done does not take the Undo of the first.
/// The environment holds them, so a look at the inbox does not lose them.
@MainActor
@Observable
final class TodayLeavingRows {
    /// How long a row without Undo says its word.
    static let wordDuration: ObligationMillis = 4_000

    private(set) var rows: [TodayLeavingRow] = []
    /// The store does one action at a time. Each action waits for this one.
    @ObservationIgnored var queue: Task<Void, Never>?
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]

    func row(id: String) -> TodayLeavingRow? { rows.first { $0.row.id == id } }

    /// The row leaves at `until`. With no time it stays until the next change.
    func put(_ row: TodayLeavingRow, until: ObligationMillis? = nil) {
        let id = row.row.id
        timers[id]?.cancel()
        if let place = rows.firstIndex(where: { $0.row.id == id }) { rows[place] = row } else { rows.append(row) }
        guard let until else { return }
        let wait = max(0, until - NeedsYouClock.millis(.now))
        timers[id] = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(wait)))
            guard !Task.isCancelled else { return }
            self?.remove(id)
        }
    }

    func remove(_ id: String) {
        timers.removeValue(forKey: id)?.cancel()
        rows.removeAll { $0.row.id == id }
    }

    func clear() {
        timers.values.forEach { $0.cancel() }
        timers = [:]
        rows = []
        queue = nil
    }
}

enum TodayScheduleAction: Hashable, Sendable {
    case prepare
    case join

    var title: String {
        switch self {
        case .prepare: ItemWords.prepare
        case .join: ItemWords.join
        }
    }
}

enum TodayPage {
    /// The line over the list when it did not read. A list that read before
    /// stays, and the line says that it can be old.
    static func listProblem(loaded: Bool, error: String?) -> String? {
        guard error != nil else { return nil }
        return loaded ? "This list did not refresh. It can be out of date." : "Needs you did not load."
    }

    /// An action or an Undo that did not run and that has no words of its own.
    static let notFinished = "Another change is not finished. Try again."
    static let undoIsOver = "The time for this Undo is over."

    /// `TODAY_NEEDS_YOU_CAP`.
    static let needsYouCap = 6
    /// At most this many short facts.
    static let worthKnowingLimit = 2
    /// A gap this long is worth a line: it is the room to do what the list asks.
    static let openGapMillis: ObligationMillis = 60 * 60_000
    /// Below this page width the list and the schedule stack.
    static let columnsWidth: CGFloat = 860
    /// Below this list width the actions sit under the text of the row.
    static let actionsBesideWidth: CGFloat = 560
    /// The schedule column beside the list.
    static let asideWidth: CGFloat = 288
    static let columnGap: CGFloat = 48

    // MARK: - Layout

    static func usesColumns(pageWidth: CGFloat) -> Bool {
        pageWidth >= columnsWidth
    }

    /// The width the list has inside the page.
    static func listWidth(pageWidth: CGFloat, asideWidth: CGFloat = TodayPage.asideWidth) -> CGFloat {
        usesColumns(pageWidth: pageWidth) ? pageWidth - asideWidth - columnGap : pageWidth
    }

    static func actionsBeside(listWidth: CGFloat, isAccessibilitySize: Bool) -> Bool {
        !isAccessibilitySize && listWidth >= actionsBesideWidth
    }

    /// The page shows for a user in the flag, on the current edition only. A
    /// past edition and everyone else keep the page they have.
    static func showsLivePage(enabled: Bool, showsLatestEdition: Bool) -> Bool {
        enabled && showsLatestEdition
    }

    // MARK: - The rows of the list

    /// One sender: the same name at the same domain. A company writes from
    /// more than one mailbox, and two companies can show the same short name.
    private struct SenderKey: Hashable {
        let source: ObligationSource
        let accountID: String?
        let name: String
        let domain: String
    }

    private static func senderKey(_ obligation: ObligationView) -> SenderKey {
        let name = obligation.asker.trimmingCharacters(in: .whitespacesAndNewlines)
        let domain = (obligation.askerAddress ?? "").split(separator: "@").dropFirst().first.map(String.init) ?? ""
        return SenderKey(
            source: obligation.source, accountID: obligation.accountID, name: name.lowercased(),
            domain: domain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        )
    }

    /// Only a notice bundles. Two questions from one person are two things to answer.
    private static func bundles(_ obligation: ObligationView) -> Bool {
        obligation.kind == .change && !obligation.isClosed
    }

    /// The first group holds what is due now and today, in the page order.
    /// After it, a question from a person leads, then work, then notices. The
    /// later groups otherwise put a notice with a due word above a question
    /// with none.
    private static func laterRank(_ entry: NeedsYouEntry) -> Int {
        guard case .obligation(let obligation) = entry else { return 0 }
        switch obligation.kind {
        case .reply: return 0
        case .change: return 2
        case .action, .waiting, .code, .rsvp, .prepare, .unknown: return 1
        }
    }

    /// The rows of the Today list: the page groups without Waiting on others
    /// and Closed today, with the notices of one sender in one row, cut at
    /// the cap (`todayRows`).
    static func rows(groups: [NeedsYouGroup], cap: Int = TodayPage.needsYouCap) -> TodayRows {
        let active = groups.filter { $0.id != .closedToday && $0.id != .waiting }
        let urgent = active.filter { $0.id == .now || $0.id == .today }
        let later = active.filter { $0.id != .now && $0.id != .today }
        let laterEntries = later.flatMap(\.entries).enumerated().sorted { left, right in
            let leftRank = laterRank(left.element)
            let rightRank = laterRank(right.element)
            return leftRank == rightRank ? left.offset < right.offset : leftRank < rightRank
        }.map(\.element)
        let urgentEntries = urgent.flatMap(\.entries)
        let urgentIDs = Set(urgentEntries.map(\.id))
        let ordered = urgentEntries + laterEntries

        var rows: [TodayRow] = []
        var rowOfSender: [SenderKey: Int] = [:]
        for entry in ordered {
            if case .obligation(let obligation) = entry, bundles(obligation) {
                let key = senderKey(obligation)
                if let index = rowOfSender[key] {
                    rows[index].others.append(obligation)
                    continue
                }
                rowOfSender[key] = rows.count
            }
            rows.append(TodayRow(entry: entry, urgent: urgentIDs.contains(entry.id)))
        }
        return TodayRows(
            rows: Array(rows.prefix(cap)),
            more: max(0, rows.count - cap),
            open: rows.count,
            dueToday: rows.filter(\.urgent).count
        )
    }

    /// The rows in view: the open list, with the row that leaves still in its
    /// old place. A row that came back (Undo) is on the list again, once.
    static func rowsInView(_ rows: [TodayRow], leaving: TodayLeavingRow?) -> [TodayRow] {
        guard let leaving, !rows.contains(where: { $0.id == leaving.row.id }) else { return rows }
        var shown = rows
        shown.insert(leaving.row, at: min(max(0, leaving.index), shown.count))
        return shown
    }

    /// Keep deadlines first. A long batch of decisions cannot displace
    /// every reply or handoff. Only merge exact matches, never a whole Work.
    static func actions(
        rows: [TodayRow], decisions: [MailAgentDesk.Item], steps: [StepHandoffItem],
        replyAgentIDs: Set<String> = []
    ) -> [TodayAction] {
        let ids = Set(rows.map(\.id))
        let handoffs = steps.filter { item in
            guard item.run.isHandoff else { return false }
            if item.run.items.count > 1 { return true }
            switch StepRunNextBehaviour.from(item.run.next) {
            case .openApproval(let id?): return !ids.contains("approval:\(id)")
            case .showQuestion(let id?): return !ids.contains("question:\(id)")
            default: return true
            }
        }
        var paired = Set<String>()
        let replySources = Dictionary(grouping: rows.compactMap { row -> [String]? in
            guard let item = row.entry.obligation, item.kind == .reply, item.source == .mail,
                  let account = item.accountID, let thread = item.threadID, let message = item.messageID else { return nil }
            return [account, thread, message]
        }, by: { $0 })
        let combined = rows.map { row -> TodayRow in
            guard let item = row.entry.obligation, item.kind == .reply, item.source == .mail,
                  let account = item.accountID, !account.isEmpty, let thread = item.threadID, !thread.isEmpty,
                  let message = item.messageID, !message.isEmpty,
                  replySources[[account, thread, message]]?.count == 1 else { return row }
            let matches = decisions.filter {
                $0.status == "ready" && replyAgentIDs.contains($0.agentId) &&
                $0.accountId == account && $0.threadId == thread && $0.messageId == message
            }
            guard matches.count == 1, let review = matches.first,
                  paired.insert(review.id).inserted else { return row }
            var merged = row
            merged.reviewID = review.id
            return merged
        }
        var result = combined.filter { $0.urgent || $0.reviewID != nil }.map(TodayAction.row)
        let sources = [
            decisions.filter { $0.needsReview && !paired.contains($0.id) }.map(TodayAction.decision),
            handoffs.map(TodayAction.handoff),
            combined.filter { !$0.urgent && $0.reviewID == nil }.map(TodayAction.row)
        ]
        for index in 0..<(sources.map(\.count).max() ?? 0) {
            for source in sources where index < source.count { result.append(source[index]) }
        }
        return result
    }

    /// Match the exact proposal again after the system confirmation.
    /// A replacement with new details must be read before it can be approved.
    static func pendingApproval(for id: String, in approvals: [ApprovalSummary]) -> ApprovalSummary? {
        approvals.first { "approval:\($0.id)" == id && $0.status == "pending" }
    }

    static func visibleActions(
        _ actions: [TodayAction], expanded: Bool, replyID: String?, leaving: [TodayLeavingRow]
    ) -> [TodayAction] {
        var visible = expanded ? actions : Array(actions.prefix(needsYouCap))
        if !expanded, let replyID, let reply = actions.dropFirst(needsYouCap).first(where: { $0.id == replyID }) {
            visible.append(reply)
        }
        // The top place first, so each row comes back to the place that it had.
        for gone in leaving.sorted(by: { $0.index < $1.index }) where !visible.contains(where: { $0.id == gone.row.id }) {
            visible.insert(.row(gone.row), at: min(max(0, gone.index), visible.count))
        }
        return visible
    }

    // MARK: - The schedule

    private static func liveEvents(_ events: [TodayScheduleEvent]) -> [TodayScheduleEvent] {
        events.filter { !($0.status ?? "").lowercased().hasPrefix("cancel") }
    }

    /// The lines of the schedule at this moment: timed events in order, with
    /// their state. An open stretch of an hour or more after now gets its own
    /// line, so the room in the day shows without a chart (`scheduleLines`).
    static func scheduleLines(_ events: [TodayScheduleEvent], now: ObligationMillis) -> [TodayScheduleLine] {
        let timed = liveEvents(events)
            .filter { !$0.allDay }
            .enumerated()
            .sorted { left, right in
                if left.element.startAt != right.element.startAt { return left.element.startAt < right.element.startAt }
                if left.element.endAt != right.element.endAt { return left.element.endAt < right.element.endAt }
                return left.offset < right.offset
            }
            .map(\.element)
        var lines: [TodayScheduleLine] = []
        var sawNext = false
        var cursor = now
        for event in timed {
            if event.endAt > now, event.startAt - cursor >= openGapMillis {
                lines.append(.open(id: "open:\(event.id)", until: event.startAt))
            }
            let state: TodayScheduleState
            if event.endAt <= now {
                state = .past
            } else if event.startAt <= now {
                state = .now
            } else if !sawNext {
                state = .next
                sawNext = true
            } else {
                state = .later
            }
            lines.append(.event(event, state: state))
            if event.endAt > cursor { cursor = event.endAt }
        }
        return lines
    }

    /// A day with no event has no schedule on Home. The calendar is one step
    /// away. While the first read runs, or after it failed, the section says so.
    static func showsSchedule(_ events: [TodayScheduleEvent], didLoad: Bool) -> Bool {
        !didLoad || !liveEvents(events).isEmpty
    }

    static func allDayEvents(_ events: [TodayScheduleEvent]) -> [TodayScheduleEvent] {
        liveEvents(events).filter(\.allDay)
    }

    /// The one action that shows on a line of the schedule. The meeting that
    /// runs now has its call; the next one can be prepared. The other lines
    /// keep their actions in the menu.
    static func scheduleAction(state: TodayScheduleState, callURL: URL?, startsIn: ObligationMillis) -> TodayScheduleAction? {
        let hasCall = callURL?.scheme == "https"
        switch state {
        case .now: return hasCall ? .join : nil
        case .next: return hasCall && startsIn <= 10 * NeedsYouClock.minuteMillis ? .join : .prepare
        case .past, .later: return nil
        }
    }

    // MARK: - The note

    /// "9:30 AM", "3 PM": as a person says it (`clockLabel`).
    static func clockLabel(_ at: ObligationMillis, timezone: String?) -> String {
        NeedsYouLabels.timeOfDay(at, timezone: timezone).replacingOccurrences(of: ":00", with: "")
    }

    /// Who to start with: the name that the first row leads with.
    private static func firstName(_ row: TodayRow) -> String {
        switch row.entry {
        case .albatross(let extra):
            switch extra.kind {
            case .approval: return "the approval for an Albatross"
            case .checkin: return "your daily check-in"
            case .question, .update: return "the question from an Albatross"
            }
        case .obligation(let obligation):
            let asker = obligation.asker.trimmingCharacters(in: .whitespacesAndNewlines)
            if obligation.kind == .prepare {
                let place = obligation.sourceLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return place.isEmpty ? asker : place
            }
            return asker
        }
    }

    private static func leadLine(rows: [TodayRow], open: Int, dueToday: Int) -> String {
        guard let first = rows.first else { return "Nothing needs you right now." }
        let start = "Start with \(firstName(first))."
        if open == 1 { return "One thing needs you. \(start)" }
        if dueToday == open { return "\(open) things need you today. \(start)" }
        if dueToday > 0 { return "\(open) things need you, \(dueToday) of them today. \(start)" }
        return "\(open) things need you. \(start)"
    }

    private static func dayLine(lines: [TodayScheduleLine], now: ObligationMillis, timezone: String?) -> String {
        var current: TodayScheduleEvent?
        var next: TodayScheduleEvent?
        var eventCount = 0
        for line in lines {
            guard case .event(let event, let state) = line else { continue }
            eventCount += 1
            if state == .now, current == nil { current = event }
            if state == .next, next == nil { next = event }
        }
        if let current, let next {
            return "\(current.title) ends at \(clockLabel(current.endAt, timezone: timezone)). \(next.title) is next, at \(clockLabel(next.startAt, timezone: timezone))."
        }
        if let current {
            return "\(current.title) ends at \(clockLabel(current.endAt, timezone: timezone)). Nothing else is on your calendar today."
        }
        if let next {
            let minutes = Int(((next.startAt - now) / NeedsYouClock.minuteMillis).rounded())
            if minutes <= 1 { return "\(next.title) starts now." }
            if minutes <= 30 { return "\(next.title) starts in \(minutes) minutes." }
            return "No more events until \(next.title) at \(clockLabel(next.startAt, timezone: timezone))."
        }
        return eventCount > 0
            ? "Your calendar is clear for the rest of today."
            : "Nothing is on your calendar today."
    }

    /// The note: how much needs the person and where to start, then what the
    /// day does next. It reads the same data as the sections under it, so it
    /// can never say something that they do not show (`todayNote`).
    static func note(
        rows: [TodayRow],
        open: Int,
        dueToday: Int,
        lines: [TodayScheduleLine],
        now: ObligationMillis,
        timezone: String?
    ) -> TodayNoteLines {
        TodayNoteLines(
            lead: leadLine(rows: rows, open: open, dueToday: dueToday),
            day: dayLine(lines: lines, now: now, timezone: timezone)
        )
    }

    // MARK: - The words of a row

    private static let fullDays: [String: String] = [
        "Mon": "Monday",
        "Tue": "Tuesday",
        "Wed": "Wednesday",
        "Thu": "Thursday",
        "Fri": "Friday",
        "Sat": "Saturday",
        "Sun": "Sunday",
    ]

    /// A due word alone asks the reader to guess: "Fri" reads "Due Friday";
    /// an invitation says when it starts (`dueSentenceWord`).
    static func dueSentenceWord(kind: ObligationKind, text: String) -> String {
        let lowered = text.lowercased()
        if text.isEmpty || kind == .code || kind == .waiting || lowered.hasPrefix("over") || lowered.hasPrefix("past") {
            return text
        }
        let firstWord = text.split(separator: " ").first.map(String.init) ?? text
        let word: String
        if ["Today", "Tomorrow", "Yesterday"].contains(firstWord) {
            // "Tomorrow 1:05 PM" reads "tomorrow, 1:05 PM".
            let rest = text.dropFirst(firstWord.count)
            word = firstWord.lowercased() + (rest.isEmpty ? "" : ",\(rest)")
        } else {
            word = fullDays[text] ?? text
        }
        return "\(kind == .rsvp || kind == .prepare ? "Starts" : "Due") \(word)"
    }

    /// The line of a row, without the words that its first action says:
    /// "Review: Move the export" beside a Review button reads "Move the
    /// export" (`todayRowLine`).
    static func rowLine(_ title: String) -> String {
        var line = title
        if line.lowercased().hasPrefix("review:") {
            line = String(line.dropFirst("review:".count)).trimmingCharacters(in: .whitespaces)
        } else if line.lowercased().hasPrefix("answer the invitation:") {
            let rest = line.dropFirst("answer the invitation:".count).trimmingCharacters(in: .whitespaces)
            line = "Invitation: \(rest)"
        }
        if line.hasSuffix(".") { line.removeLast() }
        return line
    }

    /// The word of a row whose first action only opens the item (`firstActionWord`).
    static func firstActionWord(_ obligation: ObligationView) -> String {
        let title = obligation.title.lowercased()
        if title.hasPrefix("review") {
            let rest = title.dropFirst("review".count).first
            if rest == nil || !(rest?.isLetter == true || rest?.isNumber == true || rest == "_") { return "Review" }
        }
        return "Open"
    }

    /// The first action says what to do, in words from fixed rules. Done,
    /// Decline, and Later stay quiet (`rowPills` with `actionsInline`).
    static func buttons(for entry: NeedsYouEntry, copied: Bool = false, bundled: Bool = false) -> [TodayRowButton] {
        if case .albatross(let extra) = entry {
            let title = extra.kind == .approval ? "Review" : extra.kind == .checkin ? "Check in" : "Answer"
            return [TodayRowButton(title: title, action: .answer, isPrimary: true)]
        }
        guard let obligation = entry.obligation else { return [] }
        if obligation.isClosed { return [] }
        if obligation.kind == .rsvp {
            return [
                TodayRowButton(title: "Accept", action: .accept, isPrimary: true),
                TodayRowButton(title: "Decline", action: .decline, isPrimary: false),
            ]
        }
        let first: TodayRowButton
        if obligation.kind == .code {
            first = TodayRowButton(title: copied ? "Copied" : ItemWords.copyCode, action: .copy, isPrimary: true)
        } else if NeedsYouPresentation.canSendReply(obligation) {
            first = TodayRowButton(title: obligation.draftReady ? "Open draft" : "Reply", action: .reply, isPrimary: true)
        } else if obligation.workID != nil {
            first = TodayRowButton(title: "Open work", action: .startInAlbatross, isPrimary: true)
        } else if obligation.kind == .change && !bundled {
            first = TodayRowButton(title: "Check impact", action: .startInAlbatross, isPrimary: true)
        } else {
            first = TodayRowButton(title: firstActionWord(obligation), action: .open, isPrimary: true)
        }
        return [first, TodayRowButton(title: "Done", action: .done, isPrimary: false)]
    }

    /// Later, for every open obligation but a code.
    static func showsLater(_ entry: NeedsYouEntry) -> Bool {
        guard case .obligation(let obligation) = entry else { return false }
        return !obligation.isClosed && obligation.kind != .code
    }

    /// The mark on the avatar names the source, so the words name only the
    /// place, and not when the line already says it (`placeWords`).
    private static func placeWord(_ obligation: ObligationView) -> String {
        guard let place = obligation.sourceLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
              !place.isEmpty, place != obligation.asker, !obligation.title.contains(place) else { return "" }
        return place
    }

    static func words(for row: TodayRow, now: ObligationMillis, timezone: String?) -> TodayRowWords {
        switch row.entry {
        case .albatross(let extra):
            return TodayRowWords(
                name: extra.kind == .checkin ? "Daily check-in" : extra.title,
                place: extra.kind == .approval ? "" : "Albatross",
                line: extra.line ?? NeedsYouPresentation.extraKindLabel(extra),
                status: extra.kind == .checkin ? "Today" : "Your turn",
                statusTone: extra.kind == .checkin ? .hot : .plain,
                code: nil
            )
        case .obligation(let obligation):
            let due = NeedsYouLabels.dueLabel(obligation, now: now, timezone: timezone)
            let urgent = obligation.pushLevel == .timeSensitive
            let status = due.text.isEmpty
                ? (urgent ? "Urgent" : "")
                : dueSentenceWord(kind: obligation.kind, text: due.text)
            let tone: TodayStatusTone
            if urgent, due.text.isEmpty {
                tone = .tag
            } else if due.tone == .plain, !urgent {
                tone = .plain
            } else {
                tone = .hot
            }
            let isOpenCode = obligation.kind == .code && !obligation.isClosed
            return TodayRowWords(
                name: obligation.asker,
                place: row.others.isEmpty ? placeWord(obligation) : "\(row.others.count + 1) notices",
                line: rowLine(obligation.title),
                status: status,
                statusTone: tone,
                code: isOpenCode ? obligation.code.map { NeedsYouLabels.spacedCode($0.value) } : nil
            )
        }
    }

    /// The round lead of a row: initials for a person, a glyph for a code or a
    /// source with no person behind it (`rowLeadKind`).
    static func lead(for entry: NeedsYouEntry) -> NeedsYouLead {
        guard case .obligation(let obligation) = entry else { return .glyph(PrimaryTab.work.symbol) }
        if obligation.kind == .code { return .glyph("key") }
        if obligation.kind == .prepare { return .glyph(NeedsYouPresentation.sourceGlyph(obligation.source)) }
        switch obligation.source {
        case .granola, .atlassian, .bitbucket:
            return .glyph(NeedsYouPresentation.sourceGlyph(obligation.source))
        case .mail, .slack, .drive, .github, .calendar, .other:
            return .initials(name: obligation.asker, seed: obligation.askerAddress ?? obligation.asker)
        }
    }

    /// The source mark on the avatar, for items that are not mail.
    static func sourceBadge(for entry: NeedsYouEntry) -> String? {
        guard case .obligation(let obligation) = entry, obligation.source != .mail else { return nil }
        return NeedsYouPresentation.sourceGlyph(obligation.source)
    }

    /// The spoken label of one row.
    static func accessibilityLabel(_ words: TodayRowWords) -> String {
        var parts = [words.name, words.place, words.status]
        if let code = words.code {
            parts.append("Verification code \(code)")
        } else {
            parts.append(words.line)
        }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}
