import Foundation

// The opening state of Ask, "the desk" (docs/research/ios-duet-design-
// 2026-12-25.md): a dateline from the clock, one question, and three offers.
// Each offer is a task from the user's own day that a tap starts: the mail
// that waits the longest, the next event, and the Albatross that waits. Pure
// value type: the view hands it the store's data and the clock, so tests can
// prove every offer without a view or a server.

struct ChatDesk: Equatable, Sendable {
    /// An unread thread in the main inbox. `waitsOnReply` is true only when the
    /// server classified the thread as one that needs a reply.
    struct Mail: Equatable, Sendable {
        let id: String
        var accountID = ""
        let senderName: String
        let subject: String
        let date: Date
        var waitsOnReply = false
        var senderEmail: String? = nil
    }

    /// One of today's events.
    struct Event: Equatable, Sendable {
        let id: String
        let title: String
        let start: Date
        let end: Date
        var allDay = false
    }

    /// An Albatross that cannot move without the user.
    struct Work: Equatable, Sendable {
        let id: String
        let title: String
    }

    /// An area whose overview counts Work that needs the user.
    struct Area: Equatable, Sendable {
        let id: String
        let name: String
        let needsYou: Int
    }

    struct Input: Equatable, Sendable {
        var mail: [Mail] = []
        var events: [Event] = []
        var work: [Work] = []
        var areas: [Area] = []
        /// All unread mail in the main inbox, not only the rows in `mail`.
        var unreadCount = 0

        init(
            mail: [Mail] = [], events: [Event] = [], work: [Work] = [], areas: [Area] = [], unreadCount: Int = 0
        ) {
            self.mail = mail
            self.events = events
            self.work = work
            self.areas = areas
            self.unreadCount = unreadCount
        }
    }

    /// What stands at the start of an offer.
    enum Mark: Equatable, Sendable {
        case person(name: String, email: String?)
        /// The start time of an event, "3:30".
        case time(String)
        /// How many: the number says more than a picture of a tray.
        case count(String)
        case area(id: String, name: String)
        /// An Albatross itself.
        case albatross
        case none
    }

    /// The item that an offer is about. The chat then holds the item itself:
    /// two mails can have one sender and one subject.
    enum Target: Equatable, Sendable {
        case chat
        case mail(ThreadRoute)
        case area(id: String, name: String)
        /// The question of a Work stands on its page, so the tap opens it.
        case work(id: String, title: String)
    }

    /// One offer: the words on the row, why now, and the ask the tap sends.
    struct Offer: Identifiable, Equatable, Sendable {
        let id: String
        let mark: Mark
        let title: String
        let detail: String?
        let ask: String
        var target: Target = .chat
        /// The subject of the mail, for the line over the bar.
        var subject: String? = nil

        /// The tap sends a message. An offer of a Work opens a page.
        var sends: Bool {
            if case .work = target { return false }
            return true
        }
    }

    let dateline: String
    let question: String
    let offers: [Offer]

    static func forInbox(_ scope: AssistantChatScope) -> Self? {
        guard scope.mailThread != nil || scope.inboxLinkIDs != nil else { return nil }
        let one = scope.mailThread != nil || scope.inboxLinkIDs?.count == 1
        let prompts = one ? [
            "What changed and what do I need to decide?",
            "Check the dates against my calendar.",
            "Prepare the next steps for my review."
        ] : [
            "Which emails need a decision today?",
            "Who still owes me a reply?",
            "Which deadlines might slip?"
        ]
        return Self(
            dateline: one ? "This email" : "These emails",
            question: scope.label?.nilIfBlank ?? "Selected mail",
            offers: prompts.enumerated().map { index, ask in
                Offer(id: "inbox-\(index)", mark: .none, title: ask, detail: nil, ask: ask)
            }
        )
    }

    static let offerLimit = 3
    static let openQuestion = "What should I take on?"
    static let choiceQuestion = "Which one should I start?"
    /// The offers when the day has no open item. They still read the user's
    /// own mail and calendar.
    static let quietAsks = [
        "Find replies that I still wait for",
        "List what I promised this week",
        "Look over tomorrow with me",
    ]
    static let sendHint = "Albatross starts this now"
    static let openHint = "Opens the question"

    static func make(
        input: Input,
        now: Date,
        calendar: Calendar = .autoupdatingCurrent,
        locale: Locale = .autoupdatingCurrent
    ) -> ChatDesk {
        let real = offers(input: input, now: now, calendar: calendar, locale: locale)
        let quiet = quietAsks.prefix(offerLimit - real.count).enumerated().map { index, ask in
            Offer(id: "quiet-\(index)", mark: .none, title: ask, detail: nil, ask: ask)
        }
        return ChatDesk(
            dateline: dateline(now: now, calendar: calendar, locale: locale),
            question: question(offers: real.count),
            offers: real + quiet
        )
    }

