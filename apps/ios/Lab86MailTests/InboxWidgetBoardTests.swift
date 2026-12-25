import Foundation
import Testing
@testable import Lab86Mail

// Invented people and mail only.
private let start = Date(timeIntervalSince1970: 1_798_192_800) // Fri Dec 25 2026, 10:00 in UTC
private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}
private let english = Locale(identifier: "en_US")
private let minute: TimeInterval = 60
private let hour: TimeInterval = 3_600
private func ms(_ date: Date) -> Double { date.timeIntervalSince1970 * 1000 }

private func letter(
    _ id: String, group: WidgetInboxRow.Group = .reply, title: String = "Confirm the delivery", detail: String? = nil,
    account: String = "work", age: TimeInterval = hour, due: WidgetInboxRow.Due? = nil, dueSetAt: Date? = nil, dueAt: Date? = nil,
    action: WidgetInboxRow.Action? = .done
) -> WidgetInboxRow {
    WidgetInboxRow(
        id: "\(account):\(id)", accountId: account, threadId: id, group: group, sender: "Nadia Fields", title: title,
        detail: detail, date: ms(start.addingTimeInterval(-age)), due: due, dueSetAt: dueSetAt.map(ms), dueAt: dueAt.map(ms),
        action: action, obligationId: action == .done ? "ob-\(id)" : nil
    )
}

private func page(
    _ rows: [WidgetInboxRow], scope: WidgetInboxScope = .needsReply, available: Bool = true, more: Bool = false,
    readAt: Date = start, accounts: [WidgetInboxPage.Choice] = [.init(id: "work", name: "Studio"), .init(id: "home", name: "Home")]
) -> WidgetInboxPage {
    WidgetInboxPage(
        version: 1, scope: scope.key, available: available, generatedAt: ms(readAt),
        count: rows.count { $0.group == .reply || scope == .main }, more: more, rows: rows,
        accounts: accounts, areas: [.init(id: "area-1", name: "Kitchen")]
    )
}

private func boards(
    _ page: WidgetInboxPage, scope: WidgetInboxScope = .needsReply, closes: [WidgetInboxClose] = [],
    hidden: Set<String> = [], now: Date = start
) -> [WidgetInboxBoard] {
    WidgetInboxBoard.boards(page: page, scope: scope, closes: closes, hiddenByApp: hidden, now: now, calendar: utc)
}

/// Done in the "Needs reply" widget, `after` seconds from the start.
private func pressed(_ row: WidgetInboxRow, _ after: TimeInterval = 0, state: WidgetInboxClose.State = .sending) -> WidgetInboxClose {
    var close = WidgetInboxClose(row: row, scope: .needsReply, startedAt: start.addingTimeInterval(after))
    close.state = state
    return close
}

struct InboxWidgetBoardTests {
    @Test
    func theServerAnswerDecodesAndUnknownKeysAreSafe() throws {
        let json = """
        {"version":1,"scope":"needs_reply","available":true,"generatedAt":1798192800000,"count":1,"more":false,"later":"x",
         "rows":[{"id":"work:t1","accountId":"work","threadId":"t1","messageId":"m1","group":"reply","sender":"Nadia Fields",
                  "title":"Confirm","date":1798189200000,"unread":true,"due":"today","action":"done","obligationId":"ob-1"}],
         "accounts":[{"id":"work","name":"Studio"}],"areas":[]}
        """
        let page = try JSONDecoder().decode(WidgetInboxPage.self, from: Data(json.utf8))
        let row = try #require(page.rows.first)
        #expect(row.due == .today)
        #expect(row.link()?.absoluteString == "lab86://thread?account=work&thread=t1&message=m1")
        #expect(row.link(reply: true)?.absoluteString.hasSuffix("&reply=1") == true)
    }

    @Test
    func aScopeSurvivesItsKey() {
        for scope in [WidgetInboxScope.needsReply, .main, .account("a:b/c"), .area("area-1")] {
            #expect(WidgetInboxScope(key: scope.key) == scope)
        }
        #expect(WidgetInboxScope(key: "account:") == nil)
        #expect(WidgetInboxScope(key: "folder:x") == nil)
    }

    @Test
    func theOrderOfTheServerStays() {
        let board = boards(page([letter("due", due: .today), letter("old", age: 90 * hour), letter("new", group: .new, action: .archive)]))[0]
        #expect(board.items.map(\.row.threadId) == ["due", "old", "new"])
        #expect(board.count == 2)
        #expect(board.status == .items)
        #expect(board.hasReplies)
        #expect(board.relevance == 80)
    }

    @Test
    func accountNamesShowOnlyWhenTheyHelp() {
        #expect(boards(page([letter("a")]))[0].accountNames["work"] == "Studio")
        #expect(boards(page([letter("a")], scope: .account("work")), scope: .account("work"))[0].accountNames.isEmpty)
        #expect(boards(page([letter("a")], accounts: [.init(id: "work", name: "Studio")]))[0].accountNames.isEmpty)
        #expect(boards(page([letter("a")], scope: .account("home")), scope: .account("home"))[0].title == "Home")
        #expect(boards(page([letter("a")], scope: .area("area-1")), scope: .area("area-1"))[0].title == "Kitchen")
    }

