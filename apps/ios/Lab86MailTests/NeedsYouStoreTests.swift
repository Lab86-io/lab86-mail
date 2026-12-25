import Foundation
import Testing
@testable import Lab86Mail

// The Needs you store against a scripted server: the read, the cached
// flag, the actions with their bodies, the Undo window, the draft, the
// reply, and Start in Albatross. Invented people only.
@MainActor
struct NeedsYouStoreTests {
    private static let now: ObligationMillis = 1_793_210_700_000

    private static func row(_ id: String, _ overrides: [String: JSONValue] = [:]) -> JSONValue {
        var object: [String: JSONValue] = [
            "id": .string(id),
            "kind": .string("reply"),
            "state": .string("open"),
            "source": .string("mail"),
            "sourceKey": .string("mail:acct_1:\(id)"),
            "accountId": .string("acct_1"),
            "threadId": .string("thread_\(id)"),
            "title": .string("Asks you to confirm the start date."),
            "asker": .string("Dana Whitfield"),
            "due": .string("soon"),
            "pushLevel": .string("normal"),
            "probability": .number(0.9),
            "createdAt": .number(now - 3_600_000),
            "updatedAt": .number(now - 3_600_000),
        ]
        for (key, value) in overrides { object[key] = value }
        return .object(object)
    }

    /// The mobile error envelope of `lib/mobile/v1/http.ts`.
    private static func envelope(code: String, message: String, retryable: Bool = false) -> JSONValue {
        .object([
            "ok": .bool(false),
            "requestID": .string("req-1"),
            "error": .object([
                "code": .string(code),
                "message": .string(message),
                "retryable": .bool(retryable),
            ]),
        ])
    }

    private static func snapshot(enabled: Bool = true, _ rows: [JSONValue]) -> JSONValue {
        .object(["enabled": .bool(enabled), "timezone": .string("America/Los_Angeles"), "items": .array(rows)])
    }

    private func makeDefaults() throws -> UserDefaults {
        let suite = "needs-you-store-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        return defaults
    }

