import Foundation
import Testing
@testable import Lab86Mail

// The live Today page, held to the web's answers (tests/today-page.test.ts and
// lib/obligations/today-fixtures.ts). Wednesday, October 28, 2026, 11:05 AM in
// Los Angeles. Invented people only.
struct TodayPageTests {
    private static let tz = "America/Los_Angeles"
    private static let now: ObligationMillis = 1_793_210_700_000
    private static let hour: ObligationMillis = 3_600_000
    private static let day: ObligationMillis = 86_400_000

    @Test func collapsingKeepsReplyAndUndoWithoutCountingThemTwice() {
        let rows = (0..<9).map { TodayRow(entry: .obligation(item("row_\($0)"))) }
        let actions = TodayPage.actions(rows: rows, decisions: [], steps: [])
        let undo = TodayLeavingRow(row: TodayRow(entry: .obligation(item("done"))), index: 2, word: "Done")
        let collapsed = TodayPage.visibleActions(actions, expanded: false, replyID: "row_8", leaving: [undo])
        #expect(collapsed.map(\.id) == ["row_0", "row_1", "done", "row_2", "row_3", "row_4", "row_5", "row_8"])
        let all = TodayPage.visibleActions(actions, expanded: true, replyID: "row_8", leaving: [])
        #expect(all.map(\.id) == rows.map(\.id))
        let approval = NeedsYouEntry.albatross(NeedsYouExtra(id: "approval:a", kind: .approval))
        #expect(TodayPage.buttons(for: approval).first?.title == "Review")
        let checkin = NeedsYouEntry.albatross(NeedsYouExtra(id: "c", kind: .checkin))
        #expect(TodayPage.buttons(for: checkin).first?.title == "Check in")
    }

