import Foundation
import Testing
@testable import Lab86Mail

// Load reliability in the store (iOS refresh, 2026-10-24): cancellations are
// not errors (K1), the newest mail refresh wins and keeps paged rows (K10), a
// return to the app reads only when stale (K3), a push refreshes only its
// domain (K2), the cache writes once after a burst (K8), and the brief polls
// while the server writes it (B1).
@MainActor
struct ProductStoreLoadTests {
    private struct NoopSpotlight: MailSpotlightIndexing {
        func replace(owner: String, accounts: [AccountSummary], threads: [MailThreadSummary]) async {}
        func remove(owner: String) async {}
    }

    // Answers each tool from a closure that sees how many times that tool
    // was called, so an answer can change between calls.
    private actor ScriptedTools: ToolInvoking {
        typealias Responder = @Sendable (_ name: String, _ arguments: [String: JSONValue], _ call: Int) throws -> JSONValue
        private(set) var calls: [(name: String, arguments: [String: JSONValue])] = []
        private var responder: Responder

        init(_ responder: @escaping Responder) {
            self.responder = responder
        }

        func invoke(_ name: String, arguments: [String: JSONValue]) async throws -> JSONValue {
            calls.append((name, arguments))
            let call = calls.filter { $0.name == name }.count
            return try responder(name, arguments, call)
        }

        func count(of name: String) -> Int { calls.filter { $0.name == name }.count }

        func arguments(of name: String) -> [[String: JSONValue]] {
            calls.filter { $0.name == name }.map(\.arguments)
        }

        func answer(_ responder: @escaping Responder) { self.responder = responder }
    }

    // Serves pages in order. One fetch can be held open until the test
    // releases it, to order two refreshes.
    private actor PagedMail: MailPageFetching {
        private var pages: [MailListPage]
        private let heldFetch: Int?
        private var held: CheckedContinuation<MailListPage, any Error>?
        private var waiters: [CheckedContinuation<Void, Never>] = []
        private(set) var fetches = 0

        init(pages: [MailListPage], holdingFetch heldFetch: Int? = nil) {
            self.pages = pages
            self.heldFetch = heldFetch
        }

        func fetchMailThreads(accountID: String?, category: String?, cursor: String?, limit: Int) async throws -> MailListPage {
            let index = fetches
            fetches += 1
            if index == heldFetch {
                return try await withCheckedThrowingContinuation { continuation in
                    held = continuation
                    for waiter in waiters { waiter.resume() }
                    waiters = []
                }
            }
            guard !pages.isEmpty else { return MailListPage(items: [], nextCursor: nil, hasMore: false) }
            return pages.removeFirst()
        }

        func waitUntilHeld() async {
            if held != nil { return }
            await withCheckedContinuation { waiters.append($0) }
        }

        func release(_ page: MailListPage) {
            held?.resume(returning: page)
            held = nil
        }
    }

    // Holds one call of a named tool open until the test releases it; every
    // other call answers from the responder. Orders a sign-out against a
    // read in flight.
    private actor HeldTools: ToolInvoking {
        private let heldName: String
        private let heldCall: Int
        private let responder: ScriptedTools.Responder
        private var calls = 0
        private var held: CheckedContinuation<JSONValue, any Error>?
        private var waiters: [CheckedContinuation<Void, Never>] = []

        init(holding heldName: String, call heldCall: Int = 1, _ responder: @escaping ScriptedTools.Responder) {
            self.heldName = heldName
            self.heldCall = heldCall
            self.responder = responder
        }

        func invoke(_ name: String, arguments: [String: JSONValue]) async throws -> JSONValue {
            if name == heldName {
                calls += 1
                if calls == heldCall {
                    return try await withCheckedThrowingContinuation { continuation in
                        held = continuation
                        for waiter in waiters { waiter.resume() }
                        waiters = []
                    }
                }
            }
            return try responder(name, arguments, calls)
        }

        func waitUntilHeld() async {
            if held != nil { return }
            await withCheckedContinuation { waiters.append($0) }
        }

        func release(_ value: JSONValue) {
            held?.resume(returning: value)
            held = nil
        }
    }

    nonisolated private static let accountJSON: JSONValue = .object([
        "accounts": .array([
            .object([
                "email": .string("owner@example.com"),
                "provider": .string("google"),
                "authed": .bool(true),
                "accountId": .string("acct-1"),
            ]),
        ]),
    ])