    /// The question over the offers. A day with no open item asks for work.
    static func question(offers: Int) -> String {
        offers == 0 ? openQuestion : choiceQuestion
    }

    // MARK: - The dateline

    /// "Friday afternoon": the weekday in the user's language and the part of
    /// the day.
    static func dateline(now: Date, calendar: Calendar, locale: Locale) -> String {
        let weekday = now.formatted(style(calendar: calendar, locale: locale).weekday(.wide))
        return "\(weekday) \(partOfDay(hour: calendar.component(.hour, from: now)))"
    }

    static func partOfDay(hour: Int) -> String {
        if hour < 12 { return "morning" }
        if hour < 17 { return "afternoon" }
        return "evening"
    }

    // MARK: - The offers

    /// One offer from each part of the day first, so the three are different:
    /// mail, the next event, then Work. More mail and the unread count fill
    /// the places that stay open.
    static func offers(input: Input, now: Date, calendar: Calendar, locale: Locale) -> [Offer] {
        let mail = mailOrder(input.mail.filter { mayOffer($0.subject, $0.senderName) })
        var offers: [Offer] = []
        if let first = mail.first {
            offers.append(mailOffer(first, now: now, calendar: calendar, locale: locale))
        }
        if let event = nextEvent(input.events.filter({ mayOffer($0.title) }), now: now) {
            offers.append(eventOffer(event, now: now, calendar: calendar, locale: locale))
        }
        if let work = input.work.first {
            offers.append(Offer(
                id: "work-\(work.id)",
                mark: .albatross,
                title: "Answer for “\(work.title)”",
                detail: "It cannot move on without you",
                ask: "",
                target: .work(id: work.id, title: work.title)
            ))
        } else if let area = input.areas.first(where: { $0.needsYou > 0 }) {
            offers.append(Offer(
                id: "area-\(area.id)",
                mark: .area(id: area.id, name: area.name),
                title: "Go through \(area.name) with me",
                detail: area.needsYou == 1
                    ? "One thing there waits for you"
                    : "\(countWord(area.needsYou).capitalized(with: locale)) things there wait for you",
                ask: "What does \(area.name) need from me?",
                target: .area(id: area.id, name: area.name)
            ))
        }
        for item in mail.dropFirst() where offers.count < offerLimit {
            offers.append(mailOffer(item, now: now, calendar: calendar, locale: locale))
        }
        if offers.count < offerLimit, input.unreadCount > 1 {
            offers.append(Offer(
                id: "unread",
                mark: input.unreadCount > 99 ? .none : .count("\(input.unreadCount)"),
                // The mark has the number. Without a mark the words have it.
                title: input.unreadCount > 99 ? "Sort \(input.unreadCount) unread emails" : "Sort your unread emails",
                detail: "Find the ones that need a decision",
                ask: "Read my unread emails and tell me which ones need a decision."
            ))
        }
        return Array(offers.prefix(offerLimit))
    }

    /// A tap sends the words of an offer. A sign-in code never goes into one,
    /// also when the mail is in the wrong category. "Invoice 2211" is no code.
    static func mayOffer(_ texts: String...) -> Bool {
        !texts.contains { OneTimeCodeText.hasCode($0) }
    }

    /// Mail that waits for a reply, oldest first. Then the rest, newest first.
    static func mailOrder(_ mail: [Mail]) -> [Mail] {
        mail.filter(\.waitsOnReply).sorted { $0.date < $1.date }
            + mail.filter { !$0.waitsOnReply }.sorted { $0.date > $1.date }
    }

    static func mailOffer(_ item: Mail, now: Date, calendar: Calendar, locale: Locale) -> Offer {
        let name = firstName(item.senderName)
        let when = whenWord(item.date, now: now, calendar: calendar, locale: locale)
        return Offer(
            // Two mailboxes can have a conversation with the same id.
            id: item.accountID.isEmpty ? "mail-\(item.id)" : "mail-\(item.accountID)-\(item.id)",
            mark: .person(name: item.senderName, email: item.senderEmail),
            title: name.isEmpty ? "Write a reply" : "Write a reply to \(name)",
            // Why now comes first: a long subject loses its end, not the reason.
            detail: item.waitsOnReply ? "Waits since \(when). \(item.subject)" : item.subject,
            ask: "Write a reply to \(ItemRequest.person(item.senderName)) about \(ItemRequest.quoted(item.subject)). Show it to me before you send it.",
            target: item.accountID.isEmpty ? .chat : .mail(ThreadRoute(accountID: item.accountID, threadID: item.id)),
            subject: item.subject
        )
    }