    @Test
    func aPressShowsUndoForTenSecondsAndThenTheNextLetter() throws {
        let rows = [letter("first"), letter("second")]
        let timeline = boards(page(rows), closes: [pressed(rows[0], state: .sent)])
        #expect(timeline[0].items.map(\.phase) == [.closed, .open])
        #expect(timeline[0].count == 1)
        let after = try #require(timeline.first { $0.date == start.addingTimeInterval(10) })
        #expect(after.items.map(\.row.threadId) == ["second"])
        #expect(after.count == 1)
    }

    @Test
    func undoStaysWhenAReadComesBackWithoutTheRow() {
        let closed = pressed(letter("first"))
        let board = boards(page([letter("second")]), closes: [closed])[0]
        #expect(board.items.map(\.row.threadId) == ["first", "second"])
        #expect(board.items[0].phase == .closed)
        // The person pressed Done in this widget, not in the one for an Area.
        let area = WidgetInboxScope.area("area-1")
        #expect(boards(page([letter("second")], scope: area), scope: area, closes: [closed])[0].items.map(\.row.threadId) == ["second"])
    }

    @Test
    func aRowGoesOnlyWhenTheServerDidTheWork() {
        func board(_ state: WidgetInboxClose.State, _ row: WidgetInboxRow = letter("first")) -> WidgetInboxBoard {
            boards(page([row]), closes: [pressed(row, -30, state: state)])[0]
        }
        #expect(board(.sent).status == .clear)
        #expect(board(.sending).items.map(\.note) == ["Not sent yet"])
        #expect(board(.sending).count == 1)
        #expect(board(.refused).items.map(\.note) == ["Not done"])
        #expect(board(.refused, letter("new", group: .new, action: .archive)).items.map(\.note) == ["Not archived"])
    }

    @Test
    func theResultHasTheWordOfTheButton() {
        func words(_ action: WidgetInboxRow.Action) -> [String] {
            let row = letter("first", group: action == .archive ? .new : .reply, action: action)
            return boards(page([row]), closes: [pressed(row)])[0].items.map(\.closedWord)
        }
        #expect(words(.done) == ["Done"])
        #expect(words(.archive) == ["Archived"])
    }

    @Test
    func aTitleHasNoMoreLinesThanWords() {
        // One line more, and a word that is too wide breaks: "Albatros" and then "s".
        #expect(WidgetInboxBoard.titleLines("Open Albatross") == 2)
        #expect(WidgetInboxBoard.titleLines("Inbox") == 1)
        #expect(WidgetInboxBoard.titleLines("Nothing needs a reply") == 3)
    }

    @Test
    func aNewMessageInAClosedConversationShows() {
        let close = pressed(letter("first"), -5 * minute, state: .sent)
        let board = boards(page([letter("first", age: minute)]), closes: [close])[0]
        #expect(board.items.map(\.phase) == [.open])
    }

    @Test
    func aRowThatTheAppArchivedStaysAway() {
        let board = boards(page([letter("first"), letter("second")]), hidden: ["work:first"])[0]
        #expect(board.items.map(\.row.threadId) == ["second"])
    }

    @Test
    func aSignInCodeNeverShows() {
        let rows = [
            letter("subject", group: .new, title: "Your verification code is 482913"),
            letter("text", group: .new, title: "Sign in", detail: "Use 482 913 to log in"),
            letter("order", group: .new, title: "Order 48291 has shipped"),
        ]
        #expect(boards(page(rows))[0].items.map(\.row.threadId) == ["order"])
        for text in ["Your code is 482913", "Login code: G7K2Q9", "KTX-RWM is your confirmation code", "Use 4821 as your passcode",
                     "G-482913 is your verification code", "MFA 482913", "Enter 482910 to confirm your identity", "482 910 to verify it's you", "482910",
                     "Your verification code is #482913", "Your code is #482913", "Northwind sign-in code: # 482 913", "#482913 is your code",
                     "Your code: 4 8 2 9 1 3", "Your code is KXRTWM", "KXRTWM is your Northwind code", "Enter KXRTWM to confirm your identity",
                     "Your code is a7k2q9",
                     "Your Northwind code. Thank you for the visit today, and here is the number that you asked for: 482913"] {
            #expect(OneTimeCodeText.hasCode("Harbor Bank", text, nil), "\(text)")
        }
        // Some senders put the code in the name.
        #expect(OneTimeCodeText.hasCode("Harbor code 482913", "Sign in", nil))
        for text in ["Invoice 2041 is ready", "Review the code for the kitchen page", "Gate #4821 opens at 9",
                     "Confirm order 48213 for Friday", "Use the 2026 plan", "Booking confirmation for 14 March 2026",
                     "Code review for the garden plan (#4821)", "Order confirmation #48213", "Ticket #4821: the sign-in page is slow",
                     "The code is LIVE now, order #48213", "PLEASE confirm your address for the tiles"] {
            #expect(!OneTimeCodeText.hasCode("Owen Marsh", text, nil), "\(text)")
        }
    }

    @Test
    func emptyAndGoneAreDifferent() {
        #expect(boards(page([]))[0].status == .clear)
        #expect(boards(page([], available: false))[0].status == .gone)
    }

    @Test
    func theBoardChangesByItselfAtDueTimesAtMidnightAndWhenItIsOld() throws {
        let timeline = boards(page([letter("due", dueAt: start.addingTimeInterval(hour))]))
        #expect(timeline.map(\.date) == timeline.map(\.date).sorted())
        #expect(timeline[0].items[0].row.dueText(at: timeline[0].date, calendar: utc, locale: english)?.hasPrefix("Due 11") == true)
        let late = try #require(timeline.first { $0.date > start.addingTimeInterval(hour) })
        #expect(late.items[0].row.dueText(at: late.date, calendar: utc, locale: english)?.hasPrefix("Was due 11") == true)
        #expect(timeline.contains { $0.date == utc.startOfDay(for: start.addingTimeInterval(24 * hour)) })
        #expect(!timeline[0].isStale)
        #expect(timeline.first { $0.date == start.addingTimeInterval(2 * hour) }?.isStale == true)
    }

