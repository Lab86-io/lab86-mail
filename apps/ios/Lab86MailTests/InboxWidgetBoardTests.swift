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
    account: String = "work", age: TimeInterval = hour, due: WidgetInboxRow.Due? = nil, dueAt: Date? = nil,
    action: WidgetInboxRow.Action? = .done
) -> WidgetInboxRow {
    WidgetInboxRow(
        id: "\(account):\(id)", accountId: account, threadId: id, group: group, sender: "Nadia Fields", title: title,
        detail: detail, date: ms(start.addingTimeInterval(-age)), due: due, dueAt: dueAt.map(ms),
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
        let timeline = boards(page(rows), closes: [WidgetInboxClose(row: rows[0], startedAt: start)])
        #expect(timeline[0].items.map(\.phase) == [.closed, .open])
        #expect(timeline[0].count == 1)
        let after = try #require(timeline.first { $0.date == start.addingTimeInterval(10) })
        #expect(after.items.map(\.row.threadId) == ["second"])
        #expect(after.count == 1)
    }

    @Test
    func undoStaysWhenAReadComesBackWithoutTheRow() {
        let closed = WidgetInboxClose(row: letter("first"), startedAt: start)
        let board = boards(page([letter("second")]), closes: [closed])[0]
        #expect(board.items.map(\.row.threadId) == ["first", "second"])
        #expect(board.items[0].phase == .closed)
    }

    @Test
    func aRefusedPressPutsTheRowBackWithANote() {
        var close = WidgetInboxClose(row: letter("first"), startedAt: start.addingTimeInterval(-30))
        #expect(boards(page([letter("first")]), closes: [close])[0].status == .clear)
        close.state = .refused
        #expect(boards(page([letter("first")]), closes: [close])[0].items.map(\.phase) == [.refused])
    }

    @Test
    func aNewMessageInAClosedConversationShows() {
        let close = WidgetInboxClose(row: letter("first"), startedAt: start.addingTimeInterval(-5 * minute))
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
        #expect(WidgetInboxBoard.message(.signIn, scope: .main, date: start).lockLine == "Open Albatross")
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
    private var answers: [String: (Int, Data)] = [:]
    var log: [String] { lock.withLock { calls } }

    func answer(_ key: String, _ status: Int, _ body: Data = Data("{\"ok\":true}".utf8)) {
        lock.withLock { answers[key] = (status, body) }
    }

    /// Status 0 is a phone with no network.
    var send: @Sendable (URLRequest) async throws -> (Data, URLResponse) {
        { [self] request in
            var key = "\(request.httpMethod ?? "") \(request.url?.lastPathComponent ?? "")"
            if let body = request.httpBody, let fields = try? JSONDecoder().decode([String: String].self, from: body) {
                key += " \(fields["action"] ?? "")"
            }
            let (status, data) = lock.withLock {
                calls.append(key)
                return answers[key] ?? (0, Data())
            }
            guard status > 0, request.value(forHTTPHeaderField: "x-lab86-widget-token") == "token-1" else {
                throw URLError(.notConnectedToInternet)
            }
            return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }
}

private func credential(owner: String = "owner-1", issued: Date = start) -> WidgetCredential {
    WidgetCredential(
        token: "token-1", expiresAt: issued.addingTimeInterval(30 * 24 * hour), issuedAt: issued,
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

    init(signedIn: Bool = true) {
        keychain = FakeKeychain(signedIn ? credential() : nil)
        let send = server.send
        let clock = self.clock
        service = WidgetInboxService(
            files: files, credentials: keychain, appSnapshot: snapshot,
            client: { WidgetInboxClient(credential: $0, send: send) }, now: { clock.now }, calendar: utc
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
        #expect(await bench.service.plan(for: .main).boards[0].status == .unreachable)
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

    @Test
    func aPressWithNoNetworkIsSentLater() async throws {
        let bench = Bench()
        let mail = letter("a", group: .new, action: .archive)
        try bench.serve([mail])
        _ = await bench.service.plan(for: .needsReply)
        await bench.service.close("work:a", in: .needsReply)
        #expect(bench.files.closes(at: start).map(\.state) == [.sending])

        bench.clock.move(20 * minute)
        bench.server.answer("POST action archive", 200, Data("{\"ok\":true,\"undo\":{\"operationId\":\"op-1\"}}".utf8))
        let later = await bench.service.plan(for: .needsReply)
        #expect(later.boards[0].status == .clear)
        #expect(bench.server.log.suffix(2) == ["POST action archive", "GET inbox"])
        #expect(bench.files.closes(at: start).first?.undoOperationID == "op-1")
    }

    @Test
    func aRefusalPutsTheRowBackAndAnUndoBeforeTheSendSendsNothing() async throws {
        let bench = Bench()
        try bench.serve([letter("a"), letter("b")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("POST action done", 404)
        await bench.service.close("work:a", in: .needsReply)
        #expect(await bench.service.plan(for: .needsReply).boards[0].items.map(\.phase) == [.refused, .open])

        bench.server.answer("POST action done", 0)
        await bench.service.close("work:b", in: .needsReply)
        await bench.service.undo("work:b")
        #expect(!bench.server.log.contains("POST action undo"))
        #expect(!bench.files.closes(at: start).contains { $0.row.threadId == "b" })
    }

    @Test
    func aTokenThatEndedRemovesTheMail() async throws {
        let bench = Bench()
        try bench.serve([letter("a")])
        _ = await bench.service.plan(for: .needsReply)
        bench.server.answer("GET inbox", 401)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        #expect(bench.keychain.read() == nil)
        #expect(bench.files.page(for: .needsReply) == nil)
    }

    @Test
    func withNoTokenTheAppRowsShowWithoutButtons() async throws {
        let bench = Bench(signedIn: false)
        #expect(await bench.service.plan(for: .needsReply).boards[0].status == .signIn)
        let row = InboxWidgetSnapshot.Row(accountID: "work", threadID: "a", sender: "Owen Marsh", subject: "Plans", date: start)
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
        let bodies = FakeServer()
        bodies.answer("POST action archive", 500)
        let client = WidgetInboxClient(credential: credential(), send: bodies.send)
        await #expect(throws: WidgetInboxClient.Failure.unreachable) {
            _ = try await client.close(letter("a", group: .new, action: .archive))
        }
        await #expect(throws: WidgetInboxClient.Failure.refused) {
            try await client.undo(WidgetInboxClose(row: letter("a", group: .new, action: .archive), startedAt: start))
        }
        #expect(bodies.log == ["POST action archive"])
    }
}

private func answer(_ token: String = "token-1") -> JSONValue {
    .object(["token": .string(token), "expiresAt": .number(ms(start.addingTimeInterval(30 * 24 * hour)))])
}

@MainActor
struct WidgetSignInTests {
    private let base = URL(string: "https://mail.example.test")!
    private func files() -> WidgetInboxFiles {
        WidgetInboxFiles(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    }

    @Test
    func theAppAsksOnceAndRenewsAnOldToken() async {
        let keychain = FakeKeychain()
        let signIn = WidgetSignIn(credentials: keychain, files: files())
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
        let files = files()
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
        let signIn = WidgetSignIn(credentials: keychain, files: files()) { WidgetInboxClient(credential: $0, send: send) }
        let asking = signIn.keep(owner: "owner-1", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer() }
        signIn.clear()
        await asking?.value
        #expect(keychain.read() == nil)
        #expect(server.log == ["DELETE inbox"])
    }

    @Test
    func aDifferentPersonDoesNotSeeTheOldMail() async {
        let keychain = FakeKeychain(credential(owner: "owner-1"))
        let files = files()
        files.save(page([letter("a")]), for: .needsReply)
        let server = FakeServer()
        let send = server.send
        let signIn = WidgetSignIn(credentials: keychain, files: files) { WidgetInboxClient(credential: $0, send: send) }
        await signIn.keep(owner: "owner-2", baseURL: base, deviceID: "phone-001", now: start) { _, _ in answer("token-9") }?.value
        #expect(files.page(for: .needsReply) == nil)
        #expect(keychain.read()?.ownerID == "owner-2")
    }

    @Test
    func aPushReloadsTheWidgetAtMostOnceInFourMinutes() {
        let first = Date.now.addingTimeInterval(1_000_000)
        #expect(InboxWidgetBridge.mailArrived(at: first))
        #expect(!InboxWidgetBridge.mailArrived(at: first.addingTimeInterval(60)))
        #expect(InboxWidgetBridge.mailArrived(at: first.addingTimeInterval(241)))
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
        #expect(navigation.pendingCompose == nil)
        navigation.open(try #require(row.link(reply: true)))
        #expect(navigation.threadRoute == ThreadRoute(accountID: "work", threadID: "t 1&2"))
        #expect(navigation.pendingCompose?.mode == "reply")
        #expect(navigation.pendingCompose?.threadID == "t 1&2")
        #expect(navigation.pendingCompose?.body == "")
        navigation.open(try #require(WidgetInboxScope.area("area-1").link))
        #expect(navigation.areaRoute != nil)
    }
}

#if os(iOS)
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