    @Test func preparedReplyUsesOneRowOnlyForAnExactMatch() throws {
        var source = item("reply")
        source.accountID = "a"
        source.threadID = "t"
        source.messageID = "m"
        let json = #"""
        {"_id":"d","accountId":"a","agentId":"agent","threadId":"t","messageId":"m","sender":"Ada","subject":"Confirm","status":"ready","updatedAt":123,"receivedAt":100}
        """#
        let draft = try JSONDecoder().decode(MailAgentDesk.Item.self, from: Data(json.utf8))
        func queue(_ source: ObligationView, _ agents: Set<String> = ["agent"]) -> [TodayAction] {
            TodayPage.actions(rows: [TodayRow(entry: .obligation(source))], decisions: [draft], steps: [], replyAgentIDs: agents)
        }
        #expect(queue(source).map(\.id) == ["reply"])
        if case .row(let row) = queue(source).first { #expect(row.reviewID == "d") }
        #expect(queue(source, []).count == 2)
        var other = item("other")
        other.accountID = "a"
        other.threadID = "t"
        other.messageID = "m"
        let ambiguous = TodayPage.actions(
            rows: [source, other].map { TodayRow(entry: .obligation($0)) },
            decisions: [draft], steps: [], replyAgentIDs: ["agent"]
        )
        #expect(ambiguous.count == 3)
        source.messageID = "new"
        #expect(queue(source).count == 2)
        source.messageID = "m"
        source.accountID = "another"
        #expect(queue(source).count == 2)
    }

    private func item(
        _ id: String,
        kind: ObligationKind = .reply,
        state: ObligationState = .open,
        source: ObligationSource = .mail,
        sourceLabel: String? = nil,
        title: String = "Can you confirm the date?",
        asker: String = "Ada Example",
        due: ObligationDue = .none,
        dueAt: ObligationMillis? = nil,
        workID: String? = nil,
        pushLevel: ObligationPushLevel = .none,
        code: ObligationCode? = nil,
        draftReady: Bool = false,
        createdAt: ObligationMillis = TodayPageTests.now - TodayPageTests.hour,
        closedAt: ObligationMillis? = nil,
        closeReason: ObligationCloseReason? = nil
    ) -> ObligationView {
        ObligationView(
            id: id,
            kind: kind,
            state: state,
            source: source,
            sourceKey: "\(source.rawValue):acct:\(id)",
            sourceLabel: sourceLabel,
            title: title,
            asker: asker,
            due: due,
            dueAt: dueAt,
            workID: workID,
            pushLevel: pushLevel,
            code: code,
            draftReady: draftReady,
            createdAt: createdAt,
            closedAt: closedAt,
            closeReason: closeReason
        )
    }

    private func rows(_ items: [ObligationView], extras: [NeedsYouExtra] = [], cap: Int = TodayPage.needsYouCap) -> TodayRows {
        TodayPage.rows(
            groups: NeedsYouGrouping.groups(items: items, extras: extras, now: Self.now, timezone: Self.tz),
            cap: cap
        )
    }

    private func event(
        _ id: String,
        from: Double,
        to: Double,
        allDay: Bool = false,
        location: String? = nil,
        status: String? = nil
    ) -> TodayScheduleEvent {
        TodayScheduleEvent(
            id: id,
            title: id,
            startAt: Self.now + from * Self.hour,
            endAt: Self.now + to * Self.hour,
            allDay: allDay,
            location: location,
            status: status
        )
    }

    private func lineKeys(_ lines: [TodayScheduleLine]) -> [String] {
        lines.map { line in
            switch line {
            case .open: return "open"
            case .event(let event, let state):
                switch state {
                case .past: return "\(event.id):past"
                case .now: return "\(event.id):now"
                case .next: return "\(event.id):next"
                case .later: return "\(event.id):later"
                }
            }
        }
    }

    private func note(_ items: [ObligationView], _ events: [TodayScheduleEvent], now: ObligationMillis = TodayPageTests.now) -> String {
        let list = rows(items)
        let words = TodayPage.note(
            rows: list.rows,
            open: list.open,
            dueToday: list.dueToday,
            lines: TodayPage.scheduleLines(events, now: now),
            now: now,
            timezone: Self.tz
        )
        return "\(words.lead) \(words.day)"
    }

    // The day of `TODAY_PREVIEW_ITEMS` and `TODAY_PREVIEW_EVENTS`.
    private var fixtureItems: [ObligationView] {
        let pays = (0..<3).map { index in
            item(
                "tp_pay_\(index)",
                kind: .change,
                title: "Your payment of $36.00 could not be processed.",
                asker: "Lumen Hosting",
                due: .today,
                createdAt: Self.now - Double(8 + index * 24) * Self.hour
            )
        }
        return [
            item(
                "tp_flight",
                kind: .change,
                title: "Flight HA 220 now departs at 6:40 PM from gate C12.",
                asker: "Harbor Air",
                pushLevel: .timeSensitive,
                createdAt: Self.now - 40 * 60_000
            ),
            item(
                "tp_rsvp",
                kind: .rsvp,
                source: .calendar,
                sourceLabel: "Vendor review",
                title: "Answer the invitation: Vendor review",
                asker: "Dana Whitfield",
                due: .soon,
                dueAt: Self.now + 26 * Self.hour,
                createdAt: Self.now - 3 * Self.hour
            ),
            item(
                "tp_marin",
                title: "What works for you to send the licensing terms to the press office?",
                asker: "Marin Okafor",
                draftReady: true,
                createdAt: Self.now - 20 * Self.hour
            ),
            item(
                "tp_review",
                kind: .action,
                source: .github,
                sourceLabel: "northwind/web #491",
                title: "Review: Move the invoice export to the new queue",
                asker: "Priya Raman",
                due: .today,
                createdAt: Self.now - 5 * Self.hour
            ),
        ] + pays + [
            item(
                "tp_nda",
                kind: .action,
                title: "Please sign the updated NDA before the kickoff.",
                asker: "Tomás Rivera",
                due: .soon,
                dueAt: Self.now + 2 * Self.day,
                createdAt: Self.now - 3 * Self.hour
            ),
            item(
                "tp_card",
                kind: .change,
                title: "The card ending 4410 expires next month.",
                asker: "Bramble Press",
                createdAt: Self.now - 30 * Self.hour
            ),
            item(
                "tp_slack",
                kind: .action,
                source: .slack,
                sourceLabel: "#finance",
                title: "Can you send the Q3 numbers before the board call?",
                asker: "Sam Lindqvist",
                createdAt: Self.now - 26 * Self.hour
            ),
        ]
    }

    private var fixtureEvents: [TodayScheduleEvent] {
        // An hour of the day is an offset from 11:05 AM.
        let start = -(11 + 5.0 / 60)
        func at(_ title: String, _ from: Double, _ to: Double, _ location: String? = nil) -> TodayScheduleEvent {
            TodayScheduleEvent(
                id: title,
                title: title,
                startAt: Self.now + (start + from) * Self.hour,
                endAt: Self.now + (start + to) * Self.hour,
                location: location
            )
        }
        return [
            at("Team standup", 9.5, 9.75),
            at("Design review", 10.5, 11.5, "Studio"),
            at("Lunch with Mara", 12, 13, "Ostro"),
            at("Board prep", 15, 16, "Room 2"),
            at("Squash", 19, 20),
        ]
    }

    // MARK: - The rows of the list

    @Test func theNoticesOfOneSenderShareARowAndTwoQuestionsDoNot() {
        let list = rows([
            item("a", kind: .change, title: "Payment failed.", asker: "Lumen Hosting"),
            item("b", kind: .change, title: "Payment failed again.", asker: "lumen hosting", createdAt: Self.now - 2 * Self.hour),
            item("c", asker: "Marin"),
            item("d", asker: "Marin", createdAt: Self.now - 3 * Self.hour),
        ])
        #expect(list.open == 3)
        #expect(list.rows.map(\.id) == ["c", "d", "a"])
        #expect(list.rows.map(\.otherIDs) == [[], [], ["b"]])
    }

    @Test func theCapCountsRowsAndTheRestIsACount() {
        let list = rows((0..<8).map { item("r\($0)") }, cap: 6)
        #expect(list.rows.count == 6)
        #expect(list.more == 2)
        #expect(list.open == 8)
    }

    @Test func dueTodayLeadsThenAQuestionComesBeforeANoticeWithADueWord() {
        let list = rows([
            item("notice", kind: .change, due: .soon),
            item("question"),
            item("today", kind: .action, asker: "Sam", due: .today),
        ])
        #expect(list.rows.map(\.id) == ["today", "question", "notice"])
    }

    @Test func waitingOnOthersAndClosedItemsAreNotOnTheList() {
        let list = rows([
            item("wait", kind: .waiting),
            item("closed", state: .done, closedAt: Self.now - 1_000, closeReason: .userDone),
        ])
        #expect(list.rows.isEmpty)
        #expect(list.open == 0)
    }

    @Test func aRowThatLeavesKeepsItsPlaceAndComesBackOnce() {
        let list = rows([item("a"), item("b", createdAt: Self.now - 2 * Self.hour)])
        let gone = TodayRow(entry: .obligation(item("gone")))
        let leaving = TodayLeavingRow(row: gone, index: 1, word: "Done")
        #expect(TodayPage.rowsInView(list.rows, leaving: leaving).map(\.id) == ["a", "gone", "b"])
        #expect(TodayPage.rowsInView(list.rows, leaving: nil).map(\.id) == ["a", "b"])
        // Undo: the row is on the list again, so it does not show twice.
        let back = TodayLeavingRow(row: list.rows[0], index: 1, word: "Done")
        #expect(TodayPage.rowsInView(list.rows, leaving: back).map(\.id) == ["a", "b"])
    }

    // MARK: - The schedule

    @Test func eachEventHasItsStateAndALongOpenStretchHasALine() {
        let lines = TodayPage.scheduleLines(
            [event("past", from: -3, to: -2), event("now", from: -0.5, to: 0.5), event("next", from: 3, to: 4), event("later", from: 4, to: 5)],
            now: Self.now
        )
        #expect(lineKeys(lines) == ["past:past", "now:now", "open", "next:next", "later:later"])
    }

    @Test func aCancelledEventLeavesTheDayAndAnAllDayEventHasItsOwnPlace() {
        let lines = TodayPage.scheduleLines(
            [event("gone", from: 1, to: 2, status: "cancelled"), event("all", from: -11, to: 13, allDay: true)],
            now: Self.now
        )
        #expect(lines.isEmpty)
        #expect(TodayPage.allDayEvents([event("all", from: -11, to: 13, allDay: true)]).map(\.id) == ["all"])
    }

    @Test func aTimeReadsAsAPersonSaysIt() {
        // 12 PM, 3 PM, and 9:30 AM on October 28, 2026, in Los Angeles.
        #expect(TodayPage.clockLabel(1_793_214_000_000, timezone: Self.tz) == "12 PM")
        #expect(TodayPage.clockLabel(1_793_224_800_000, timezone: Self.tz) == "3 PM")
        #expect(TodayPage.clockLabel(1_793_205_000_000, timezone: Self.tz) == "9:30 AM")
    }

    // MARK: - The note

    @Test func theFixtureDaySaysTheNewsTheCountAndWhatIsNext() {
        #expect(note(fixtureItems, fixtureEvents) ==
            "8 things need you, 3 of them today. Start with Harbor Air. Design review ends at 11:30 AM. Lunch with Mara is next, at 12 PM.")
    }

    @Test func itNeverPromisesATimeThatHasPassed() {
        #expect(note([], fixtureEvents, now: Self.now + 10 * Self.hour) ==
            "Nothing needs you right now. Your calendar is clear for the rest of today.")
    }

    @Test func anEmptyDaySaysSo() {
        #expect(note([], []) == "Nothing needs you right now. Nothing is on your calendar today.")
    }

    @Test func oneItemAndOneSenderWithManyNoticesReadAsOneThingToStart() {
        #expect(note([item("r", asker: "Marin")], []).hasPrefix("One thing needs you. Start with Marin."))
        let notices = note(
            [
                item("a", kind: .change, title: "Failed.", asker: "Stripe"),
                item("b", kind: .change, title: "Failed.", asker: "Stripe", createdAt: Self.now - 2 * Self.hour),
            ],
            []
        )
        #expect(notices.hasPrefix("One thing needs you. Start with Stripe. Nothing is"))
    }

    @Test func aNextEventSoonCountsTheMinutes() {
        let standup = event("Standup", from: 0.25, to: 0.5)
        #expect(note([], [standup]).hasSuffix("Standup starts in 15 minutes."))
    }

    @Test func theFirstWordsFollowTheKindOfTheFirstRow() {
        let extra = NeedsYouExtra(id: "approval:1", kind: .approval, title: "Send the terms")
        #expect(TodayPage.note(
            rows: rows([], extras: [extra]).rows,
            open: 1,
            dueToday: 1,
            lines: [],
            now: Self.now,
            timezone: Self.tz
        ).lead == "One thing needs you. Start with the approval for an Albatross.")
        #expect(note([item("c", kind: .code, asker: "Northwind")], []).hasPrefix("One thing needs you. Start with Northwind."))
    }

    // MARK: - The words of a row

    private func titles(_ obligation: ObligationView) -> [String] {
        TodayPage.buttons(for: .obligation(obligation)).map(\.title)
    }

    @Test func theFirstActionHasAWordFromFixedRules() {
        #expect(titles(item("a")) == ["Reply", "Done"])
        #expect(titles(item("b", draftReady: true)) == ["Open draft", "Done"])
        #expect(titles(item("c", kind: .rsvp, source: .calendar)) == ["Accept", "Decline"])
        #expect(titles(item("d", kind: .code)) == ["Copy code", "Done"])
        #expect(titles(item("e", kind: .action, source: .github, title: "Review: Move the export")) == ["Review", "Done"])
        #expect(titles(item("f", kind: .change, title: "Flight moved.")) == ["Check impact", "Done"])
        #expect(titles(item("g", kind: .action, source: .slack, title: "Send the numbers.")) == ["Open", "Done"])
        #expect(titles(item("h", kind: .action, source: .slack, workID: "w1")) == ["Open work", "Done"])
        // "Reviewer" is not a word of its own.
        #expect(titles(item("i", kind: .change, title: "Reviewer changed.")) == ["Check impact", "Done"])
        #expect(TodayPage.buttons(for: .obligation(item("j", kind: .code)), copied: true).first?.title == "Copied")
    }

    @Test func onlyTheFirstActionIsPrimaryAndALaterMenuSkipsACode() {
        let buttons = TodayPage.buttons(for: .obligation(item("a")))
        #expect(buttons.map(\.isPrimary) == [true, false])
        #expect(TodayPage.showsLater(.obligation(item("a"))))
        #expect(!TodayPage.showsLater(.obligation(item("b", kind: .code))))
        let extra = NeedsYouEntry.albatross(NeedsYouExtra(id: "question:1", kind: .question))
        #expect(!TodayPage.showsLater(extra))
        #expect(TodayPage.buttons(for: extra).map(\.title) == ["Answer"])
    }

    // An answer to an invitation goes to other people, so it asks first.
    @Test func anInvitationAnswerNamesTheTimeAndWhoGetsIt() {
        var invitation = item("rsvp", kind: .rsvp, source: .calendar, asker: "Dana Osei")
        let row = TodayRow(entry: .obligation(invitation))
        let yes = TodayInvitationAnswer(row: row, index: 0, response: .yes)
        #expect(yes.verb == "Accept")
        #expect(yes.message(timezone: Self.tz)
            == "Dana gets your answer. You cannot undo it. If the event repeats, the answer is for every date.")
        // The list can read again while the question is open.
        #expect(yes.isCurrent(invitation))
        #expect(!yes.isCurrent(nil))
        var moved = invitation
        moved.eventStart = Self.now + Self.hour
        #expect(!yes.isCurrent(moved))
        // The same name can hide another address.
        var other = invitation
        other.askerAddress = "dana@other.example"
        #expect(!yes.isCurrent(other))
        #expect(TodayInvitationAnswer(row: TodayRow(entry: .obligation(other)), index: 0, response: .yes)
            .message(timezone: Self.tz).hasPrefix("Dana (dana@other.example) gets your answer."))
        invitation.eventStart = Self.now
        let timed = TodayInvitationAnswer(row: TodayRow(entry: .obligation(invitation)), index: 0, response: .no)
        #expect(timed.verb == "Decline")
        #expect(timed.word == "Declined")
        #expect(timed.message(timezone: Self.tz).contains(" at \(TodayPage.clockLabel(Self.now, timezone: Self.tz)). Dana"))
        #expect(TodayLeavingRow(row: row, index: 0, word: "Done").canUndo)
    }

    // The server answers the newest mail of an item, and not the mail that the
    // person had open.
    @Test func aReplyKeepsTheMailThatItAnswers() {
        let first = item("reply", kind: .reply, source: .mail, asker: "Dana Osei")
        var newer = first
        newer.messageID = "m-2"
        newer.asker = "Priya Patel"
        #expect(TodayReplyTarget(first) == TodayReplyTarget(first))
        #expect(TodayReplyTarget(first) != TodayReplyTarget(newer))
        #expect(TodayReplyTarget.changedNote(asker: newer.asker).contains("The reply now goes to Priya."))
    }

    @Test func theReplyCardSaysTheRealDelay() {
        #expect(TodayReplyTarget.sendNote(undoSeconds: nil) == "Sends in the thread.")
        #expect(TodayReplyTarget.sendNote(undoSeconds: 0) == "Sends in the thread at once. You cannot undo it.")
        #expect(TodayReplyTarget.sendNote(undoSeconds: 5) == "Sends in the thread. Undo for 5 seconds.")
        #expect(TodayReplyTarget.sendNote(undoSeconds: 60) == "Sends in the thread. Undo for 1 minute.")
        #expect(TodayReplyTarget.sendNote(undoSeconds: 300) == "Sends in the thread. Undo for 5 minutes.")
    }

    // Two quick Dones: each row keeps its place and its own Undo.
    @MainActor
    @Test func twoClosedRowsKeepTwoUndos() async throws {
        let rows = (0..<3).map { TodayRow(entry: .obligation(item("row_\($0)", kind: .action, source: .mail, asker: "Dana Osei"))) }
        let gone = TodayLeavingRows()
        gone.put(TodayLeavingRow(row: rows[1], index: 1, word: "Done", isClosing: true))
        gone.put(TodayLeavingRow(row: rows[0], index: 0, word: "Done"))
        #expect(gone.row(id: "row_0")?.canUndo == true)
        #expect(gone.row(id: "row_1")?.isClosing == true)
        let visible = TodayPage.visibleActions([.row(rows[2])], expanded: false, replyID: nil, leaving: gone.rows)
        #expect(visible.map(\.id) == ["row_0", "row_1", "row_2"])
        gone.put(TodayLeavingRow(row: rows[0], index: 0, word: "Done"), until: 0)
        for _ in 0..<100 where gone.row(id: "row_0") != nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(gone.rows.map(\.row.id) == ["row_1"])
        gone.clear()
        #expect(gone.rows.isEmpty)
    }

    @Test func anEmptyDayHasNoScheduleOnHome() {
        #expect(!TodayPage.showsSchedule([], didLoad: true))
        #expect(TodayPage.showsSchedule([], didLoad: false))
        let event = TodayScheduleEvent(id: "e", title: "Standup", startAt: Self.now, endAt: Self.now + Self.hour)
        #expect(TodayPage.showsSchedule([event], didLoad: true))
        let gone = TodayScheduleEvent(id: "x", title: "Retro", startAt: Self.now, endAt: Self.now + Self.hour, status: "cancelled")
        #expect(!TodayPage.showsSchedule([gone], didLoad: true))
    }

    @Test func aScheduleLineShowsItsCallOrItsPreparation() throws {
        let call = try #require(URL(string: "https://meet.example/room"))
        let plain = try #require(URL(string: "http://meet.example/room"))
        let soon = 5 * NeedsYouClock.minuteMillis
        let later = 2 * NeedsYouClock.hourMillis
        #expect(TodayPage.scheduleAction(state: .now, callURL: call, startsIn: -soon) == .join)
        #expect(TodayPage.scheduleAction(state: .now, callURL: nil, startsIn: -soon) == nil)
        #expect(TodayPage.scheduleAction(state: .next, callURL: call, startsIn: soon) == .join)
        #expect(TodayPage.scheduleAction(state: .next, callURL: call, startsIn: later) == .prepare)
        #expect(TodayPage.scheduleAction(state: .next, callURL: plain, startsIn: soon) == .prepare)
        #expect(TodayPage.scheduleAction(state: .later, callURL: call, startsIn: later) == nil)
        #expect(TodayPage.scheduleAction(state: .past, callURL: call, startsIn: -later) == nil)
    }

    @Test func aDueWordReadsAsASentence() {
        #expect(TodayPage.dueSentenceWord(kind: .action, text: "Today") == "Due today")
        #expect(TodayPage.dueSentenceWord(kind: .action, text: "Fri") == "Due Friday")
        #expect(TodayPage.dueSentenceWord(kind: .rsvp, text: "Tomorrow 1:05 PM") == "Starts tomorrow, 1:05 PM")
        #expect(TodayPage.dueSentenceWord(kind: .prepare, text: "Nov 16") == "Starts Nov 16")
        #expect(TodayPage.dueSentenceWord(kind: .code, text: "8 min") == "8 min")
        #expect(TodayPage.dueSentenceWord(kind: .action, text: "") == "")
    }

    @Test func theRowWordsNameThePlaceAndTheStatus() {
        let urgent = TodayPage.words(
            for: TodayRow(entry: .obligation(item("a", kind: .change, title: "Flight moved.", asker: "Harbor Air", pushLevel: .timeSensitive))),
            now: Self.now,
            timezone: Self.tz
        )
        #expect(urgent.status == "Urgent")
        #expect(urgent.statusTone == .tag)

        let review = TodayPage.words(
            for: TodayRow(entry: .obligation(item("b", kind: .action, source: .github, sourceLabel: "northwind/web #491", title: "Review: Move the export", due: .today))),
            now: Self.now,
            timezone: Self.tz
        )
        #expect(review.place == "northwind/web #491")
        #expect(review.status == "Due today")
        #expect(review.statusTone == .hot)

        // The line already names the place, so the words do not say it twice.
        let invite = TodayPage.words(
            for: TodayRow(entry: .obligation(item("c", kind: .rsvp, source: .calendar, sourceLabel: "Vendor review", title: "Answer the invitation: Vendor review"))),
            now: Self.now,
            timezone: Self.tz
        )
        #expect(invite.place == "")

        let list = rows([
            item("d", kind: .change, title: "Failed.", asker: "Lumen Hosting"),
            item("e", kind: .change, title: "Failed.", asker: "Lumen Hosting", createdAt: Self.now - 2 * Self.hour),
            item("f", kind: .change, title: "Failed.", asker: "Lumen Hosting", createdAt: Self.now - 3 * Self.hour),
        ])
        #expect(TodayPage.words(for: list.rows[0], now: Self.now, timezone: Self.tz).place == "3 notices")
    }

    @Test func anOpenCodeShowsItsDigits() {
        let words = TodayPage.words(
            for: TodayRow(entry: .obligation(item("a", kind: .code, code: ObligationCode(value: "482913", expiresAt: Self.now + 480_000)))),
            now: Self.now,
            timezone: Self.tz
        )
        #expect(words.code == "482 913")
        #expect(words.status == "8 min")
        #expect(TodayPage.accessibilityLabel(words).contains("Verification code 482 913"))
    }

    @Test func theLeadIsInitialsForAPersonAndAGlyphForASystem() {
        #expect(TodayPage.lead(for: .obligation(item("a", kind: .change, asker: "Harbor Air"))) == .initials(name: "Harbor Air", seed: "Harbor Air"))
        #expect(TodayPage.lead(for: .obligation(item("b", kind: .code))) == .glyph("key"))
        #expect(TodayPage.lead(for: .obligation(item("c", kind: .action, source: .bitbucket))) == .glyph(NeedsYouPresentation.sourceGlyph(.bitbucket)))
        #expect(TodayPage.sourceBadge(for: .obligation(item("d"))) == nil)
        #expect(TodayPage.sourceBadge(for: .obligation(item("e", source: .github))) == NeedsYouPresentation.sourceGlyph(.github))
    }

    @Test func theRowLineLeavesOutWhatTheFirstActionSays() {
        #expect(TodayPage.rowLine("Review: Move the export") == "Move the export")
        #expect(TodayPage.rowLine("Answer the invitation: Vendor review") == "Invitation: Vendor review")
        #expect(TodayPage.rowLine("Can you review the plan?") == "Can you review the plan?")
        #expect(TodayPage.rowLine("The payment failed.") == "The payment failed")
    }

    @Test func aLongGapBeforeTheNextEventSaysSo() {
        let squash = event("Squash", from: 3, to: 4)
        #expect(note([], [squash]).contains("No more events until Squash at"))
    }

    // MARK: - The page

    @Test func theLivePageIsForAUserInTheFlagOnTheCurrentEdition() {
        #expect(TodayPage.showsLivePage(enabled: true, showsLatestEdition: true))
        #expect(!TodayPage.showsLivePage(enabled: true, showsLatestEdition: false))
        #expect(!TodayPage.showsLivePage(enabled: false, showsLatestEdition: true))
    }

    @Test func theColumnsAndTheActionsFollowTheWebWidths() {
        #expect(!TodayPage.usesColumns(pageWidth: 859))
        #expect(TodayPage.usesColumns(pageWidth: 860))
        #expect(TodayPage.listWidth(pageWidth: 400) == 400)
        #expect(TodayPage.listWidth(pageWidth: 1_000, asideWidth: 288) == 664)
        #expect(!TodayPage.actionsBeside(listWidth: 559, isAccessibilitySize: false))
        #expect(TodayPage.actionsBeside(listWidth: 560, isAccessibilitySize: false))
        #expect(!TodayPage.actionsBeside(listWidth: 900, isAccessibilitySize: true))
    }

    @Test @MainActor func theArtStaysBigInsideItsShareOfTheViewport() {
        // A phone: the width leads, and the share caps it.
        #expect(abs(TodayLiveMasthead.paintingHeight(width: 353, viewportHeight: 852) - 218.86) < 0.01)
        #expect(abs(TodayLiveMasthead.paintingHeight(width: 700, viewportHeight: 1_000) - 340) < 0.01)
        // A wide page stays in the band of 260 to 360 points.
        #expect(TodayLiveMasthead.paintingHeight(width: 1_000, viewportHeight: 500) == 260)
        #expect(TodayLiveMasthead.paintingHeight(width: 1_000, viewportHeight: 2_000) == 360)
        // A short screen never takes the painting under its floor.
        #expect(TodayLiveMasthead.paintingHeight(width: 320, viewportHeight: 400) == 192)
    }

    // MARK: - Worth knowing

    @Test func theFactsDecodeAndAnOlderEditionHasNone() throws {
        let edition = try #require(DailyReportModel(json: .object([
            "_id": .string("r1"),
            "generatedAt": .number(1_793_210_700_000),
            "worthKnowing": .array([
                .object(["title": .string("Northwind renews on November 12."), "line": .string("The seat price rises 8 percent.")]),
                .object(["line": .string("A fact with no title is left out.")]),
            ]),
        ])))
        #expect(edition.worthKnowing.map(\.title) == ["Northwind renews on November 12."])
        #expect(edition.worthKnowing.first?.line == "The seat price rises 8 percent.")

        let older = try #require(DailyReportModel(json: .object(["_id": .string("r0")])))
        #expect(older.worthKnowing.isEmpty)

        // A saved snapshot keeps the facts, and an old snapshot keeps decoding.
        let data = try JSONEncoder().encode(edition)
        let decoded = try JSONDecoder().decode(DailyReportModel.self, from: data)
        #expect(decoded.worthKnowing == edition.worthKnowing)
        let oldData = try JSONEncoder().encode(older)
        #expect(try JSONDecoder().decode(DailyReportModel.self, from: oldData).worthKnowing.isEmpty)
    }

    // MARK: - The replies on Home

    @MainActor
    @Test func aReplyOnHomeOutlivesALookAtTheMail() {
        let replies = TodayReplyDrafts()
        let mail = item("reply", asker: "Dana Osei")
        #expect(replies.open(mail))
        replies.prepared("Friday works.", for: "reply", target: TodayReplyTarget(mail))
        replies.edit("reply", body: "Friday works. Call the desk.")
        // Another row, and then this one again: the words are there.
        #expect(replies.open(item("other")))
        #expect(!replies.open(mail))
        #expect(replies.card("reply")?.body == "Friday works. Call the desk.")
        // The words of the server come late. They do not replace the person's words.
        replies.prepared("Other words.", for: "reply", target: TodayReplyTarget(mail))
        #expect(replies.card("reply")?.body == "Friday works. Call the desk.")
        replies.remove("reply")
        #expect(replies.card("reply") == nil && replies.openID == nil)
        replies.clear()
        #expect(replies.card("other") == nil)
    }

    @MainActor
    @Test func preparedWordsBelongToTheMailThatTheyAnswer() {
        let replies = TodayReplyDrafts()
        let mail = item("reply", asker: "Dana Osei")
        var newer = mail
        newer.messageID = "m-2"
        newer.asker = "Priya Patel"
        #expect(replies.open(mail))
        // A newer mail came before the words: the old ones do not fill its card.
        #expect(replies.open(newer))
        replies.prepared("Yes, Dana.", for: "reply", target: TodayReplyTarget(mail))
        #expect(replies.card("reply")?.status == .loading)
        replies.prepared("Yes, Priya.", for: "reply", target: TodayReplyTarget(newer))
        #expect(replies.card("reply")?.body == "Yes, Priya.")
        // Nobody changed these words, so the next mail gets its own.
        #expect(replies.open(mail))
        replies.prepared(nil, for: "reply", target: TodayReplyTarget(mail))
        #expect(replies.card("reply")?.status == .failed)
        replies.edit("reply", body: "I will call you.")
        #expect(!replies.open(newer))
        #expect(replies.card("reply")?.target == TodayReplyTarget(mail))
        replies.retarget(newer)
        #expect(replies.card("reply")?.target == TodayReplyTarget(newer))
        #expect(replies.card("reply")?.body == "I will call you.")
    }

    @Test func aListThatDidNotRefreshSaysSo() {
        #expect(TodayPage.listProblem(loaded: true, error: nil) == nil)
        #expect(TodayPage.listProblem(loaded: true, error: "down") == "This list did not refresh. It can be out of date.")
        #expect(TodayPage.listProblem(loaded: false, error: "down") == "Needs you did not load.")
    }
}