    @Test
    func dueTodayIsTrueOnlyOnTheDayOfTheAnswer() {
        func due(_ setAt: Date?, now: Date = start) -> WidgetInboxRow.Due? {
            boards(page([letter("a", due: .today, dueSetAt: setAt)], readAt: now), now: now)[0].items[0].row.due
        }
        #expect(due(start.addingTimeInterval(-hour)) == .today)
        // 11 PM yesterday, eleven hours ago.
        #expect(due(start.addingTimeInterval(-11 * hour)) == .soon)
        // An older server sends no time, so the day of the read counts.
        #expect(due(nil) == .today)
        // At midnight, the same timeline stops the words.
        let timeline = boards(page([letter("a", due: .today, dueSetAt: start)]))
        let midnight = timeline.first { $0.date == utc.startOfDay(for: start.addingTimeInterval(24 * hour)) }
        #expect(midnight?.items[0].row.due == .soon)
        #expect(midnight?.relevance == 40)
        // A real time stays, so a late row can say when it was due.
        let timed = boards(page([letter("a", due: .today, dueAt: start.addingTimeInterval(-24 * hour))]))[0]
        #expect(timed.items[0].row.dueText(at: start, calendar: utc, locale: english) == "Was due yesterday")
    }

    @Test
    func theDueWordsAreShortAndTrue() {
        func words(_ dueAt: TimeInterval?, _ due: WidgetInboxRow.Due? = nil) -> String? {
            letter("a", due: due, dueAt: dueAt.map(start.addingTimeInterval)).dueText(at: start, calendar: utc, locale: english)
        }
        #expect(words(nil) == nil)
        #expect(words(nil, .soon) == nil)
        #expect(words(nil, .today) == "Due today")
        // 23:59 is a day without a time.
        #expect(words(14 * hour - minute) == "Due today")
        #expect(words(24 * hour) == "Due tomorrow")
        #expect(words(3 * 24 * hour) == "Due Monday")
        #expect(words(10 * 24 * hour) == "Due Jan 4")
        #expect(words(-24 * hour) == "Was due yesterday")
        #expect(letter("a", age: 24 * hour).sentText(at: start, calendar: utc, locale: english) == "Yesterday")
        // A space in a time can be a narrow one.
        func time(_ offset: TimeInterval, _ region: String) -> String {
            WidgetInboxRow.time(start.addingTimeInterval(offset), utc, Locale(identifier: region)).filter { !$0.isWhitespace }
        }
        #expect(time(0, "en_US") == "10AM")
        #expect(time(5 * minute, "en_US") == "10:05AM")
        #expect(time(0, "en_GB") == "10:00")
    }

    @Test
    func theLockScreenLineSaysOneThing() {
        #expect(boards(page([letter("a")]))[0].lockLine == "1 needs a reply")
        #expect(boards(page([letter("a"), letter("b")]))[0].lockLine == "2 need a reply")
        #expect(boards(page([letter("a")], more: true))[0].lockLine == "1+ need a reply")
        #expect(boards(page([letter("a", group: .new)]))[0].lockLine == "New mail in Main")
        #expect(boards(page([letter("a", group: .new)], scope: .main), scope: .main)[0].lockLine == "1 unread in Main")
        #expect(boards(page([]))[0].lockLine == "Nothing needs a reply")
        // The read stops at thirty conversations, so older mail in Main can be unread.
        #expect(boards(page([], scope: .main, more: true), scope: .main)[0].lockLine == "No new mail in Main")
        #expect(WidgetInboxBoard.message(.signIn, scope: .main, date: start).lockLine == "Open Albatross")
        #expect(boards(page([letter("a")]), closes: [pressed(letter("a"))])[0].lockLine == "Nothing needs a reply")
    }

    @Test
    func anOldReadSaysWhenItWas() {
        // The words use the time zone of the phone, so only the start is the same everywhere.
        let old = start.addingTimeInterval(-3 * 24 * hour)
        let clear = boards(page([], readAt: old))[0]
        #expect(clear.isStale)
        #expect(clear.readText?.contains(":") == false)
        #expect(clear.lockLine.hasPrefix("Checked "))
        #expect(clear.clearTitle == "Nothing needed a reply")
        #expect(boards(page([letter("a")], readAt: old))[0].lockLine.hasPrefix("1 needed a reply "))
        #expect(boards(page([letter("a", group: .new)], scope: .main, readAt: old), scope: .main)[0].lockLine.hasPrefix("1 unread in Main "))
        #expect(boards(page([letter("a", account: "home")]))[0].spokenName(of: letter("a", account: "home")) == "Nadia Fields, in Home")
    }
}

// MARK: - The service

private final class FakeKeychain: WidgetCredentialStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var value: WidgetCredential?
    init(_ value: WidgetCredential? = nil) { self.value = value }
    func read() -> WidgetCredential? { lock.withLock { value } }
    func save(_ credential: WidgetCredential) -> Bool { lock.withLock { value = credential }; return true }
    func remove() { lock.withLock { value = nil } }
}

