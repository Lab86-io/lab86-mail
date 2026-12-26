import Foundation

// What the user can do with one Needs you item, best action first. This is
// the Swift copy of the web rules (lib/item-actions/rules.ts) for the items
// of this folder: the same order and the same words. Pure, so a test reads
// the list without a view.

enum ItemActionID: String, Hashable, Sendable {
    case reply
    case openDraft
    case followUp
    case copyCode
    case accept
    case maybe
    case decline
    case pay
    case sign
    case openSource
    case openMail
    case prepare
    case checkImpact
    case openWork
    case done
    case remind
    case ask
    case notMine
}

/// One action with its exact words. "Remind me tomorrow" is one action with
/// its time, so a menu needs no second level.
struct ItemAction: Identifiable, Hashable, Sendable {
    let kind: ItemActionID
    let label: String
    var until: ObligationMillis?

    var id: String { until.map { "\(kind.rawValue):\($0)" } ?? kind.rawValue }

    /// Another person sees the answer, and it has no Undo, so a row asks first.
    var needsConfirmation: Bool {
        switch kind {
        case .accept, .maybe, .decline: true
        default: false
        }
    }

    var rsvp: ObligationAction.RSVPResponse? {
        switch kind {
        case .accept: .yes
        case .maybe: .maybe
        case .decline: .no
        default: nil
        }
    }
}

enum ItemActions {
    /// Every action of the item, best first. "Not mine" is always the last.
    static func list(for item: ObligationView, now: ObligationMillis, timezone: String?) -> [ItemAction] {
        let open = openPlace(item)
        // A sign-in code never goes to Albatross or into a task.
        if item.kind == .code {
            return unique(item.isClosed ? [open] : [
                ItemAction(kind: .copyCode, label: "Copy code"),
                open,
                ItemAction(kind: .done, label: "Done"),
                notMine,
            ])
        }
        // The server starts no work on a closed item.
        if item.isClosed { return unique([open, item.workID == nil ? nil : openWork]) }
        let ask = ItemAction(kind: .ask, label: "Ask Albatross to handle it")
        let answers: [ItemAction?] = item.kind == .rsvp
            ? [ItemAction(kind: .maybe, label: "Answer maybe"), ItemAction(kind: .decline, label: "Decline")]
            : [ItemAction(kind: .done, label: "Done")]
        return unique(
            [best(item)] + answers
                + remindActions(now: now, timezone: timezone, before: remindDeadline(for: item, now: now))
                + [open, item.workID == nil ? nil : openWork, ask, notMine]
        )
    }

    /// The button of the row. The rest go in the menu.
    static func best(for item: ObligationView, now: ObligationMillis, timezone: String?) -> ItemAction? {
        item.isClosed ? nil : list(for: item, now: now, timezone: timezone).first
    }

    /// The best action that only the user sees: a swipe never sends, answers, or pays.
    static func leadingSwipe(for item: ObligationView) -> ItemAction? {
        if item.isClosed { return nil }
        if item.kind == .code { return ItemAction(kind: .copyCode, label: "Copy code") }
        // The answer closes an invitation, so it has no Done.
        return item.kind == .rsvp ? nil : ItemAction(kind: .done, label: "Done")
    }

    /// "Remind me tomorrow", then "Not mine".
    static func trailingSwipe(for item: ObligationView, now: ObligationMillis, timezone: String?) -> [ItemAction] {
        if item.isClosed { return [] }
        if item.kind == .code { return [notMine] }
        let times = remindActions(now: now, timezone: timezone, before: remindDeadline(for: item, now: now))
        let tomorrow = times.first { $0.label == "Remind me tomorrow" } ?? times.first
        return [tomorrow, notMine].compactMap(\.self)
    }

    // MARK: - The first action