    @Test("A read fills the rows, the zone, and the cached flag")
    func load() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([
            Self.row("ob_1"),
            Self.row("ob_2", ["kind": .string("code"), "code": .object(["value": .string("482913"), "expiresAt": .number(Self.now + 480_000)])]),
        ])
        let defaults = try makeDefaults()
        let store = NeedsYouStore(defaults: defaults)
        store.activate(ownerID: "owner-1")
        #expect(!store.isEnabled)
        await store.load(server.backend, now: Date(timeIntervalSince1970: Self.now / 1_000))
        #expect(store.loaded)
        #expect(store.isEnabled)
        #expect(store.timezone == "America/Los_Angeles")
        #expect(store.items.map(\.id) == ["ob_1", "ob_2"])
        #expect(store.nowCount(now: Date(timeIntervalSince1970: Self.now / 1_000)) == 1)
        #expect(defaults.bool(forKey: NeedsYouStore.cacheKey(ownerID: "owner-1")))
        #expect(server.recorded.first?.method == "GET")
        // A second read inside the cache life makes no request.
        await store.load(server.backend, now: Date(timeIntervalSince1970: Self.now / 1_000 + 5))
        #expect(server.requests.count == 1)
        await store.load(server.backend, force: true)
        #expect(server.requests.count == 2)
    }

    @Test("The cached flag shows the row before the first read, and sign-out clears it")
    func cachedFlag() throws {
        let defaults = try makeDefaults()
        defaults.set(true, forKey: NeedsYouStore.cacheKey(ownerID: "owner-1"))
        let store = NeedsYouStore(defaults: defaults)
        store.activate(ownerID: "owner-1")
        #expect(store.isEnabled)
        store.activate(ownerID: "owner-2")
        #expect(!store.isEnabled)
        store.activate(ownerID: "owner-1")
        #expect(store.isEnabled)
        store.activate(ownerID: nil)
        #expect(!store.isEnabled)
        #expect(!store.loaded)
    }

    // MARK: - The copy on the device

    private func makeCache() -> NeedsYouCache {
        NeedsYouCache(directory: FileManager.default.temporaryDirectory.appending(path: "needs-you-\(UUID().uuidString)"))
    }

    @Test("The page opens on the last list before the server answers")
    func opensFromTheDevice() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        server.routes[NeedsYouStore.path] = Self.snapshot([
            Self.row("ob_1", ["why": .string("Asks for one date."), "dueAt": .number(Self.now + 60_000), "url": .string("https://example.com/a")]),
        ])
        let defaults = try makeDefaults()
        let cache = makeCache()
        let first = NeedsYouStore(defaults: defaults, cache: cache)
        first.activate(ownerID: "owner-1", now: at)
        #expect(!first.isReadable)
        await first.load(server.backend, now: at)

        let next = NeedsYouStore(defaults: defaults, cache: cache)
        next.activate(ownerID: "owner-1", now: at.addingTimeInterval(3_600))
        #expect(next.isReadable)
        // The server has not answered: a push target still waits for it.
        #expect(!next.loaded)
        #expect(next.timezone == "America/Los_Angeles")
        // The link stays out: it can hold a meeting password.
        #expect(first.items.first?.url != nil)
        #expect(next.items.first?.url == nil)
        #expect(next.items.first?.hasLink == true)
        #expect(next.items.map(\.id) == first.items.map(\.id))
        #expect(next.items.map(\.why) == first.items.map(\.why))
        #expect(next.items.map(\.dueAt) == first.items.map(\.dueAt))
        // The stored list is not a fresh read, so the load asks the server.
        await next.load(server.backend, now: at.addingTimeInterval(3_600))
        #expect(next.loaded)
        #expect(server.requests.count == 2)
    }

    @Test("A code, a secret word, and an excerpt never reach the disk")
    func secretsStayOffTheDisk() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        server.routes[NeedsYouStore.path] = Self.snapshot([
            Self.row("ob_code", ["kind": .string("code"), "code": .object(["value": .string("482913")])]),
            Self.row("ob_word", ["title": .string("Your password reset link")]),
            Self.row("ob_quote", ["excerpt": .string("Use passcode 771204 to join.")]),
            Self.row("ob_digits", ["why": .string("Enter 650318 to confirm your identity.")]),
            Self.row("ob_letters", ["title": .string("Give X7K9QP at the desk")]),
            Self.row("ob_lower", ["title": .string("Enter x7k9qp to confirm your identity")]),
            Self.row("ob_words", ["title": .string("Type wxkqpl to continue")]),
            Self.row("ob_link", ["why": .string("Join at https://meet.example.com/j/88?pwd=abc")]),
            Self.row("ob_plain", ["excerpt": .string("Can you confirm Thursday?")]),
        ])
        let cache = makeCache()
        let store = NeedsYouStore(defaults: try makeDefaults(), cache: cache)
        store.activate(ownerID: "owner-1", now: at)
        await store.load(server.backend, now: at)
        #expect(store.items.count == 9)

        let copy = try #require(cache.load(owner: "owner-1", now: at))
        #expect(copy.items.map(\.id) == ["ob_plain"])
        let file = try #require(try FileManager.default.contentsOfDirectory(at: cache.directory, includingPropertiesForKeys: nil).first)
        let text = try String(contentsOf: file, encoding: .utf8)
        for plain in ["The plan for 2027", "Review #48291", "It costs $1200", "Lunch at 10am"] { #expect(!NeedsYouCache.mayHoldSecret(plain)) }
        #expect(NeedsYouCache.mayHoldSecret("482&nbsp;910") && NeedsYouCache.mayHoldSecret("482\u{00A0}910"))
        #expect(NeedsYouCache.mayHoldSecret("482&#160;910") && NeedsYouCache.mayHoldSecret("4829\u{200B}10"))
        for secret in ["482913", "771204", "650318", "X7K9QP", "x7k9qp", "wxkqpl", "pwd", "password", "Thursday"] { #expect(!text.contains(secret)) }
    }

    @Test("One owner never sees another owner's list, and sign-out removes it")
    func theCopyBelongsToOneOwner() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1")])
        let defaults = try makeDefaults()
        defaults.set(true, forKey: NeedsYouStore.cacheKey(ownerID: "owner-2"))
        let cache = makeCache()
        let store = NeedsYouStore(defaults: defaults, cache: cache)
        store.activate(ownerID: "owner-1")
        await store.load(server.backend)
        store.activate(ownerID: "owner-2")
        #expect(!store.isReadable)
        store.activate(ownerID: "owner-1")
        #expect(store.isReadable)

        store.forget()
        #expect(!store.isReadable)
        #expect(cache.load(owner: "owner-1") == nil)
        // The product cache removes the list too, so each way out is covered.
        store.activate(ownerID: "owner-1")
        await store.load(server.backend, force: true)
        #expect(cache.load(owner: "owner-1") != nil)
        try await ProductCache(directory: cache.directory).remove(owner: "owner-1")
        #expect(cache.load(owner: "owner-1") == nil)
    }

    @Test("A closed row stays closed in the copy, and an old or empty list is not kept")
    func theCopyFollowsTheList() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1")])
        server.routes[NeedsYouStore.actionPath(id: "ob_1")] = .object([
            "obligation": Self.row("ob_1", ["state": .string("done"), "closedAt": .number(Self.now)]),
        ])
        let cache = makeCache()
        let store = NeedsYouStore(defaults: try makeDefaults(), cache: cache)
        store.activate(ownerID: "owner-1", now: at)
        await store.load(server.backend, now: at)
        #expect(await store.act(.done, on: "ob_1", transport: server.backend, now: at))
        #expect(cache.load(owner: "owner-1")?.items.first?.state == .done)

        let snapshot = try #require(store.snapshot)
        cache.save(snapshot, owner: "owner-1", now: at)
        #expect(cache.load(owner: "owner-1", now: at.addingTimeInterval(NeedsYouCache.maxAge + 1)) == nil)
        store.apply(NeedsYouSnapshot(enabled: true, timezone: "America/Los_Angeles", items: []), now: at)
        #expect(cache.load(owner: "owner-1", now: at) == nil)
    }

    @Test("A read that is older than an action does not open the row again")
    func anOldAnswerLoses() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1")])
        server.routes[NeedsYouStore.actionPath(id: "ob_1")] = .object([
            "obligation": Self.row("ob_1", ["state": .string("done"), "updatedAt": .number(Self.now)]),
        ])
        let store = NeedsYouStore(defaults: try makeDefaults())
        store.activate(ownerID: "owner-1")
        await store.load(server.backend)
        #expect(await store.act(.done, on: "ob_1", transport: server.backend))
        // The same old answer arrives again: it left the server before the action.
        await store.load(server.backend, force: true)
        #expect(store.items.first?.state == .done)
        // A newer answer wins: another device opened the item again.
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", ["updatedAt": .number(Self.now + 1)])])
        await store.load(server.backend, force: true)
        #expect(store.items.first?.state == .open)
    }

    @Test("A failed read keeps the error and the page can retry")
    func loadError() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.envelope(code: "SERVER_ERROR", message: "down", retryable: true)
        server.statuses[NeedsYouStore.path] = 500
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        #expect(!store.loaded)
        #expect(store.loadError == "down")
        #expect(!store.isEnabled)
        server.statuses[NeedsYouStore.path] = 200
        server.routes[NeedsYouStore.path] = Self.snapshot(enabled: false, [])
        await store.load(server.backend, force: true)
        #expect(store.loaded)
        #expect(store.loadError == nil)
        // A user outside the flag reads again only now and then.
        await store.refreshAfterPush(server.backend)
        #expect(server.requests.count == 2)
    }

    @Test("Done posts its body, replaces the row, and opens the Undo window")
    func done() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1")])
        let actionPath = NeedsYouStore.actionPath(id: "ob_1")
        #expect(actionPath == "/api/mobile/v1/needs-you/ob_1")
        server.routes[actionPath] = .object([
            "obligation": Self.row("ob_1", ["state": .string("done"), "closeReason": .string("user_done_no_reply"), "closedAt": .number(Self.now)]),
            "undoUntil": .number(Self.now + 10_000),
        ])
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        #expect(await store.act(.done, on: "ob_1", transport: server.backend, now: at))
        let request = try #require(server.recorded.last { $0.path == actionPath })
        #expect(request.method == "POST")
        #expect(request.body == .object(["action": .string("done")]))
        #expect(store.item(id: "ob_1")?.state == .done)
        #expect(store.item(id: "ob_1")?.closeReason == .userDoneNoReply)
        #expect(store.undo?.obligationID == "ob_1")
        #expect(store.undo?.until == Self.now + 10_000)
        #expect(store.undo?.summary == "Done: Dana Whitfield")
        #expect(store.busyID == nil)

        // Undo posts its body and the row comes back.
        server.routes[actionPath] = .object(["obligation": Self.row("ob_1")])
        #expect(await store.undoLast(transport: server.backend, now: at))
        #expect(server.recorded.last?.body == .object(["action": .string("undo")]))
        #expect(store.item(id: "ob_1")?.state == .open)
        #expect(store.undo == nil)
    }

    @Test("A bundled row closes all of its notices, and Undo brings them all back")
    func bundledRow() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let notice: [String: JSONValue] = ["kind": .string("change"), "asker": .string("Lumen Hosting")]
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", notice), Self.row("ob_2", notice), Self.row("ob_3", notice)])
        let closed = notice.merging(["state": .string("done"), "closeReason": .string("user_done")]) { _, new in new }
        for id in ["ob_1", "ob_2", "ob_3"] {
            server.routes[NeedsYouStore.actionPath(id: id)] = .object([
                "obligation": Self.row(id, closed),
                "undoUntil": .number(Self.now + 10_000),
            ])
        }
        let store = NeedsYouStore(defaults: try makeDefaults())
        store.activate(ownerID: "owner-1")
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        await store.load(server.backend, now: at)

        #expect(await store.act(.done, on: "ob_1", others: ["ob_2", "ob_3"], transport: server.backend, now: at))
        #expect(store.items.allSatisfy { $0.isClosed })
        #expect(store.undo?.obligationID == "ob_1")
        #expect(store.undo?.otherIDs == ["ob_2", "ob_3"])
        #expect(store.busyID == nil)

        for id in ["ob_1", "ob_2", "ob_3"] {
            server.routes[NeedsYouStore.actionPath(id: id)] = .object(["obligation": Self.row(id, notice)])
        }
        #expect(await store.undoLast(transport: server.backend, now: at))
        #expect(store.items.allSatisfy { !$0.isClosed })
        #expect(store.undo == nil)
        let undone = server.recorded.filter { $0.body == .object(["action": .string("undo")]) }.map(\.path)
        #expect(undone == ["ob_1", "ob_2", "ob_3"].map { NeedsYouStore.actionPath(id: $0) })
    }

    @Test("Each close names the mail of its own row")
    func theCloseNamesItsMail() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let ids = ["ob_1", "ob_2"]
        server.routes[NeedsYouStore.path] = Self.snapshot(ids.map { Self.row($0, ["messageId": .string("m_\($0)")]) })
        for id in ids {
            server.routes[NeedsYouStore.actionPath(id: id)] = .object(["obligation": Self.row(id, ["state": .string("done")])])
        }
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        #expect(await store.act(.done, on: "ob_1", others: ["ob_2"], transport: server.backend))
        let named = server.recorded.filter { $0.method == "POST" }.map { $0.body?["messageId"]?.stringValue }
        #expect(named == ["m_ob_1", "m_ob_2"])
    }

    @Test("A close is for the mail that was on the screen, and not for a newer one")
    func theCloseIsForTheMailThatWasSeen() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let ids = ["ob_1", "ob_2"]
        func serve(_ mail: String) { server.routes[NeedsYouStore.path] = Self.snapshot(ids.map { Self.row($0, ["messageId": .string("\(mail)_\($0)")]) }) }
        for id in ids {
            server.routes[NeedsYouStore.actionPath(id: id)] = .object(["obligation": Self.row(id, ["state": .string("done")])])
        }
        let store = NeedsYouStore(defaults: try makeDefaults())
        serve("old")
        await store.load(server.backend)
        let seen = store.items
        // The list reads again between the press and its turn.
        serve("new")
        await store.load(server.backend, force: true)
        #expect(await store.act(.done, on: "ob_1", others: ["ob_2"], seen: seen, transport: server.backend))
        let named = server.recorded.filter { $0.method == "POST" }.map { $0.body?["messageId"]?.stringValue }
        #expect(named == ["old_ob_1", "old_ob_2"])
    }

    @Test("A row from the copy on the device gets its link from the server")
    func aLinkThatIsNotOnTheDevice() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        let slack: [String: JSONValue] = ["source": .string("slack"), "url": .string("https://slack.example.com/p1"), "accountId": .null, "threadId": .null]
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", slack)])
        let defaults = try makeDefaults()
        let cache = makeCache()
        let first = NeedsYouStore(defaults: defaults, cache: cache)
        first.activate(ownerID: "owner-1", now: at)
        await first.load(server.backend, now: at)

        let store = NeedsYouStore(defaults: defaults, cache: cache)
        store.activate(ownerID: "owner-1", now: at)
        let row = try #require(store.items.first)
        #expect(row.url == nil)
        #expect(ItemActions.list(for: row, now: Self.now, timezone: nil).first?.label == "Reply in Slack")
        // Offline: the button says why nothing opens.
        server.statuses[NeedsYouStore.path] = 500
        #expect(await store.link(of: row, transport: server.backend) == nil)
        #expect(store.actionError?.hasPrefix("The link did not load.") == true)
        server.statuses[NeedsYouStore.path] = 200
        #expect(await store.link(of: row, transport: server.backend)?.absoluteString == "https://slack.example.com/p1")
        // A row with no link at all asks for nothing.
        let count = server.requests.count
        #expect(await store.link(of: ObligationView(json: Self.row("ob_2"))!, transport: server.backend) == nil)
        #expect(server.requests.count == count)
    }

    /// Runs `during` while the server writes the words.
    private struct SlowDraft: BackendExchanging {
        let during: @MainActor @Sendable () async -> Void

        func exchange(method: String, path: String, body: JSONValue?) async throws -> BackendExchange {
            await during()
            return BackendExchange(status: 503, body: nil)
        }
    }

    @Test("Undo works while a reply is prepared, and a failed preparation says nothing")
    func undoDuringAPreparation() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1"), Self.row("ob_2")])
        let path = NeedsYouStore.actionPath(id: "ob_1")
        server.routes[path] = .object(["obligation": Self.row("ob_1", ["state": .string("done")]), "undoUntil": .number(Self.now + 10_000)])
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        #expect(await store.act(.done, on: "ob_1", transport: server.backend, now: at))
        server.routes[path] = .object(["obligation": Self.row("ob_1")])
        let backend = server.backend
        let draft = await store.prepareDraft(id: "ob_2", transport: SlowDraft {
            let undone = await store.undoLast(transport: backend, now: at)
            #expect(undone)
        })
        #expect(draft == nil)
        #expect(store.actionError == nil)
        #expect(store.item(id: "ob_1")?.state == .open)
    }

    @Test("A notice that fails stays open and says why, and Undo leaves it out")
    func bundledRowWithAFailure() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        let notice: [String: JSONValue] = ["kind": .string("change"), "asker": .string("Lumen Hosting")]
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", notice), Self.row("ob_2", notice)])
        let closed = notice.merging(["state": .string("done"), "closeReason": .string("user_done")]) { _, new in new }
        server.routes[NeedsYouStore.actionPath(id: "ob_1")] = .object([
            "obligation": Self.row("ob_1", closed),
            "undoUntil": .number(Self.now + 10_000),
        ])
        let failedPath = NeedsYouStore.actionPath(id: "ob_2")
        server.routes[failedPath] = Self.envelope(code: "not_found", message: "Gone")
        server.statuses[failedPath] = 404
        let store = NeedsYouStore(defaults: try makeDefaults())
        store.activate(ownerID: "owner-1")
        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        await store.load(server.backend, now: at)

        #expect(await store.act(.done, on: "ob_1", others: ["ob_2"], transport: server.backend, now: at))
        #expect(store.item(id: "ob_1")?.isClosed == true)
        #expect(store.item(id: "ob_2")?.isClosed == false)
        #expect(store.actionError == "This item is no longer on your list.")
        #expect(store.undo?.otherIDs == [])
    }

    @Test("Later, Not mine, and an RSVP send their bodies; an RSVP has no Undo; the window closes when it passes")
    func otherActions() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1"), Self.row("ob_2", ["kind": .string("rsvp"), "source": .string("calendar")])])
        let path1 = NeedsYouStore.actionPath(id: "ob_1")
        let path2 = NeedsYouStore.actionPath(id: "ob_2")
        server.routes[path1] = .object(["obligation": Self.row("ob_1", ["state": .string("snoozed"), "snoozedUntil": .number(Self.now + 3 * 3_600_000)])])
        // As the server: the calendar answer already went out, so an RSVP gives no undo window.
        server.routes[path2] = .object(["obligation": Self.row("ob_2", ["state": .string("done"), "closeReason": .string("event_passed")])])
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        let at = Date(timeIntervalSince1970: Self.now / 1_000)

        #expect(await store.act(.later(until: Self.now + 3 * 3_600_000), on: "ob_1", transport: server.backend, now: at))
        #expect(server.recorded.last?.body == .object(["action": .string("later"), "until": .number(Self.now + 3 * 3_600_000)]))
        #expect(store.item(id: "ob_1")?.state == .snoozed)
        // No undo offer without a window from the server.
        #expect(store.undo == nil)

        #expect(await store.act(.rsvp(.yes), on: "ob_2", transport: server.backend, now: at))
        // The answer names the event as the person saw it.
        #expect(server.recorded.last?.body == .object([
            "action": .string("rsvp"), "response": .string("yes"), "version": .number(Self.now - 3_600_000),
        ]))
        // The row closes, and no Undo is offered for an answer that already went out.
        #expect(store.item(id: "ob_2")?.state == .done)
        #expect(store.item(id: "ob_2")?.closeReason == .eventPassed)
        #expect(store.undo == nil)
        let requests = server.recorded.count
        #expect(await store.undoLast(transport: server.backend, now: at) == false)
        #expect(server.recorded.count == requests)

        server.routes[path1] = .object(["obligation": Self.row("ob_1", ["state": .string("dismissed"), "closeReason": .string("not_mine")]), "undoUntil": .number(Self.now + 10_000)])
        #expect(await store.act(.notMine, on: "ob_1", transport: server.backend, now: at))
        #expect(server.recorded.last?.body == .object(["action": .string("not_mine")]))
        #expect(store.undo?.word == "Not mine")
        store.expireUndo(now: Date(timeIntervalSince1970: (Self.now + 9_000) / 1_000))
        #expect(store.undo != nil)
        store.expireUndo(now: Date(timeIntervalSince1970: (Self.now + 11_000) / 1_000))
        #expect(store.undo == nil)
        // Undo after the window makes no request.
        #expect(await store.undoLast(transport: server.backend) == false)

        #expect(await store.act(.notMine, on: "ob_1", transport: server.backend, now: at))
        #expect(store.undo?.word == "Not mine")
        store.dismissUndo()
        #expect(store.undo == nil)
    }

    @Test("A gone item and a conflict say so, and the row stays as it was")
    func actionErrors() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1")])
        let path = NeedsYouStore.actionPath(id: "ob_1")
        server.routes[path] = Self.envelope(code: "NOT_FOUND", message: "Not found.")
        server.statuses[path] = 404
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        #expect(await store.act(.done, on: "ob_1", transport: server.backend) == false)
        #expect(store.actionError == "This item is no longer on your list.")
        #expect(store.item(id: "ob_1")?.state == .open)
        store.clearActionError()
        #expect(store.actionError == nil)

        server.statuses[path] = 409
        server.routes[path] = Self.envelope(code: "CONFLICT", message: "The reply already went out.")
        #expect(await store.act(.undo, on: "ob_1", transport: server.backend) == false)
        #expect(store.actionError == "The reply already went out.")

        // A refused RSVP answer (400) shows the server's line from the envelope.
        server.statuses[path] = 400
        server.routes[path] = Self.envelope(code: "INVALID_REQUEST", message: "Only an invitation has an answer.")
        #expect(await store.act(.rsvp(.yes), on: "ob_1", transport: server.backend) == false)
        #expect(store.actionError == "Only an invitation has an answer.")

        // An older route that answers `{ error: "..." }` still reads.
        server.statuses[path] = 409
        server.routes[path] = .object(["error": .string("This item is already closed.")])
        #expect(await store.act(.done, on: "ob_1", transport: server.backend) == false)
        #expect(store.actionError == "This item is already closed.")
    }

    @Test("The draft and the reply use their own routes")
    func draftAndReply() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", ["draftReady": .bool(true)])])
        let draftPath = NeedsYouStore.actionPath(id: "ob_1", suffix: "draft")
        let replyPath = NeedsYouStore.actionPath(id: "ob_1", suffix: "reply")
        #expect(draftPath == "/api/mobile/v1/needs-you/ob_1/draft")
        server.routes[draftPath] = .object([
            "draft": .object([
                "to": .array([.string("dana@northwindlegal.example.com")]),
                "cc": .array([]),
                "subject": .string("Re: SOW"),
                "body": .string("Hi Dana,\nNovember 16 works on our side."),
            ]),
        ])
        server.routes[replyPath] = .object([
            "obligation": Self.row("ob_1", ["state": .string("done"), "closeReason": .string("sent_reply"), "closedAt": .number(Self.now)]),
            "undoUntil": .number(Self.now + 10_000),
        ])
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        let draft = try #require(await store.prepareDraft(id: "ob_1", transport: server.backend))
        #expect(draft.to == ["dana@northwindlegal.example.com"])
        #expect(server.recorded.last?.method == "POST")
        #expect(server.recorded.last?.path == draftPath)

        // An empty reply never leaves the device.
        #expect(await store.sendReply(id: "ob_1", body: "  \n", transport: server.backend) == false)
        #expect(store.actionError == "Write the reply first.")
        #expect(server.recorded.last?.path == draftPath)

        // The reply names the mail that the user read. The server refuses it when a newer one came.
        #expect(await store.sendReply(id: "ob_1", body: "Yes.", messageID: "m_1", transport: server.backend))
        #expect(server.recorded.last?.body == .object(["body": .string("Yes."), "messageId": .string("m_1")]))

        let at = Date(timeIntervalSince1970: Self.now / 1_000)
        #expect(await store.sendReply(id: "ob_1", body: " \(draft.body) ", transport: server.backend, now: at))
        #expect(server.recorded.last?.path == replyPath)
        #expect(server.recorded.last?.body == .object(["body": .string(draft.body)]))
        #expect(store.item(id: "ob_1")?.closeReason == .sentReply)
        #expect(store.undo?.word == "Reply sent")
    }

    @Test("Start in Albatross gives the Albatross and replaces the row")
    func startAlbatross() async throws {
        let server = StubBackendServer()
        defer { server.tearDown() }
        server.routes[NeedsYouStore.path] = Self.snapshot([Self.row("ob_1", ["kind": .string("action")])])
        let path = NeedsYouStore.actionPath(id: "ob_1", suffix: "albatross")
        server.routes[path] = .object([
            "workId": .string("work_9"),
            "created": .bool(true),
            "obligation": Self.row("ob_1", ["kind": .string("action"), "workId": .string("work_9"), "workTitle": .string("Q3 review deck")]),
        ])
        let store = NeedsYouStore(defaults: try makeDefaults())
        await store.load(server.backend)
        let result = try #require(await store.startAlbatross(id: "ob_1", transport: server.backend, homeVersion: Self.now))
        #expect(server.recorded.last?.body == .object(["homeVersion": .number(Self.now)]))
        // The user's own words for this item go with it.
        _ = await store.startAlbatross(id: "ob_1", transport: server.backend, instruction: "Compare the two quotes.")
        #expect(server.recorded.last?.body == .object(["instruction": .string("Compare the two quotes.")]))
        #expect(result.workID == "work_9")
        #expect(result.created)
        #expect(store.item(id: "ob_1")?.workTitle == "Q3 review deck")
        #expect(server.recorded.last?.path == path)
    }

    private struct SwitchingTransport: BackendExchanging {
        let result: JSONValue
        let changeSession: @MainActor @Sendable () -> Void

        func exchange(method: String, path: String, body: JSONValue?) async throws -> BackendExchange {
            await changeSession()
            return BackendExchange(status: 200, body: result)
        }
    }

    @Test("A late preparation cannot put another owner's mail or work on Home")
    func preparationAfterSwitch() async throws {
        let store = NeedsYouStore(defaults: try makeDefaults())
        store.activate(ownerID: "first")
        let second = try #require(NeedsYouSnapshot(json: Self.snapshot([Self.row("other")])))
        let transport = SwitchingTransport(result: .object([
            "workId": .string("work_9"),
            "created": .bool(true),
            "obligation": Self.row("first-mail", ["workId": .string("work_9")]),
        ])) {
            store.activate(ownerID: "second")
            store.apply(second)
        }
        let result = await store.startAlbatross(id: "first-mail", transport: transport, homeVersion: Self.now)
        #expect(result == nil)
        #expect(store.items.map(\.id) == ["other"])
        #expect(store.busyID == nil)
    }

    @Test("A push tap finds its item by the thread, the open one first")
    func itemByThread() throws {
        let store = NeedsYouStore(defaults: try makeDefaults())
        let snapshot = try #require(NeedsYouSnapshot(json: Self.snapshot([
            Self.row("old", ["threadId": .string("thread_x"), "state": .string("done"), "updatedAt": .number(Self.now)]),
            Self.row("live", ["threadId": .string("thread_x"), "updatedAt": .number(Self.now - 10)]),
            Self.row("other"),
        ])))
        store.apply(snapshot)
        #expect(store.item(accountID: "acct_1", threadID: "thread_x")?.id == "live")
        #expect(store.item(accountID: "acct_1", threadID: "thread_other")?.id == "other")
        #expect(store.item(accountID: "acct_2", threadID: "thread_x") == nil)
        store.clear()
        #expect(store.items.isEmpty)
        #expect(!store.loaded)
    }
}