private final class FakeServer: @unchecked Sendable {
    private let lock = NSLock()
    private var calls: [String] = []
    private var sent: [[String: String]] = []
    private var answers: [String: (Int, Data)] = [:]
    private var hook: (@Sendable () -> Void)?
    private var delay: Duration = .zero
    var log: [String] { lock.withLock { calls } }
    var bodies: [[String: String]] { lock.withLock { sent } }

    func answer(_ key: String, _ status: Int, _ body: Data = Data("{\"ok\":true}".utf8)) {
        lock.withLock { answers[key] = (status, body) }
    }

    /// Something that happens in the app during the next request.
    func during(_ work: @escaping @Sendable () -> Void) { lock.withLock { hook = work } }
    func wait(_ value: Duration) { lock.withLock { delay = value } }

    /// Status 0 is a phone with no network.
    var send: @Sendable (URLRequest) async throws -> (Data, URLResponse) {
        { [self] request in
            var key = "\(request.httpMethod ?? "") \(request.url?.lastPathComponent ?? "")"
            if let body = request.httpBody, let fields = try? JSONDecoder().decode([String: String].self, from: body) {
                key += " \(fields["action"] ?? "")"
                lock.withLock { sent.append(fields) }
            }
            let token = request.value(forHTTPHeaderField: "x-lab86-widget-token") ?? ""
            let (answer, work, pause) = lock.withLock {
                calls.append(key)
                defer { hook = nil }
                return (answers["\(token) \(key)"] ?? answers[key] ?? (0, Data()), hook, delay)
            }
            let (status, data) = answer
            work?()
            if pause > .zero { try await Task.sleep(for: pause) }
            guard status > 0, token.hasPrefix("token-") else { throw URLError(.notConnectedToInternet) }
            return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }
}

private func credential(owner: String = "owner-1", issued: Date = start, token: String = "token-1") -> WidgetCredential {
    WidgetCredential(
        token: token, expiresAt: issued.addingTimeInterval(30 * 24 * hour), issuedAt: issued,
        baseURL: URL(string: "https://mail.example.test")!, ownerID: owner
    )
}

private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var value = start
    var now: Date { lock.withLock { value } }
    func move(_ seconds: TimeInterval) { lock.withLock { value.addTimeInterval(seconds) } }
}