    static func eventOffer(_ event: Event, now: Date, calendar: Calendar, locale: Locale) -> Offer {
        let base = style(calendar: calendar, locale: locale)
        let minutes = Int((event.start.timeIntervalSince(now) / 60).rounded(.up))
        return Offer(
            id: "event-\(event.id)",
            mark: .time(event.start.formatted(base.hour(.defaultDigits(amPM: .omitted)).minute())),
            title: "Prepare me for \(event.title)",
            detail: minutes <= 90
                ? "Starts in \(minutes == 1 ? "1 minute" : "\(minutes) minutes")"
                // The mark has the clock time already.
                : "Starts in about \(countWord(Int((Double(minutes) / 60).rounded()))) hours",
            ask: ItemRequest.event(event.title, at: event.start, timezone: calendar.timeZone.identifier)
        )
    }

    /// The next timed event that has not started.
    static func nextEvent(_ events: [Event], now: Date) -> Event? {
        events.filter { !$0.allDay && $0.start > now }.min { $0.start < $1.start }
    }

    /// "2:48 PM" today, "yesterday", "Tuesday" in the last week, then "Oct 20".
    static func whenWord(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        let base = style(calendar: calendar, locale: locale)
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)
        ).day ?? 0
        switch days {
        case ...0: return date.formatted(base.hour().minute())
        case 1: return "yesterday"
        case 2...6: return date.formatted(base.weekday(.wide))
        default: return date.formatted(base.month(.abbreviated).day())
        }
    }

    // MARK: - Helpers

    /// Small counts in words, as a sentence writes them; 10 and up in digits.
    static func countWord(_ count: Int) -> String {
        let words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
        return words.indices.contains(count) ? words[count] : "\(count)"
    }

    /// "Priya Patel" gives "Priya"; a bare address gives its mailbox. A
    /// company keeps its whole name.
    static func firstName(_ name: String) -> String {
        let cleaned = name
            .replacingOccurrences(of: "\"", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.contains("@"), !cleaned.contains(" ") {
            return String(cleaned.prefix { $0 != "@" })
        }
        return ItemWords.shortName(cleaned)
    }

    private static func style(calendar: Calendar, locale: Locale) -> Date.FormatStyle {
        Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    }
}

// MARK: - From the store

extension ChatDesk.Input {
    /// Mail categories whose threads a person answers. Codes, orders, noise,
    /// and label-filed mail stay out of the desk.
    static func isReplyCandidate(category: String?) -> Bool {
        guard let category else { return true }
        return category == "main" || category == "needs_reply"
    }

    /// A sender nobody replies to.
    static func isNoReply(email: String?) -> Bool {
        guard let email = email?.lowercased() else { return false }
        return ["no-reply", "noreply", "donotreply", "do-not-reply"].contains { email.contains($0) }
    }

    /// The desk's data from the product store. Reads only; the store stays as
    /// it is.
    @MainActor
    init(store: ProductStore) {
        // A thread that waits for a reply stays a candidate after it is read.
        // The Needs reply list has the same rule: mail under a label stays out.
        let waits: (MailThreadSummary) -> Bool = { MailCategoryScope.needsReply.includes($0) }
        let candidates = store.threads.filter { thread in
            (waits(thread) || (thread.unread && Self.isReplyCandidate(category: thread.category)))
                && !Self.isNoReply(email: thread.senderEmail)
        }
        let mail = ChatDesk.mailOrder(candidates.map { thread in
            ChatDesk.Mail(
                id: thread.id,
                accountID: thread.accountID,
                senderName: thread.senderDisplayName,
                subject: thread.subject,
                date: thread.date,
                waitsOnReply: waits(thread),
                senderEmail: thread.senderEmail
            )
        }).lazy.filter { ChatDesk.mayOffer($0.subject, $0.senderName) }.prefix(ChatDesk.offerLimit)
        let unread = store.threads.filter { $0.unread && Self.isReplyCandidate(category: $0.category) }.count
        let events = store.todaysEvents.map { event in
            ChatDesk.Event(id: event.id, title: event.title, start: event.start, end: event.end, allDay: event.allDay)
        }
        let work = store.allWork.filter(\.needsYou).map { ChatDesk.Work(id: $0.id, title: $0.displayTitle) }
        let areas = store.areas.compactMap { area -> ChatDesk.Area? in
            guard let overview = area.overview, overview.needsYou > 0 else { return nil }
            return ChatDesk.Area(id: area.id, name: area.name, needsYou: overview.needsYou)
        }
        self.init(mail: Array(mail), events: events, work: work, areas: areas, unreadCount: unread)
    }
}

extension AssistantChatModel {
    /// The inline title: the first thing the user said, or "New chat".
    var conversationTitle: String {
        let first = messages.first(where: { $0.role == .user })?.text
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return first?.nilIfBlank ?? Self.newChatTitle
    }

    static let newChatTitle = "New chat"
}