    nonisolated private static let emptyBoard: JSONValue = .object([
        "board": .object(["columns": .array([]), "cards": .array([]), "role": .string("owner")]),
    ])

    nonisolated private static func report(_ id: String, generatedAt: Double, status: String) -> JSONValue {
        .object([
            "report": .object([
                "_id": .string(id),
                "generatedAt": .number(generatedAt),
                "status": .string(status),
                "title": .string("Daily Report"),
                "narrative": .string("Text"),
            ]),
        ])
    }

    private func thread(_ id: String, epoch: TimeInterval) -> MailThreadSummary {
        MailThreadSummary(
            id: id, accountID: "acct-1", subject: "Subject \(id)", sender: "a@example.com", snippet: "",
            date: Date(timeIntervalSince1970: epoch), unread: false, starred: false
        )
    }

    private func page(_ threads: [MailThreadSummary], hasMore: Bool = false) -> MailListPage {
        MailListPage(items: threads, nextCursor: hasMore ? "cursor" : nil, hasMore: hasMore)
    }

    // The usual happy tools: one account, an empty board, a ready brief.
    private static func quietTools() -> ScriptedTools {
        ScriptedTools { name, _, _ in
            switch name {
            case "list_accounts": return accountJSON
            case "tasks_get_board": return emptyBoard
            case "area_list": return .object(["areas": .array([])])
            case "get_latest_daily_report": return report("rep-1", generatedAt: 1_000, status: "ready")
            default: return .object([:])
            }
        }
    }