private struct Bench {
    let files = WidgetInboxFiles(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    let keychain: FakeKeychain
    let server = FakeServer()
    let clock = Clock()
    let snapshot = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let service: WidgetInboxService

    init(signedIn: Bool = true, patience: Duration = .seconds(2)) {
        keychain = FakeKeychain(signedIn ? credential() : nil)
        let send = server.send
        let clock = self.clock
        service = WidgetInboxService(
            files: files, credentials: keychain, appSnapshot: snapshot,
            client: { WidgetInboxClient(credential: $0, send: send) }, now: { clock.now }, calendar: utc,
            patience: patience
        )
    }

    func serve(_ rows: [WidgetInboxRow]) throws {
        server.answer("GET inbox", 200, try JSONEncoder().encode(page(rows, readAt: clock.now)))
    }
}

struct InboxWidgetServiceTests {
    @Test
    func aTimelineReadsTheServerAndKeepsTheRows() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        let plan = await bench.service.plan(for: .needsReply)
        #expect(plan.boards[0].items.map(\.row.threadId) == ["a"])
        #expect(plan.reloadAt == start.addingTimeInterval(25 * minute))
        // No network: the last rows stay, and the next try is sooner.
        bench.server.answer("GET inbox", 0)
        let offline = await bench.service.plan(for: .needsReply)
        #expect(offline.boards[0].items.map(\.row.threadId) == ["a"])
        #expect(offline.reloadAt == start.addingTimeInterval(12 * minute))
        let never = await bench.service.plan(for: .main)
        #expect(never.boards[0].status == .unreachable)
        #expect(never.reloadAt == start.addingTimeInterval(40 * minute))
        // A long fault asks less often. After three days the rows say nothing useful.
        bench.clock.move(5 * hour)
        let old = await bench.service.plan(for: .needsReply)
        #expect(old.boards[0].isStale)
        #expect(old.reloadAt == start.addingTimeInterval(5 * hour + 40 * minute))
        bench.clock.move(3 * 24 * hour)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .unreachable)
    }

    @Test
    func doneLeavesAtOnceAndUndoBringsItBack() async throws {
        let bench = Bench()
        try bench.serve([letter("a"), letter("b")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("POST action done", 200, Data("{\"ok\":true,\"undo\":{\"obligationId\":\"ob-a\"},\"undoForMs\":10000}".utf8))
        await bench.service.close("work:a", in: .needsReply)
        let pressed = await bench.service.plan(for: .needsReply)
        #expect(pressed.boards[0].items.map(\.phase) == [.closed, .open])
        #expect(pressed.reloadAt == start.addingTimeInterval(11))
        // Drawing the press does not wait for a second read.
        #expect(bench.server.log == ["GET inbox", "POST action done"])

        bench.server.answer("POST action undo", 200)
        await bench.service.undo("work:a")
        #expect(bench.files.closes(at: start).isEmpty)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.phase) == [.open, .open])
    }

    // The file can hold a newer mail of the conversation before the widget draws it.
    @Test
    func doneClosesOnlyTheMailThatWasOnTheWidget() async throws {
        let bench = Bench()
        var old = letter("a")
        old.messageId = "m-1"
        var newer = letter("a", age: minute)
        newer.messageId = "m-2"
        #expect(old.id == newer.id && old.shown != newer.shown)
        try bench.serve([newer])
        _ = await bench.service.plan(for: .needsReply)
        await bench.service.close(old.id, in: .needsReply, shown: old.shown)
        #expect(bench.server.log == ["GET inbox"])
        #expect(bench.files.closes(at: start).isEmpty)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.phase) == [.open])

        bench.server.answer("POST action done", 200, Data("{\"ok\":true}".utf8))
        await bench.service.close(newer.id, in: .needsReply, shown: newer.shown)
        #expect(bench.server.log.last == "POST action done")
        #expect(bench.files.closes(at: start).map(\.row.messageId) == ["m-2"])
    }

    @Test
    func aPressWithNoNetworkIsSentLater() async throws {
        let bench = Bench()
        let mail = letter("a", group: .new, action: .archive)
        try bench.serve([mail])
        _ = await bench.service.plan(for: .needsReply)
        await bench.service.close("work:a", in: .needsReply)
        #expect(bench.files.closes(at: start).map(\.state) == [.sending])

        // The Undo ended and the phone is still offline: the row is back, and it says why.
        bench.server.answer("GET inbox", 0)
        bench.clock.move(minute)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.note) == ["Not sent yet"])

        bench.clock.move(19 * minute)
        try bench.serve([mail])
        bench.server.answer("POST action archive", 200, Data("{\"ok\":true,\"undo\":{\"pressId\":\"p\"}}".utf8))
        let later = await bench.service.plan(for: .needsReply)
        #expect(later.boards[0].status == .clear)
        #expect(bench.server.log.suffix(2) == ["POST action archive", "GET inbox"])
        #expect(bench.files.closes(at: bench.clock.now).first?.state == .sent)
        // The mail index follows some minutes later. Until then the row stays away.
        bench.clock.move(5 * minute)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .clear)
        bench.clock.move(6 * minute)
        #expect(bench.files.closes(at: bench.clock.now).isEmpty)
    }

    @Test
    func aRefusalPutsTheRowBack() async throws {
        let bench = Bench()
        try bench.serve([letter("a"), letter("b")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("POST action done", 404)
        await bench.service.close("work:a", in: .needsReply)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.phase) == [.refused, .open])
    }

    @Test
    func undoReachesTheServerWhenTheAnswerWasLost() async throws {
        let bench = Bench()
        let mail = letter("a", group: .new, action: .archive)
        try bench.serve([mail])
        _ = await bench.service.plan(for: .needsReply)
        // The server archives, and the connection ends before the answer.
        bench.server.answer("POST action archive", 0)
        await bench.service.close("work:a", in: .needsReply)
        #expect(bench.files.closes(at: start).map(\.wasTried) == [true])
        bench.server.answer("POST action undo", 200)
        await bench.service.undo("work:a")
        #expect(bench.server.log.suffix(2) == ["POST action archive", "POST action undo"])
        #expect(bench.files.closes(at: start).isEmpty)

        // The change never arrived: the server refuses the Undo, and the row is open.
        bench.server.answer("POST action undo", 404)
        await bench.service.close("work:a", in: .needsReply)
        await bench.service.undo("work:a")
        #expect(bench.files.closes(at: start).isEmpty)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.phase) == [.open])
    }

    @Test
    func undoOfAPressThatNeverWentOutSendsNothing() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        // iOS ended the widget before the request began.
        bench.files.save([pressed(letter("a"))])
        await bench.service.undo("work:a")
        #expect(bench.server.log == ["GET inbox"])
        #expect(bench.files.closes(at: start).isEmpty)
    }

    @Test
    func aTokenThatEndedRemovesTheMail() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        let row = InboxWidgetSnapshot.Row(accountID: "work", threadID: "a", sender: "Owen Marsh", subject: "Plans", date: start)
        try InboxWidgetSnapshot(rows: [row], fetchedAt: start, hidden: nil).write(to: bench.snapshot)
        bench.server.answer("GET inbox", 401)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        #expect(bench.keychain.read() == nil)
        #expect(bench.files.page(for: .needsReply) == nil)
    }

    @Test
    func aTokenThatTheAppRenewedDuringAReadStays() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        bench.server.answer("token-1 GET inbox", 401)
        let keychain = bench.keychain
        bench.server.during { _ = keychain.save(credential(token: "token-2")) }
        let plan = await bench.service.plan(for: .needsReply)
        #expect(plan.boards[0].items.map(\.row.threadId) == ["a"])
        #expect(bench.keychain.read()?.token == "token-2")
        #expect(bench.server.log == ["GET inbox", "GET inbox"])
    }

    @Test
    func signOutDuringAReadLeavesNoMail() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        let keychain = bench.keychain
        bench.server.during { keychain.remove() }
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        #expect(bench.files.page(for: .needsReply) == nil)
    }

    @Test
    func aLateReadOfTheLastPersonDoesNotTouchTheNextPerson() async throws {
        let bench = Bench()
        bench.server.answer("token-1 GET inbox", 200, try JSONEncoder().encode(page([letter("old")])))
        bench.server.answer("token-2 GET inbox", 200, try JSONEncoder().encode(page([letter("next")])))
        let (keychain, files) = (bench.keychain, bench.files)
        bench.server.during {
            _ = keychain.save(credential(owner: "owner-2", token: "token-2"))
            files.save(page([letter("main", group: .new)], scope: .main), for: .main)
            files.save([pressed(letter("press"))])
        }
        let plan = await bench.service.plan(for: .needsReply)
        #expect(plan.boards[0].items.map(\.row.threadId).contains("old") == false)
        #expect(bench.files.page(for: .main)?.rows.map(\.threadId) == ["main"])
        #expect(bench.files.closes(at: start).map(\.row.threadId) == ["press"])
        bench.clock.move(minute)
        bench.server.answer("POST action done", 200)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.row.threadId) == ["next"])
    }

    @Test
    func theFirstPictureFollowsTheSameLimitsAsTheTimeline() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        #expect(await bench.service.snapshot(for: .needsReply)?.items.count == 1)
        bench.clock.move(3 * 24 * hour + minute)
        #expect(await bench.service.snapshot(for: .needsReply) == nil)
        // The token ends after thirty days, also when the rows are new.
        bench.clock.move(28 * 24 * hour)
        bench.files.save(page([letter("a")], readAt: bench.clock.now), for: .needsReply)
        #expect(await bench.service.snapshot(for: .needsReply) == nil)
    }

    @Test
    func mailThatWasArchivedBeforeHasNoUndo() async throws {
        let bench = Bench()
        try bench.serve([letter("a", group: .new, action: .archive), letter("b")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("POST action archive", 200)
        await bench.service.close("work:a", in: .needsReply)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.row.threadId) == ["b"])
    }

    @Test
    func editWidgetListsTheAccountsBeforeTheFirstRead() async throws {
        let bench = Bench()
        try bench.serve([])
        #expect(await bench.service.choices().accounts.map(\.name) == ["Studio", "Home"])
        _ = await bench.service.choices()
        #expect(bench.server.log == ["GET inbox"])
    }

    @Test(.timeLimit(.minutes(1)))
    func aPhoneThatCannotWriteDoesNotSendWithoutEnd() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        bench.files.save([pressed(letter("a"))])
        // The folder can be read and not written, as on a phone with no space.
        let folder = try #require(bench.files.folder).path(percentEncoded: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder) }
        bench.server.answer("POST action done", 200)
        bench.clock.move(minute)
        _ = await bench.service.plan(for: .needsReply)
        #expect(bench.server.log.count { $0 == "POST action done" } == 4)
    }

    @Test(.timeLimit(.minutes(1)))
    func aSlowServerDoesNotHoldThePress() async throws {
        let bench = Bench(patience: .milliseconds(20))
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("POST action done", 200, Data("{\"ok\":true,\"undo\":{\"obligationId\":\"ob-a\"}}".utf8))
        bench.server.wait(.milliseconds(400))
        let drawings = AsyncStream.makeStream(of: Void.self)
        await bench.service.close("work:a", in: .needsReply) { drawings.continuation.yield() }
        #expect(bench.files.closes(at: start).map(\.state) == [.sending])
        // The press draws at once, and the late answer draws again.
        var drawn = drawings.stream.makeAsyncIterator()
        await drawn.next()
        await drawn.next()
        #expect(bench.files.closes(at: start).map(\.state) == [.sent])
    }

    @Test
    func withNoTokenTheAppRowsShowWithoutButtons() async throws {
        let bench = Bench(signedIn: false)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        let row = InboxWidgetSnapshot.Row(accountID: "work", threadID: "a", sender: "Owen Marsh", subject: "Plans", date: start)
        try InboxWidgetSnapshot(rows: [row], fetchedAt: start, hidden: nil).write(to: bench.snapshot)
        // No unread row in the app does not mean that nothing needs a reply.
        try InboxWidgetSnapshot(rows: [], fetchedAt: start, hidden: nil).write(to: bench.snapshot)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        try InboxWidgetSnapshot(rows: [row], fetchedAt: start, hidden: nil).write(to: bench.snapshot)
        // The snapshot reads its age from the clock of the service.
        let board = await bench.service.plan(for: .needsReply).boards[0]
        #expect(board.items.map(\.row.sender) == ["Owen Marsh"])
        #expect(board.items.allSatisfy { $0.row.action == nil })
        #expect(await bench.service.plan(for: .area("area-1")).boards[0].status == .signIn)
        #expect(bench.server.log.isEmpty)
    }

    @Test
    func theTokenIsNeverInTheSharedFiles() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        await bench.service.close("work:a", in: .needsReply)
        let folder = try #require(bench.files.folder)
        for name in try FileManager.default.contentsOfDirectory(atPath: folder.path()) {
            let text = try String(contentsOf: folder.appending(path: name), encoding: .utf8)
            #expect(!text.contains("token-1"), "\(name)")
        }
    }

    @Test
    func theClientSendsOnlyWhatOneActionNeeds() async throws {
        let server = FakeServer()
        server.answer("POST action archive", 500)
        server.answer("POST action undo", 200)
        let client = WidgetInboxClient(credential: credential(), send: server.send)
        let press = pressed(letter("a", group: .new, action: .archive))
        await #expect(throws: WidgetInboxClient.Failure.unreachable) { _ = try await client.close(press) }
        try await client.undo(press)
        #expect(server.log == ["POST action archive", "POST action undo"])
        // The two requests have the same id, so the server can find the change.
        #expect(server.bodies.map { $0["pressId"] } == [press.id.uuidString, press.id.uuidString])
        #expect(server.bodies[0].keys.sorted() == ["accountId", "action", "pressId", "threadId"])
        #expect(server.bodies[1].keys.sorted() == ["action", "pressId"])
    }

    @Test
    func doneNamesTheMailOfTheRow() async throws {
        let server = FakeServer()
        server.answer("POST action done", 409)
        server.answer("POST action undo", 200)
        let client = WidgetInboxClient(credential: credential(), send: server.send)
        var row = letter("a")
        row.messageId = "m-1"
        let press = pressed(row)
        // A newer mail came, so the server refuses and the row comes back.
        await #expect(throws: WidgetInboxClient.Failure.refused) { _ = try await client.close(press) }
        try await client.undo(press)
        #expect(server.bodies == [
            ["action": "done", "obligationId": "ob-a", "messageId": "m-1"],
            ["action": "undo", "obligationId": "ob-a"],
        ])
    }
}