    private static func best(_ item: ObligationView) -> ItemAction? {
        switch item.kind {
        case .reply:
            if item.hasMailThread { return reply(item) }
            return !item.hasLink ? nil : ItemAction(kind: .openSource, label: "Reply in \(item.source.label)")
        case .rsvp:
            return ItemAction(kind: .accept, label: "Accept")
        case .waiting:
            if item.hasMailThread { return ItemAction(kind: .followUp, label: "Follow up") }
            return !item.hasLink ? nil : ItemAction(kind: .openSource, label: "Follow up in \(item.source.label)")
        case .prepare:
            return item.workID == nil ? ItemAction(kind: .prepare, label: "Prepare") : openWork
        case .change:
            if item.workID != nil { return openWork }
            return fixPayment(item) ?? ItemAction(kind: .checkImpact, label: "Check impact")
        case .code:
            return ItemAction(kind: .copyCode, label: "Copy code")
        case .action, .unknown:
            return owed(item)
        }
    }

    /// The title names the work: "Pay the August invoice", "Review the export".
    private static func owed(_ item: ObligationView) -> ItemAction? {
        if let payment = fixPayment(item) { return payment }
        let opens = item.hasLink || item.hasMailThread
        if matches(item.title, #"\b(?:checks?|build|pipeline|tests?) (?:have |has )?failed\b"#), item.hasLink {
            return ItemAction(kind: .openSource, label: "See failed checks")
        }
        switch verb(of: item.title) {
        case .pay where opens: return ItemAction(kind: .pay, label: "Pay")
        case .sign where opens: return ItemAction(kind: .sign, label: "Sign")
        case .answer where item.hasMailThread: return reply(item)
        case .review where item.hasLink:
            return ItemAction(kind: .openSource, label: "Review in \(item.source.label)")
        case .review where item.hasMailThread: return ItemAction(kind: .openMail, label: "Review")
        default: break
        }
        if item.hasLink, matches(item.title, #"\breview\b"#) {
            return ItemAction(kind: .openSource, label: "Review in \(item.source.label)")
        }
        return item.workID == nil ? openPlace(item) : openWork
    }