    private func makeStore(
        tools: any ToolInvoking,
        cache: any ProductCaching = ProductCache(directory: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)),
        mailPages: (any MailPageFetching)? = nil,
        mailCommands: (any MailCommandQueueing)? = nil
    ) -> ProductStore {
        let store = ProductStore(
            tools: tools,
            backend: BackendClient(baseURL: nil),
            cache: cache,
            spotlight: NoopSpotlight(),
            mailPages: mailPages,
            mailCommands: mailCommands
        )
        store.cacheWriteDelay = .zero
        return store
    }

    // MARK: - Cancellation (K1)

    @Test
    func aCancelledReadIsNotAnError() async {
        let tools = ScriptedTools { _, _, _ in throw URLError(.cancelled) }
        let store = makeStore(tools: tools)

        await store.refreshMail()
        await store.refreshToday()
        await store.refreshWork()
        await store.refreshSnoozed()
        await store.searchMail("invoice")

        #expect(store.mailErrorMessage == nil)
        #expect(store.errorMessage == nil)
        #expect(store.taskError == nil)
        #expect(store.calendarError == nil)
        #expect(store.briefError == nil)
        #expect(store.workError == nil)
        #expect(store.snoozedError == nil)
        // The pages still leave their loading state.
        #expect(store.mailDidLoad)
        #expect(store.briefDidLoad)
    }

    @Test
    func aReadFailureStaysOnItsOwnSurface() async {
        let tools = ScriptedTools { name, _, _ in
            switch name {
            case "tasks_get_board", "albatross_list_approval_queue", "calendar_list_events", "get_latest_daily_report":
                throw BackendError.server(status: 500, message: "boom")
            default:
                return .object([:])
            }
        }
        let store = makeStore(tools: tools)
        store.activeBoardID = nil

        await store.refreshToday()

        #expect(store.taskError == "boom")
        #expect(store.calendarError == "boom")
        #expect(store.briefError == "boom")
        #expect(store.todayError != nil)
        // No app-wide alert for a read (K11).
        #expect(store.errorMessage == nil)
    }

    // MARK: - Mail refresh (K10)

    @Test
    func theNewestMailRefreshWinsOverAnOlderResponse() async {
        let pages = PagedMail(
            pages: [page([thread("t5", epoch: 500), thread("t4", epoch: 400)])],
            holdingFetch: 0
        )
        let store = makeStore(tools: Self.quietTools(), mailPages: pages)

        let first = Task { await store.refreshMail() }
        await pages.waitUntilHeld()
        await store.refreshMail()
        #expect(store.threads.map(\.id) == ["t5", "t4"])

        await pages.release(page([thread("t9", epoch: 900)]))
        await first.value

        #expect(store.threads.map(\.id) == ["t5", "t4"])
        #expect(store.mailErrorMessage == nil)
    }

    @Test
    func aRefreshKeepsTheRowsPagedInBeneathTheFirstPage() async {
        let pages = PagedMail(pages: [
            page([thread("t1", epoch: 300), thread("t2", epoch: 200)], hasMore: true),
            page([thread("t3", epoch: 100)]),
            page([thread("t0", epoch: 400), thread("t1", epoch: 300)], hasMore: true),
        ])
        let store = makeStore(tools: Self.quietTools(), mailPages: pages)

        await store.refreshMail()
        await store.loadMoreMail()
        #expect(store.threads.map(\.id) == ["t1", "t2", "t3"])

        await store.refreshMail()
        #expect(store.threads.map(\.id) == ["t0", "t1", "t2", "t3"])
        #expect(store.hasMoreMail)
    }

    // MARK: - Cache (K8, flags)

    // Hold the first read while the next session opens with no cached rows.
    private actor HeldCache: ProductCaching {
        private var held: CheckedContinuation<ProductSnapshot?, Never>?
        private var waiter: CheckedContinuation<Void, Never>?

        func load(owner: String) async -> ProductSnapshot? {
            guard held == nil else { return nil }
            return await withCheckedContinuation { continuation in
                held = continuation
                waiter?.resume()
                waiter = nil
            }
        }

        func waitUntilHeld() async {
            if held == nil { await withCheckedContinuation { waiter = $0 } }
        }

        func release(_ snapshot: ProductSnapshot) {
            held?.resume(returning: snapshot)
            held = nil
        }

        private(set) var saved: ProductSnapshot?
        func save(_ snapshot: ProductSnapshot, owner: String) { saved = snapshot }
        func remove(owner: String) { saved = nil }
    }

    @Test(arguments: ["switch", "sign-out", "sign-in-again"])
    func cacheRestoreCannotOutliveItsSession(_ transition: String) async throws {
        let cache = HeldCache()
        let tools = Self.quietTools()
        var fresh = thread("current", epoch: 500)
        fresh.unread = true
        let store = makeStore(tools: tools, cache: cache, mailPages: PagedMail(pages: [page([fresh])]))
        let previous = try #require(AccountSummary(json: .object([
            "accountId": .string("old-account"), "email": .string("previous@example.test")
        ])))
        let oldMail = MailThreadSummary(
            id: "previous", accountID: previous.id, subject: "Private mail", sender: "a@example.test",
            snippet: "", date: .now, unread: true, starred: false
        )
        var published: [String] = []
        store.publishInbox = { owner, snapshot in
            guard let owner, let snapshot else { return }
            published += snapshot.rows.map { "\(owner):\($0.threadID)" }
        }

        let first = Task { await store.bootstrap(cacheOwner: "user-1") }
        await cache.waitUntilHeld()
        if transition != "switch" { await store.clearForSignOut() }
        let nextOwner = transition == "switch" ? "user-2" : "user-1"
        let signedOut = transition == "sign-out"
        if !signedOut { await store.bootstrap(cacheOwner: nextOwner) }
        await cache.release(ProductSnapshot(
            accounts: [previous], threads: [oldMail], events: [], tasks: [], areas: [],
            approvals: [], suggestions: [], dailyBrief: "Previous owner's brief", savedAt: .now
        ))
        await first.value

        #expect(published == (signedOut ? [] : ["\(nextOwner):current"]))
        #expect(store.threads.map(\.id) == (signedOut ? [] : ["current"]))
        #expect(store.accounts.map(\.id) == (signedOut ? [] : ["acct-1"]))
        #expect(await tools.count(of: "list_accounts") == (signedOut ? 0 : 1))
        #expect(store.dailyBrief != "Previous owner's brief")
    }

    @Test(arguments: [true, false])
    func bootstrapKeepsTheNewestMailWhenAPushFinishesDuringCacheLoad(pushSucceeds: Bool) async throws {
        let cache = HeldCache()
        let tools = ScriptedTools { name, _, call in
            if name == "list_accounts", call == 1, pushSucceeds { return Self.accountJSON }
            // Bootstrap's own refresh fails, leaving the last successful read on screen.
            throw URLError(.notConnectedToInternet)
        }
        var pushed = thread("pushed", epoch: 500)
        pushed.unread = true
        var cached = thread("cached", epoch: 300)
        cached.unread = true
        let store = makeStore(tools: tools, cache: cache, mailPages: PagedMail(pages: [page([pushed])]))
        var published: [InboxWidgetSnapshot] = []
        store.publishInbox = { _, snapshot in
            if let snapshot { published.append(snapshot) }
        }

        let boot = Task { await store.bootstrap(cacheOwner: "user-1") }
        await cache.waitUntilHeld()
        await store.refresh(for: RemoteRefreshPlan(domains: [.mail]), appIsActive: false)
        let pushTime = store.domainRefreshedAt[.mail]
        let account = try #require(AccountSummary(json: .object([
            "accountId": .string("acct-1"), "email": .string("cached@example.test")
        ])))
        let areaJSON: JSONValue = .object(["_id": .string("studio"), "name": .string("Studio")])
        let area = try #require(AreaSummary(json: areaJSON))
        let detail = AreaDetail(json: .object(["area": areaJSON]))
        let task = TaskSummary(id: "t1", title: "Review", column: "Tasks", due: nil, completed: false, order: 0)
        await cache.release(ProductSnapshot(
            accounts: [account], threads: [cached], events: [], tasks: [task], areas: [area],
            approvals: [], suggestions: [], dailyBrief: "Cached brief", areaDetails: [area.id: detail], savedAt: .now
        ))
        await boot.value

        #expect(await tools.count(of: "list_accounts") == 2)
        #expect(await tools.count(of: "get_latest_daily_report") == 1)
        #expect(store.mailErrorMessage != nil)
        #expect(store.threads.map(\.id) == (pushSucceeds ? ["pushed"] : ["cached"]))
        #expect(store.accounts.first?.email == (pushSucceeds ? "owner@example.com" : "cached@example.test"))
        #expect(published.map { $0.rows.map(\.threadID) } == (pushSucceeds ? [["pushed"]] : []))
        #expect(published.first?.fetchedAt == pushTime)
        #expect(store.domainRefreshedAt[.mail] == pushTime)
        #expect(store.dailyBrief == "Cached brief")
        #expect(store.briefDidLoad && store.tasksDidLoad && store.workDidLoad)
        #expect(store.tasks == [task])
        #expect(store.areas == [area])
        #expect(store.areaDetails[area.id] == detail)
        let saved = try #require(await cache.saved)
        #expect(saved.threads == store.threads)
        #expect(saved.dailyBrief == "Cached brief")
        #expect(saved.tasks == [task])
        #expect(saved.areas == [area])
        #expect(saved.areaDetails?[area.id] == detail)
    }

    @Test(arguments: [true, false])
    func areasAndWorkRestoreIndependentlyDuringCacheLoad(executionOnly: Bool) async throws {
        let cache = HeldCache()
        let tools = ScriptedTools { name, _, call in
            if executionOnly, name == "work_list" {
                let fresh: JSONValue = .object(["_id": .string("fresh-work")])
                return .object([
                    "work": .array([fresh]),
                    "execution": .object(["needsYou": .array([fresh])])
                ])
            }
            if !executionOnly, name == "area_list", call == 1 {
                // A successful empty list must beat cached Areas even if work_list fails.
                return .object(["areas": .array([])])
            }
            throw URLError(.notConnectedToInternet)
        }
        let store = makeStore(tools: tools, cache: cache)
        let area = try #require(AreaSummary(json: .object([
            "_id": .string("cached-area"), "name": .string("Studio")
        ])))
        let work = try #require(WorkListItem(json: .object(["_id": .string("cached-work")])))
        let boot = Task { await store.bootstrap(cacheOwner: "user-1") }
        await cache.waitUntilHeld()
        if executionOnly { await store.refreshExecution() } else { await store.refreshWork() }
        await cache.release(ProductSnapshot(
            accounts: [], threads: [], events: [], tasks: [], areas: [area],
            approvals: [], suggestions: [], dailyBrief: nil, allWork: [work], savedAt: .now
        ))
        await boot.value

        #expect(await tools.count(of: "area_list") == (executionOnly ? 1 : 2))
        #expect(store.workError != nil)
        #expect(store.workDidLoad)
        #expect(store.areas == (executionOnly ? [area] : []))
        #expect(store.allWork.map(\.id) == (executionOnly ? ["fresh-work"] : ["cached-work"]))
        #expect(store.workExecution.needsYou.map(\.id) == (executionOnly ? ["fresh-work"] : []))
        let saved = try #require(await cache.saved)
        #expect(saved.areas == store.areas)
        #expect(saved.allWork == store.allWork)
        #expect(saved.workExecution == store.workExecution)
    }

    @Test
    func aMissingAreaListCannotClearTheLastGoodAreas() async throws {
        let tools = ScriptedTools { _, _, _ in .object([:]) }
        let store = makeStore(tools: tools)
        let area = try #require(AreaSummary(json: .object([
            "_id": .string("studio"), "name": .string("Studio")
        ])))
        store.areas = [area]
        await store.refreshWork()
        #expect(store.areas == [area])
        #expect(store.workError != nil)
    }

    @Test
    func anExecutionPollAloneCannotSuppressAnAreaPush() async {
        let tools = Self.quietTools()
        let store = makeStore(tools: tools)
        let plan = RemoteRefreshPlan(domains: [.work])
        await store.refreshExecution()
        await store.refresh(for: plan, appIsActive: true)
        #expect(await tools.count(of: "area_list") == 1)
        await store.refresh(for: plan, appIsActive: true)
        #expect(await tools.count(of: "area_list") == 1)

        await store.clearForSignOut()
        await store.refreshExecution()
        await store.refresh(for: plan, appIsActive: true)
        #expect(await tools.count(of: "area_list") == 2)
    }

    @Test
    func aBriefPushDuringCacheLoadKeepsTheFreshEditionAndRestoresCachedMail() async {
        let cache = HeldCache()
        let tools = ScriptedTools { name, _, call in
            if name == "get_latest_daily_report", call == 1 {
                return Self.report("fresh", generatedAt: 2_000, status: "ready")
            }
            throw URLError(.notConnectedToInternet)
        }
        let store = makeStore(tools: tools, cache: cache)
        let boot = Task { await store.bootstrap(cacheOwner: "user-1") }
        await cache.waitUntilHeld()
        await store.refresh(for: RemoteRefreshPlan(domains: [.brief]), appIsActive: false)
        await cache.release(ProductSnapshot(
            accounts: [], threads: [thread("cached", epoch: 300)], events: [], tasks: [], areas: [],
            approvals: [], suggestions: [], dailyBrief: "Old brief", savedAt: .now
        ))
        await boot.value

        #expect(store.dailyReport?.id == "fresh")
        #expect(store.threads.map(\.id) == ["cached"])
        #expect(await cache.saved?.dailyReport?.id == "fresh")
    }

    @Test
    func cachedMailAndABriefCountAsLoadedWhenTheNetworkIsDown() async throws {
        let cache = ProductCache(directory: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        let snapshot = ProductSnapshot(
            accounts: [],
            threads: [thread("t1", epoch: 300)],
            events: [],
            tasks: [],
            areas: [],
            approvals: [],
            suggestions: [],
            dailyBrief: "Cached brief",
            savedAt: Date(timeIntervalSince1970: 1_800_000_000)
        )
        try await cache.save(snapshot, owner: "user-1")
        let tools = ScriptedTools { _, _, _ in throw URLError(.notConnectedToInternet) }
        let store = makeStore(tools: tools, cache: cache)

        await store.bootstrap(cacheOwner: "user-1")

        #expect(store.threads.map(\.id) == ["t1"])
        #expect(store.dailyBrief == "Cached brief")
        #expect(store.mailDidLoad)
        #expect(store.briefDidLoad)
        #expect(store.mailErrorMessage != nil)
        #expect(store.errorMessage == nil)
        // Sign-out forgets the flags with the data.
        await store.clearForSignOut()
        #expect(!store.mailDidLoad)
        #expect(!store.briefDidLoad)
        #expect(store.threads.isEmpty)
    }

    @Test
    func inboxWidgetFollowsOfflineMarkReadAndRollback() async {
        var unread = thread("t1", epoch: 300)
        unread.unread = true
        let queue = FakeMailCommandQueue()
        queue.flushResult = (.failed, true, "Offline")
        let store = makeStore(
            tools: Self.quietTools(), mailPages: PagedMail(pages: [page([unread])]), mailCommands: queue
        )
        var widget: InboxWidgetSnapshot?
        store.publishInbox = { _, snapshot in widget = snapshot }
        await store.bootstrap(cacheOwner: "user-1")
        let initial = widget
        #expect(initial?.rows.map(\.threadID) == ["t1"])

        await store.markRead(unread)
        #expect(store.threads.first?.unread == false)
        #expect(widget?.rows.isEmpty == true)
        #expect(widget?.fetchedAt == initial?.fetchedAt)

        await store.reconcileMailCommands(queue.settleWaiting(status: .failed, message: "Rejected"))
        #expect(store.threads.first?.unread == true)
        #expect(widget == initial)
    }

    @Test
    func inboxWidgetFollowsUndoEvenWhenRefreshFails() async {
        var unread = thread("t1", epoch: 300)
        unread.unread = true
        let queue = FakeMailCommandQueue()
        queue.operationIDFor = { _ in "op-1" }
        let tools = Self.quietTools()
        let store = makeStore(
            tools: tools, mailPages: PagedMail(pages: [page([unread])]), mailCommands: queue
        )
        var widget: InboxWidgetSnapshot?
        store.publishInbox = { _, snapshot in widget = snapshot }
        await store.bootstrap(cacheOwner: "user-1")
        let initial = widget
        #expect(initial?.rows.map(\.threadID) == ["t1"])

        await store.archive(unread)
        #expect(widget?.rows.isEmpty == true)
        await tools.answer { name, _, _ in
            if name == "list_accounts" { throw URLError(.notConnectedToInternet) }
            return .object([:])
        }
        await store.undoLatestOperation()
        #expect(store.threads.first?.unread == true)
        #expect(widget == initial)
    }

    @Test
    func aSignOutDuringAMailRefreshLeavesTheClearedStoreClear() async throws {
        let cache = ProductCache(directory: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        let tools = HeldTools(holding: "list_accounts", call: 2) { name, _, _ in
            name == "list_accounts" ? Self.accountJSON : .object([:])
        }
        var unread = thread("t1", epoch: 300)
        unread.unread = true
        let pages = PagedMail(pages: [page([unread]), page([thread("t2", epoch: 200)])])
        let store = makeStore(tools: tools, cache: cache, mailPages: pages)
        var widget: InboxWidgetSnapshot?
        var widgetOwner: String?
        store.publishInbox = { owner, snapshot in
            widgetOwner = owner
            widget = snapshot
        }
        await store.bootstrap(cacheOwner: "user-1")
        #expect(widgetOwner == "user-1")
        #expect(widget?.rows.first?.threadID == unread.id)
        #expect(store.threads.map(\.id) == ["t1"])
        #expect(try await cache.load(owner: "user-1") != nil)

        let late = Task { await store.refreshMail() }
        await tools.waitUntilHeld()
        await store.clearForSignOut()
        await tools.release(Self.accountJSON)
        await late.value
        #expect(widget == nil)
        #expect(widgetOwner == nil)

        #expect(store.threads.isEmpty)
        #expect(!store.mailDidLoad)
        #expect(store.mailErrorMessage == nil)
        await store.flushCacheWrite()
        #expect(try await cache.load(owner: "user-1") == nil)
    }

    @Test
    func aSignOutDuringABriefReadLeavesTheClearedStoreClear() async {
        let tools = HeldTools(holding: "get_latest_daily_report") { _, _, _ in .object([:]) }
        let store = makeStore(tools: tools)

        let late = Task { await store.refreshBrief() }
        await tools.waitUntilHeld()
        await store.clearForSignOut()
        await tools.release(Self.report("late", generatedAt: 1_000, status: "ready"))
        await late.value

        #expect(store.dailyReport == nil)
        #expect(store.latestDailyReportID == nil)
        #expect(!store.briefDidLoad)
        #expect(store.briefError == nil)
    }

    @Test
    func aSignOutDuringASourceHealthReadLeavesTheClearedStoreClear() async {
        let tools = HeldTools(holding: "get_brief_sources") { _, _, _ in .object([:]) }
        let store = makeStore(tools: tools)

        let late = Task { await store.refreshBriefSources() }
        await tools.waitUntilHeld()
        await store.clearForSignOut()
        await tools.release(.object(["attention": .number(1), "line": .string("Reconnect"), "sources": .array([])]))
        await late.value

        #expect(store.briefSources == nil)
    }

    @Test
    func theCacheWritesOnceAfterABurstAndOnFlush() async throws {
        let cache = ProductCache(directory: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        let pages = PagedMail(pages: [page([thread("t1", epoch: 300)]), page([thread("t2", epoch: 200)])])
        let store = makeStore(tools: Self.quietTools(), cache: cache, mailPages: pages)
        store.cacheWriteDelay = .seconds(30)

        // The bootstrap ends with one write.
        await store.bootstrap(cacheOwner: "user-1")
        #expect(try await cache.load(owner: "user-1")?.threads.map(\.id) == ["t1"])

        // A loader asks for a write; it waits for the burst to end.
        await store.refreshMail()
        #expect(store.threads.map(\.id) == ["t2"])
        #expect(try await cache.load(owner: "user-1")?.threads.map(\.id) == ["t1"])

        await store.flushCacheWrite()
        #expect(try await cache.load(owner: "user-1")?.threads.map(\.id) == ["t2"])
    }

    // MARK: - Return to the app (K3) and pushes (K2)

    @Test
    func aReturnToTheAppReadsAgainOnlyWhenTheDataIsStale() async {
        let tools = Self.quietTools()
        let store = makeStore(tools: tools)

        let firstRun = await store.refreshIfStale()
        #expect(firstRun)
        var reads = await tools.count(of: "list_accounts")
        #expect(reads == 1)
        #expect(store.lastRefresh != nil)

        let secondRun = await store.refreshIfStale()
        #expect(!secondRun)
        reads = await tools.count(of: "list_accounts")
        #expect(reads == 1)

        let agedRun = await store.refreshIfStale(maxAge: 0, now: Date().addingTimeInterval(1))
        #expect(agedRun)
        reads = await tools.count(of: "list_accounts")
        #expect(reads == 2)
    }

    @Test
    func aShortReturnCatchesUpOnlyMailAndRetriesAFailedRead() async throws {
        let tools = Self.quietTools()
        let store = makeStore(tools: tools)
        await store.bootstrap()
        let last = try #require(store.lastRefresh)
        let returnedAt = last.addingTimeInterval(70)
        let boards = await tools.count(of: "tasks_get_board")
        // Make the synthetic return independent of a real midnight crossing.
        store.lastRefresh = returnedAt
        #expect(await store.refreshIfStale(now: returnedAt))
        #expect(await tools.count(of: "list_accounts") == 2)
        #expect(await tools.count(of: "tasks_get_board") == boards)
        #expect(store.lastRefresh == returnedAt)
        store.lastRefresh = last
        #expect(!(await store.refreshIfStale(now: last)))
        store.mailErrorMessage = "Offline"
        #expect(await store.refreshIfStale(now: last))
        #expect(store.mailErrorMessage == nil)
        #expect(await tools.count(of: "list_accounts") == 3)
    }

    @Test
    func aPushRefreshesOnlyItsDomainAndSkipsAFreshOneWhileActive() async {
        let tools = Self.quietTools()
        let store = makeStore(tools: tools)
        await store.refreshMail()
        var mailReads = await tools.count(of: "list_accounts")
        #expect(mailReads == 1)

        await store.refresh(for: RemoteRefreshPlan(domains: [.mail]), appIsActive: true)
        mailReads = await tools.count(of: "list_accounts")
        #expect(mailReads == 1)

        await store.refresh(for: RemoteRefreshPlan(domains: [.mail]), appIsActive: false)
        mailReads = await tools.count(of: "list_accounts")
        #expect(mailReads == 2)

        await store.refresh(for: RemoteRefreshPlan(domains: [.brief]), appIsActive: true)
        let briefReads = await tools.count(of: "get_latest_daily_report")
        mailReads = await tools.count(of: "list_accounts")
        let boardReads = await tools.count(of: "tasks_get_board")
        #expect(briefReads == 1)
        #expect(mailReads == 2)
        #expect(boardReads == 0)
    }

    // MARK: - Brief (B1, B2, B3)

    @Test
    func aNewerSelectedEditionBecomesTheLatest() async {
        let tools = ScriptedTools { name, arguments, _ in
            switch name {
            case "get_latest_daily_report":
                return Self.report("a", generatedAt: 1_000, status: "ready")
            case "get_daily_report":
                let id = arguments["id"]?.stringValue ?? ""
                return Self.report(id, generatedAt: id == "b" ? 2_000 : 500, status: "ready")
            default:
                return .object([:])
            }
        }
        let store = makeStore(tools: tools)

        await store.refreshBrief()
        #expect(store.latestDailyReportID == "a")

        await store.selectDailyReport(id: "b")
        #expect(store.dailyReport?.id == "b")
        #expect(store.latestDailyReportID == "b")
        #expect(store.showsLatestDailyReport)

        await store.selectDailyReport(id: "c")
        #expect(store.dailyReport?.id == "c")
        #expect(store.latestDailyReportID == "b")
        #expect(!store.showsLatestDailyReport)
    }

    @Test
    func theShownEditionIsReadAgainWhileTheServerStillWritesIt() async {
        let tools = ScriptedTools { name, _, _ in
            switch name {
            case "get_latest_daily_report", "get_daily_report":
                return Self.report("p", generatedAt: 1_000, status: "partial")
            default:
                return .object([:])
            }
        }
        let store = makeStore(tools: tools)

        await store.refreshBrief()
        await store.selectDailyReport(id: "p")
        let reads = await tools.count(of: "get_daily_report")
        #expect(reads == 1)
    }

    @Test
    func theHistoryListTellsAFailureFromAnEmptyList() async {
        let failing = ScriptedTools { name, _, _ in
            guard name == "list_daily_reports" else { return .object([:]) }
            throw BackendError.server(status: 500, message: "history down")
        }
        let store = makeStore(tools: failing)

        await store.loadDailyReportHistory()
        #expect(store.historyError == "history down")
        #expect(!store.historyDidLoad)
        #expect(store.dailyReportHistory.isEmpty)
        // The brief page is not told about the list.
        #expect(store.briefError == nil)

        let empty = makeStore(tools: ScriptedTools { _, _, _ in .object(["reports": .array([])]) })
        await empty.loadDailyReportHistory()
        #expect(empty.historyError == nil)
        #expect(empty.historyDidLoad)
        #expect(empty.dailyReportHistory.isEmpty)

        let cancelled = makeStore(tools: ScriptedTools { _, _, _ in throw URLError(.cancelled) })
        await cancelled.loadDailyReportHistory()
        #expect(cancelled.historyError == nil)
    }

    // MARK: - Feature audit items

    @Test
    func bulkTriageNamesTheMailboxOfEachThread() async {
        let tools = ScriptedTools { _, _, _ in .object(["verdicts": .array([])]) }
        let store = makeStore(tools: tools)

        _ = await store.bulkTriage([thread("t1", epoch: 300)])

        let items = await tools.arguments(of: "bulk_triage").first?["items"]?.arrayValue
        #expect(items?.first?["account"] == .string("acct-1"))
        #expect(items?.first?["id"] == .string("acct-1:t1"))
    }

    @Test
    func aSavedBoardTheServerNoLongerHasIsForgotten() async {
        let key = "albatross.tasks.active-board"
        let tools = ScriptedTools { name, arguments, _ in
            guard name == "tasks_get_board" else { return .object([:]) }
            if arguments["boardId"] != nil {
                throw BackendError.server(status: 500, message: "Board not found or access denied.")
            }
            return Self.emptyBoard
        }
        let store = makeStore(tools: tools)
        store.activeBoardID = "gone-board"
        UserDefaults.standard.set("gone-board", forKey: key)

        await store.refreshToday()

        #expect(store.activeBoardID == nil)
        #expect(UserDefaults.standard.string(forKey: key) == nil)
        #expect(store.tasksDidLoad)
        #expect(store.taskError == nil)
        let boardReads = await tools.count(of: "tasks_get_board")
        #expect(boardReads == 2)
    }

    @Test
    func anotherBoardFailureKeepsTheBoardAndRecordsIt() async {
        let tools = ScriptedTools { name, _, _ in
            guard name == "tasks_get_board" else { return .object([:]) }
            throw BackendError.server(status: 500, message: "Rate limited.")
        }
        let store = makeStore(tools: tools)
        store.activeBoardID = "board-1"

        await store.refreshToday()

        #expect(store.activeBoardID == "board-1")
        #expect(store.taskError == "Rate limited.")
        #expect(TaskBoardRecovery.isBoardGone(BackendError.server(status: 404, message: "x")))
        #expect(!TaskBoardRecovery.isBoardGone(URLError(.timedOut)))
    }

    @Test
    func theCalendarMirrorIsStaleUntilReadAndAfterItsAge() async {
        let store = makeStore(tools: Self.quietTools())
        #expect(store.isCalendarMirrorStale())

        await store.refreshCalendar()
        #expect(!store.isCalendarMirrorStale())
        #expect(store.calendarDidLoad)

        store.calendarMirrorMaxAge = 0
        #expect(store.isCalendarMirrorStale(now: Date().addingTimeInterval(1)))
    }
}