private func answer(_ token: String = "token-1") -> JSONValue {
    .object(["token": .string(token), "expiresAt": .number(ms(start.addingTimeInterval(30 * 24 * hour)))])
}

@MainActor
struct WidgetSignInTests {
    private let base = URL(string: "https://mail.example.test")!
    private func makeFiles() -> WidgetInboxFiles {
        WidgetInboxFiles(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    }

    @Test
    func theAppAsksOnceAndRenewsAnOldToken() async {
        let keychain = FakeKeychain()
        let signIn = WidgetSignIn(credentials: keychain, files: makeFiles())
        let first = signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer() }
        await first?.value
        #expect(keychain.read()?.token == "token-1")
        #expect(keychain.read()?.ownerID == "owner-1")
        #expect(signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start.addingTimeInterval(hour)) { _, _ in answer() } == nil)
        let renewed = signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start.addingTimeInterval(4 * 24 * hour)) { _, _ in answer("token-2") }
        await renewed?.value
        #expect(keychain.read()?.token == "token-2")
    }

    @Test
    func signOutRemovesTheTokenAndTheMailAndTellsTheServer() async {
        let keychain = FakeKeychain(credential())
        let files = makeFiles()
        files.save(page([letter("a")]), for: .needsReply)
        _ = files.save(WidgetPalette(accentHue: 12))
        let server = FakeServer()
        server.answer("DELETE inbox", 200)
        let send = server.send
        let signIn = WidgetSignIn(credentials: keychain, files: files) { WidgetInboxClient(credential: $0, send: send) }
        await signIn.clear()?.value
        #expect(keychain.read() == nil)
        #expect(files.page(for: .needsReply) == nil)
        #expect(files.choices == .init())
        #expect(files.palette.accentHue == 12)
        #expect(server.log == ["DELETE inbox"])
        #expect(signIn.clear() == nil)
    }

    @Test
    func aTokenThatArrivesAfterSignOutIsEndedAndNotKept() async {
        let keychain = FakeKeychain()
        let server = FakeServer()
        server.answer("DELETE inbox", 200)
        let send = server.send
        let signIn = WidgetSignIn(credentials: keychain, files: makeFiles()) { WidgetInboxClient(credential: $0, send: send) }
        let asking = signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer() }
        signIn.clear()
        await asking?.value
        #expect(keychain.read() == nil)
        #expect(server.log == ["DELETE inbox"])
    }

    @Test
    func theNextPersonDoesNotWaitForTheLastRequest() async {
        let keychain = FakeKeychain()
        let server = FakeServer()
        server.answer("DELETE inbox", 200)
        let send = server.send
        let signIn = WidgetSignIn(credentials: keychain, files: makeFiles()) { WidgetInboxClient(credential: $0, send: send) }
        let first = signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer() }
        let second = signIn.keep(owner: "owner-2", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer("token-2") }
        await first?.value
        await second?.value
        #expect(keychain.read()?.ownerID == "owner-2")
        #expect(server.log == ["DELETE inbox"])
    }

    @Test
    func aDifferentPersonDoesNotSeeTheOldMail() async {
        let keychain = FakeKeychain(credential(owner: "owner-1"))
        let files = makeFiles()
        files.save(page([letter("a")]), for: .needsReply)
        let server = FakeServer()
        let send = server.send
        let signIn = WidgetSignIn(credentials: keychain, files: files) { WidgetInboxClient(credential: $0, send: send) }
        await signIn.keep(owner: "owner-2", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer("token-9") }?.value
        #expect(files.page(for: .needsReply) == nil)
        #expect(keychain.read()?.ownerID == "owner-2")
    }

    @Test
    func theWidgetEndsWithTheSessionAndNotWithTheNetwork() {
        #expect(InboxWidgetBridge.ends(.signedOut))
        // The sign-in service refused the session, so the app shows no mail.
        #expect(InboxWidgetBridge.ends(.failed(message: "Sign in again")))
        for state in [SessionStore.State.loading, .activating, .validating(ownerID: "owner-1"), .ready(ownerID: "owner-1")] {
            #expect(!InboxWidgetBridge.ends(state))
        }
    }

    @Test
    func aPushReloadsTheWidgetAtMostOnceInFourMinutes() {
        let first = Date.now.addingTimeInterval(1_000_000)
        let mail = RemoteWakePayload(category: "LAB86_MAIL")
        // A sign-in code or a calendar change leaves the turn for the next mail.
        #expect(!InboxWidgetBridge.woke(by: RemoteWakePayload(category: "LAB86_MAIL", codeAvailable: true), at: first))
        #expect(!InboxWidgetBridge.woke(by: RemoteWakePayload(route: "/calendar"), at: first))
        #expect(InboxWidgetBridge.woke(by: mail, at: first))
        #expect(!InboxWidgetBridge.woke(by: mail, at: first.addingTimeInterval(60)))
        #expect(InboxWidgetBridge.woke(by: mail, at: first.addingTimeInterval(241)))
    }

    @Test
    func theAppRowsLeaveOutNoiseAndCodes() {
        func thread(_ id: String, subject: String = "Plans", category: String? = nil, secondary: [String]? = nil) -> MailThreadSummary {
            MailThreadSummary(
                id: id, accountID: "work", subject: subject, sender: "Owen Marsh <owen@example.test>", snippet: "",
                date: start, unread: true, starred: false, category: category, secondaryCategories: secondary
            )
        }
        let snapshot = InboxWidgetSnapshot.make(
            threads: [
                thread("keep"), thread("noise", category: "noise"), thread("codes", secondary: ["codes"]),
                thread("text", subject: "Your sign-in code is 482913"),
            ],
            accounts: ["work"], fetchedAt: start, hidden: ["work:gone"]
        )
        #expect(snapshot.rows.map(\.threadID) == ["keep"])
        #expect(snapshot.hidden == ["work:gone"])
    }

    @Test
    func replyOpensTheComposerOverTheConversation() throws {
        let navigation = NavigationModel()
        let row = letter("t 1&2")
        navigation.open(try #require(row.link()))
        #expect(navigation.threadRoute == ThreadRoute(accountID: "work", threadID: "t 1&2"))
        let route = ThreadRoute(accountID: "work", threadID: "t 1&2")
        #expect(!navigation.takeWidgetReply(for: route))
        navigation.open(try #require(row.link(reply: true)))
        #expect(navigation.threadRoute == route)
        // Another conversation does not take the reply, and the right one takes it once.
        #expect(!navigation.takeWidgetReply(for: ThreadRoute(accountID: "home", threadID: "t 1&2")))
        #expect(navigation.takeWidgetReply(for: route))
        #expect(!navigation.takeWidgetReply(for: route))
        navigation.openReply(accountID: "work", threadID: "t 1&2", now: start)
        #expect(!navigation.takeWidgetReply(for: route, now: start.addingTimeInterval(121)))
        navigation.open(try #require(WidgetInboxScope.area("area-1").link))
        #expect(navigation.areaRoute != nil)
    }

    @Test
    func theReplyGoesToTheMessageThatTheWidgetShows() throws {
        func message(_ id: String, _ sender: String) -> JSONValue { .object(["id": .string(id), "from": .string(sender)]) }
        let detail = MailThreadDetail(json: .object([
            "subject": .string("Tiles for the hall"),
            "messages": .array([message("m-1", "Nadia Fields <nadia@example.test>"), message("m-2", "Owen Marsh <owen@example.test>")]),
        ]))
        var row = letter("t1")
        row.messageId = "m-1"
        let navigation = NavigationModel()
        navigation.open(try #require(row.link(reply: true)))
        let route = try #require(navigation.threadRoute)
        let reply = try #require(WidgetReplyRequest.prefill(for: route, in: detail))
        #expect(reply.recipient.contains("nadia@example.test"))
        #expect(reply.messageID == "m-1")
        #expect(reply.subject == "Re: Tiles for the hall")
        #expect(reply.mode == "reply" && !reply.replyAll && reply.body.isEmpty)
        // With no named message, the reply goes to the last one, as in the app.
        let last = WidgetReplyRequest.prefill(for: ThreadRoute(accountID: "work", threadID: "t1"), in: detail)
        #expect(last?.messageID == "m-2")
        // The named message is gone. The last one is from another person, so no reply opens.
        let gone = ThreadRoute(accountID: "work", threadID: "t1", messageID: "m-0")
        #expect(WidgetReplyRequest.prefill(for: gone, in: detail) == nil)
        #expect(WidgetReplyRequest.prefill(for: route, in: MailThreadDetail(json: .object([:]))) == nil)
    }
}

#if os(iOS)
@MainActor
struct InboxWidgetSettingsTests {
    private let choices = WidgetInboxFiles.Choices(
        accounts: [.init(id: "work", name: "Studio"), .init(id: "home", name: "Home")], areas: [.init(id: "area-1", name: "Kitchen")]
    )

    @Test
    func aSavedChoiceKeepsItsNameOrAPlainOne() {
        #expect(InboxWidgetChoice.find(["account:home", "area:area-1", "main"], in: choices).map(\.name) == ["Home", "Kitchen", "Main"])
        #expect(InboxWidgetChoice.find(["account:gone", "folder:x"], in: .init()).map(\.name) == ["One account"])
        #expect(InboxWidgetChoice.find(["account:home"], in: choices).first?.scope == .account("home"))
    }

    @Test
    func theDefaultIsNeedsReplyAndTheButtonsStayOutOfShortcuts() async {
        #expect(InboxWidgetSettings().scope == .needsReply)
        #expect(await InboxWidgetChoiceQuery().defaultResult()?.scope == .needsReply)
        #expect(!CloseInboxRowIntent.isDiscoverable)
        #expect(!UndoInboxRowIntent.isDiscoverable)
    }

    @Test
    func theWidgetColorsAreTheColorsOfTheApp() {
        for (l, c, h) in [(0.45, 0.09, 156.0), (0.73, 0.07, 45.0), (0.974, 0.01, 95.0)] {
            let parts = WidgetInk.srgb(l, c, h)
            let hex = String(format: "#%02x%02x%02x", Int(round(parts.red * 255)), Int(round(parts.green * 255)), Int(round(parts.blue * 255)))
            #expect(hex == ThemeStore.hex(l: l, c: c, h: h))
        }
    }
}
#endif