    private static func fixPayment(_ item: ObligationView) -> ItemAction? {
        guard item.hasLink || item.hasMailThread,
              matches(item.title, #"\bpayments?\b.*\b(?:failed|declined|(?:could|did|was|were) not|(?:could|did|was|were)n[’']t)\b"#)
        else { return nil }
        return ItemAction(kind: .pay, label: "Fix payment")
    }

    /// The detail has the reply editor only for a mail that asks for a reply.
    /// For the rest, the mail itself is where the user writes the answer.
    private static func reply(_ item: ObligationView) -> ItemAction {
        guard NeedsYouPresentation.canSendReply(item) else {
            return ItemAction(kind: .openMail, label: "Reply in Mail")
        }
        return item.draftReady ? ItemAction(kind: .openDraft, label: "Open draft") : ItemAction(kind: .reply, label: "Reply")
    }

    private static func openPlace(_ item: ObligationView) -> ItemAction? {
        if item.hasMailThread { return ItemAction(kind: .openMail, label: "Open mail") }
        return !item.hasLink ? nil : ItemAction(kind: .openSource, label: "Open in \(item.source.label)")
    }

    private static let openWork = ItemAction(kind: .openWork, label: "Open work")
    private static let notMine = ItemAction(kind: .notMine, label: "Not mine")

    // MARK: - Remind me

    /// The last moment that a reminder helps. An invitation and a preparation
    /// end when the event starts. Other work can come after its event.
    static func remindDeadline(for item: ObligationView, now: ObligationMillis) -> ObligationMillis? {
        guard let start = item.eventStart else { return nil }
        return item.kind == .rsvp || item.kind == .prepare || start > now ? start : nil
    }

    /// The times that one item can wait for, for a menu with its own words.
    static func laterOptions(for item: ObligationView, now: ObligationMillis, timezone: String?) -> [NeedsYouLaterOption] {
        let options = NeedsYouGrouping.laterOptions(now: now, timezone: timezone)
        guard let deadline = remindDeadline(for: item, now: now) else { return options }
        return options.filter { $0.until < deadline }
    }

    /// Three times at most, each a whole label, and never after the deadline.
    /// So an event that starts soon, or that started, has none.
    static func remindActions(
        now: ObligationMillis, timezone: String?, before deadline: ObligationMillis?
    ) -> [ItemAction] {
        let clock = NeedsYouClock(timezone: timezone)
        let later = NeedsYouGrouping.laterOptions(now: now, timezone: timezone)
        func option(_ id: NeedsYouLaterOptionID, _ label: String) -> ItemAction? {
            later.first { $0.id == id }.map { ItemAction(kind: .remind, label: label, until: $0.until) }
        }
        let weekday = clock.weekday(now)
        let toFriday = 5 - weekday
        // On Thursday, "tomorrow" is Friday. On Friday and the weekend, the week is over.
        let friday = weekday != 0 && toFriday >= 2
            ? ItemAction(
                kind: .remind,
                label: "Remind me Friday",
                until: clock.morning(now, plusDays: toFriday)
            )
            : nil
        let all = [
            option(.laterToday, "Remind me later today"),
            option(.tomorrowMorning, "Remind me tomorrow"),
            friday,
            option(.nextWeek, "Remind me next week"),
        ].compactMap(\.self)
        guard let deadline else { return Array(all.prefix(3)) }
        return Array(all.filter { ($0.until ?? 0) < deadline }.prefix(3))
    }

    /// The exact event of an answer: the day, the time, and who gets it.
    static func answerNote(for item: ObligationView, timezone: String?) -> String {
        var lines: [String] = []
        if let start = item.eventStart {
            let day = "\(NeedsYouLabels.longWeekday(start, timezone: timezone)), \(NeedsYouLabels.monthDay(start, timezone: timezone))"
            lines.append("\(day) at \(NeedsYouLabels.timeOfDay(start, timezone: timezone)).")
        }
        // A name alone does not say which person gets the answer.
        let address = item.askerAddress.flatMap { $0 == item.asker ? nil : " (\($0))" } ?? ""
        lines.append("\(item.asker)\(address) gets your answer. It has no Undo.")
        // The invitation of a repeated event stands for the whole series, and
        // the item does not say if the event repeats.
        lines.append("If the event repeats, the answer is for every date.")
        return lines.joined(separator: " ")
    }

    // MARK: - Ask Albatross

    /// The promise under each delegation. The run keeps its own approval gates.
    static let promise = "Nothing is sent, booked, or paid until you approve it."
    static let instructionLimit = 600

    /// The proposed instruction. The user can change each word of it. No name
    /// of a sender is in it: a sender chooses that name, and it can hold an
    /// order. The sheet shows the name above the words.
    static func instruction(for item: ObligationView) -> String {
        switch item.kind {
        case .reply: return "Draft a reply. Check my calendar and earlier mail first."
        case .rsvp:
            return "Check my calendar around this event, and tell me if I can go. If I cannot, propose another time."
        case .change: return "Check what this changes in my calendar and my plans, and propose what to do."
        case .waiting:
            return "Check if the answer came in another place. If not, draft a short follow-up."
        case .prepare: return "Prepare me for this meeting: the people, the open questions, and the documents."
        case .code: return ""
        case .action, .unknown: break
        }
        switch verb(of: item.title) {
        case .answer: return "Draft a reply. Check my calendar and earlier mail first."
        case .pay: return "Check the amount, the due date, and the earlier bills, and tell me if something is wrong."
        case .sign: return "Read the document, and list what I agree to if I sign it."
        case .review: return "Read this, and list only what needs my decision."
        case nil: return "Do the parts that you can, and bring back only what needs me."
        }
    }

    // MARK: - Words

    private enum Verb { case pay, sign, review, answer }

    private static func verb(of title: String) -> Verb? {
        let start = #"^\s*(?:(?:please|kindly)\s+)?"#
        if matches(title, start + #"(?:pay|settle)\b"#) { return .pay }
        if matches(title, start + #"(?:sign|countersign|initial)\b"#) { return .sign }
        if matches(title, start + #"(?:review|approve|check|read|look over|proofread)\b"#) { return .review }
        if matches(title, start + #"(?:answer|reply|respond|confirm|tell|send|share|let)\b"#) { return .answer }
        return nil
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Each action one time: "Open mail" can be the best action and the place.
    private static func unique(_ actions: [ItemAction?]) -> [ItemAction] {
        var seen: Set<String> = []
        return actions.compactMap(\.self).filter { action in
            seen.insert(action.until == nil ? action.kind.rawValue : action.id).inserted
        }
    }
}
