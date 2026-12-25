import Foundation
import Observation

// Needs you (docs/needs-you.md, phase 5): one read-through store for the
// page, the sidebar row, and the push routing. It reads the mobile v1
// routes with the app's own session. Two things stay on the device for each
// owner: whether the feature is on, and the last list without its codes
// (`NeedsYouCache`), so the page opens on rows and not on a wait.
// The Mac target shares this store; its shell wires the same calls.

@MainActor
@Observable
final class NeedsYouStore {
    static let path = "/api/mobile/v1/needs-you"
    /// A read is good for this long; a forced read ignores it.
    static let cacheLife: TimeInterval = 30
    /// A user outside the flag reads again this often at most.
    static let idleRecheck: TimeInterval = 10 * 60

    /// The Undo offer after Done, Later, Not mine, an RSVP, or Send reply.
    struct UndoNotice: Identifiable, Hashable, Sendable {
        let obligationID: String
        /// The action word: "Done", "Later", "Not mine", "Reply sent".
        let word: String
        let asker: String
        /// The end of the window, in epoch milliseconds.
        let until: ObligationMillis
        /// The other notices of a Today row that closed with this one. Undo
        /// brings them back too.
        var otherIDs: [String] = []

        var id: String { "\(obligationID):\(until)" }
        var summary: String { "\(word): \(asker)" }
    }

    private(set) var snapshot: NeedsYouSnapshot?
    /// True after the server answered in this session. The rows can be on the
    /// page before that: see `isReadable`.
    private(set) var loaded = false
    private(set) var isLoading = false
    private(set) var loadError: String?
    private(set) var undo: UndoNotice?
    /// The item an action runs on now, so its buttons wait.
    private(set) var busyID: String?
    private(set) var actionError: String?
    private var loadedAt: Date?
    private var revision = 0
    // Loads may overlap a post. Only clearing the session invalidates its result.
    private var ownerRevision = 0
    private var ownerID: String?
    private var cachedEnabled = false
    private var undoTimer: Task<Void, Never>?
    /// The rows that the server gave back for an action. A read that started
    /// before the action can answer after it, with the row as it was.
    private var answered: [String: ObligationView] = [:]
    private let defaults: UserDefaults
    private let cache: NeedsYouCache?

    init(defaults: UserDefaults = .standard, cache: NeedsYouCache? = nil) {
        self.defaults = defaults
        self.cache = cache
    }

    static func cacheKey(ownerID: String) -> String { "needsYou.enabled.\(ownerID)" }

    /// The server's answer, else the last answer for this owner.
    var isEnabled: Bool { snapshot?.enabled ?? cachedEnabled }
    /// True when there are rows to read: the server's answer, or the last list
    /// from this device while the answer is on its way.
    var isReadable: Bool { snapshot != nil }
    var timezone: String? { snapshot?.timezone }
    var items: [ObligationView] { snapshot?.items ?? [] }

    /// The owner changed: the rows go. The flag and the last list of the new
    /// owner are read, so the sidebar row and the page show at once.
    func activate(ownerID: String?, now: Date = .now) {
        guard self.ownerID != ownerID else { return }
        clear()
        self.ownerID = ownerID
        if let ownerID {
            cachedEnabled = defaults.bool(forKey: Self.cacheKey(ownerID: ownerID))
            if cachedEnabled { snapshot = cache?.load(owner: ownerID, now: now) }
        }
    }

    /// Sign-out: the list leaves the device and the memory together, so an
    /// answer that is still on its way cannot write it again.
    func forget() {
        if let ownerID { cache?.remove(owner: ownerID) }
        clear()
    }

    func clear() {
        ownerRevision += 1
        revision += 1
        snapshot = nil
        answered = [:]
        loaded = false
        isLoading = false
        loadError = nil
        loadedAt = nil
        ownerID = nil
        cachedEnabled = false
        busyID = nil
        actionError = nil
        undoTimer?.cancel()
        undoTimer = nil
        undo = nil
    }

    // MARK: - Reads of the rows

    func item(id: String) -> ObligationView? {
        items.first { $0.id == id }
    }

    /// The item of one mail thread: an open one first, else the newest.
    func item(accountID: String, threadID: String) -> ObligationView? {
        let matches = items.filter { $0.accountID == accountID && $0.threadID == threadID }
        if let open = matches.first(where: { !$0.isClosed }) { return open }
        return matches.max { $0.updatedAt < $1.updatedAt }
    }

    /// The rows with expired codes settled for this moment.
    func settledItems(now: Date = .now) -> [ObligationView] {
        NeedsYouGrouping.settleExpiredCodes(items, now: NeedsYouClock.millis(now))
    }

    func groups(now: Date = .now, extras: [NeedsYouExtra] = []) -> [NeedsYouGroup] {
        NeedsYouGrouping.groups(
            items: settledItems(now: now),
            extras: extras,
            now: NeedsYouClock.millis(now),
            timezone: timezone
        )
    }

    func summary(now: Date = .now, extras: [NeedsYouExtra] = []) -> NeedsYouSummary {
        NeedsYouGrouping.summary(of: groups(now: now, extras: extras))
    }

    /// The Now count for the sidebar row.
    func nowCount(now: Date = .now) -> Int {
        summary(now: now).now
    }

    /// The next moment a code on the list expires, for the page's wake.
    func nextCodeExpiry(now: Date = .now) -> Date? {
        NeedsYouGrouping.nextCodeExpiry(items, now: NeedsYouClock.millis(now)).map(NeedsYouClock.date)
    }

    // MARK: - The read

    /// Reads the snapshot. A fresh read within `cacheLife` is kept unless
    /// `force` is true.
    func load(_ transport: any BackendExchanging, force: Bool = false, now: Date = .now) async {
        if !force, loaded, let loadedAt, now.timeIntervalSince(loadedAt) < Self.cacheLife { return }
        revision += 1
        let requestRevision = revision
        isLoading = true
        defer { if revision == requestRevision { isLoading = false } }
        do {
            let exchange = try await transport.exchange(method: "GET", path: Self.path, body: nil)
            guard revision == requestRevision, !Task.isCancelled else { return }
            guard exchange.isSuccess, let body = exchange.body, let snapshot = NeedsYouSnapshot(json: body) else {
                loadError = Self.serverMessage(exchange) ?? exchange.errorMessage
                return
            }
            apply(keepingNewerAnswers(snapshot), now: now)
        } catch {
            guard revision == requestRevision, !Task.isCancelled else { return }
            loadError = error.localizedDescription
        }
    }

    private func keepingNewerAnswers(_ snapshot: NeedsYouSnapshot) -> NeedsYouSnapshot {
        var snapshot = snapshot
        for (index, row) in snapshot.items.enumerated() {
            guard let answer = answered[row.id] else { continue }
            if answer.updatedAt > row.updatedAt {
                snapshot.items[index] = answer
            } else {
                answered[row.id] = nil
            }
        }
        return snapshot
    }

    /// The app came to the front: a flag user reads again; another user
    /// checks the flag again now and then.
    func refreshOnForeground(_ transport: any BackendExchanging, now: Date = .now) async {
        if isEnabled || !loaded {
            await load(transport, force: true, now: now)
            return
        }
        if let loadedAt, now.timeIntervalSince(loadedAt) < Self.idleRecheck { return }
        await load(transport, force: true, now: now)
    }

    /// A push arrived. The list reads again when the feature is on.
    func refreshAfterPush(_ transport: any BackendExchanging, now: Date = .now) async {
        guard isEnabled else { return }
        await load(transport, force: true, now: now)
    }

    /// One snapshot, as a read or a fixture gives it.
    func apply(_ snapshot: NeedsYouSnapshot, now: Date = .now) {
        self.snapshot = snapshot
        loaded = true
        loadError = nil
        loadedAt = now
        cachedEnabled = snapshot.enabled
        if let ownerID {
            defaults.set(snapshot.enabled, forKey: Self.cacheKey(ownerID: ownerID))
        }
        saveCopy(now: now)
    }

    private func saveCopy(now: Date = .now) {
        guard let ownerID, let snapshot else { return }
        cache?.save(snapshot, owner: ownerID, now: now)
    }

    // MARK: - Actions

    /// Done, Later, Not mine, or an RSVP. The row the server gives back
    /// replaces the old one; an undo window opens when the server offers one.
    /// `others` are the other notices of a Today row. They follow the lead,
    /// and the rows change together so the list does not jump between posts.
    /// A notice that fails stays open under its own row, and says why.
    /// `seen` are the rows as the person saw them at the press. An action can
    /// wait for the one before it, and the list can read again in that time.
    /// The close is for the mail that was on the screen, not for a newer one.
    @discardableResult
    func act(
        _ action: ObligationAction,
        on id: String,
        others: [String] = [],
        seen: [ObligationView] = [],
        transport: any BackendExchanging,
        now: Date = .now
    ) async -> Bool {
        let session = ownerRevision
        let startedAt = Date.now
        var action = action
        // An answer is for the event as the list shows it now.
        if case .rsvp(let response, nil) = action { action = .rsvp(response, version: item(id: id)?.updatedAt) }
        let shown = seen.first { $0.id == id } ?? item(id: id)
        guard let result = await post(id: id, body: action.body(seen: shown), transport: transport),
              let outcome = ObligationActionResult(json: result) else { return false }
        let followers = await postToOthers(others, action: action, seen: seen, transport: transport)
        guard session == ownerRevision else { return false }
        replace(outcome.obligation)
        for follower in followers { replace(follower) }
        // The server's window keeps running while the other notices post, so
        // the offer reads the time after them. `now` stays the injected clock.
        let settled = now.addingTimeInterval(Date.now.timeIntervalSince(startedAt))
        if !others.isEmpty, let until = outcome.undoUntil, NeedsYouClock.millis(settled) >= until {
            // The window closed while the notices posted: an offer could only fail.
            dismissUndo()
        } else {
            offerUndo(for: outcome, word: action.noticeWord, otherIDs: followers.map(\.id), now: settled)
        }
        return true
    }

    /// Reverses the last close while its window is open, with every notice
    /// that closed with it.
    @discardableResult
    func undoLast(transport: any BackendExchanging, now: Date = .now) async -> Bool {
        let session = ownerRevision
        guard let undo else { return false }
        guard NeedsYouClock.millis(now) <= undo.until else {
            dismissUndo()
            return false
        }
        guard let result = await post(id: undo.obligationID, body: ObligationAction.undo.body, transport: transport),
              let outcome = ObligationActionResult(json: result) else { return false }
        let followers = await postToOthers(undo.otherIDs, action: .undo, transport: transport)
        guard session == ownerRevision else { return false }
        replace(outcome.obligation)
        for follower in followers { replace(follower) }
        dismissUndo()
        return true
    }

    /// One post at a time: `post` holds one busy item. The rows that answered
    /// come back, and the last failure stays on `actionError`.
    private func postToOthers(
        _ ids: [String],
        action: ObligationAction,
        seen: [ObligationView] = [],
        transport: any BackendExchanging
    ) async -> [ObligationView] {
        let session = ownerRevision
        var rows: [ObligationView] = []
        var failure: String?
        for id in ids {
            guard session == ownerRevision else { return [] }
            let shown = seen.first { $0.id == id } ?? item(id: id)
            if let result = await post(id: id, body: action.body(seen: shown), transport: transport),
               let outcome = ObligationActionResult(json: result) {
                rows.append(outcome.obligation)
            } else if let actionError {
                failure = actionError
            }
        }
        if session == ownerRevision, let failure { actionError = failure }
        return rows
    }

    func dismissUndo() {
        undoTimer?.cancel()
        undoTimer = nil
        undo = nil
    }

    /// The window closed: the offer goes.
    func expireUndo(now: Date = .now) {
        guard let undo, NeedsYouClock.millis(now) > undo.until else { return }
        dismissUndo()
    }

    /// The prepared reply of a mail `reply` obligation. It changes nothing, so
    /// an action does not wait for it: Undo has a few seconds only. The words
    /// can take longer than that. A failure is nil, and the person writes the
    /// reply without a prepared one.
    func prepareDraft(id: String, transport: any BackendExchanging) async -> ObligationDraft? {
        let session = ownerRevision
        let path = Self.actionPath(id: id, suffix: "draft")
        guard let exchange = try? await transport.exchange(method: "POST", path: path, body: .object([:])),
              session == ownerRevision, exchange.isSuccess, let body = exchange.body else { return nil }
        return ObligationDraft(json: body)
    }

    /// Sends the reply in the thread; the row closes as replied.
    /// `messageID` is the mail that the user read. When a newer one came, the
    /// server sends nothing and answers with `newerMail`.
    @discardableResult
    func sendReply(
        id: String, body: String, messageID: String? = nil, transport: any BackendExchanging, now: Date = .now
    ) async -> Bool {
        let text = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            actionError = "Write the reply first."
            return false
        }
        var reply: [String: JSONValue] = ["body": .string(text)]
        if let messageID { reply["messageId"] = .string(messageID) }
        guard let result = await post(id: id, suffix: "reply", body: .object(reply), transport: transport),
              let outcome = ObligationActionResult(json: result) else { return false }
        replace(outcome.obligation)
        offerUndo(for: outcome, word: "Reply sent", now: now)
        return true
    }

    /// Starts a run on the item's Albatross, or a new Albatross from it. The
    /// instruction is the user's own words for this one item.
    func startAlbatross(
        id: String, transport: any BackendExchanging, homeVersion: ObligationMillis? = nil, instruction: String? = nil
    ) async -> ObligationAlbatrossResult? {
        var body: [String: JSONValue] = [:]
        if let homeVersion { body["homeVersion"] = .number(homeVersion) }
        if let instruction, !instruction.isEmpty { body["instruction"] = .string(instruction) }
        guard let result = await post(id: id, suffix: "albatross", body: .object(body), transport: transport),
              let outcome = ObligationAlbatrossResult(json: result) else { return nil }
        replace(outcome.obligation)
        return outcome
    }

    /// The link of one row. The copy on this device does not hold it, so the
    /// list reads again before the link opens.
    func link(of item: ObligationView, transport: any BackendExchanging) async -> URL? {
        if let url = item.url { return url }
        guard item.linkIsMissing else { return nil }
        let session = ownerRevision
        await load(transport, force: true)
        guard session == ownerRevision else { return nil }
        if let url = self.item(id: item.id)?.url { return url }
        actionError = "The link did not load. Check your connection. Then try again."
        return nil
    }

    func clearActionError() {
        actionError = nil
    }

    // MARK: - Wiring

    /// `/api/mobile/v1/needs-you/<id>`, or `.../<id>/<suffix>`.
    static func actionPath(id: String, suffix: String? = nil) -> String {
        let base = "\(path)/\(id)"
        guard let suffix else { return base }
        return "\(base)/\(suffix)"
    }

    private func post(
        id: String,
        suffix: String? = nil,
        body: JSONValue,
        transport: any BackendExchanging
    ) async -> JSONValue? {
        let path = Self.actionPath(id: id, suffix: suffix)
        guard busyID == nil else { return nil }
        let session = ownerRevision
        busyID = id
        defer { if session == ownerRevision { busyID = nil } }
        actionError = nil
        do {
            let exchange = try await transport.exchange(method: "POST", path: path, body: body)
            guard session == ownerRevision else { return nil }
            guard exchange.isSuccess else {
                actionError = Self.errorMessage(for: exchange)
                return nil
            }
            guard let body = exchange.body else {
                actionError = "The server sent an empty answer."
                return nil
            }
            return body
        } catch {
            guard session == ownerRevision else { return nil }
            actionError = error.localizedDescription
            return nil
        }
    }

    /// The server's words for a reply that it did not send (NEWER_MAIL in lib/obligations/contract.ts).
    static let newerMail = "A newer mail came in this conversation. Read it, and then send your reply."

    /// The words of one failed action. A gone item says so; the rest use
    /// the server's line.
    static func errorMessage(for exchange: BackendExchange) -> String {
        switch exchange.status {
        case 404: "This item is no longer on your list."
        case 409: serverMessage(exchange) ?? "This item changed. Read it again."
        default: serverMessage(exchange) ?? exchange.errorMessage
        }
    }

    /// The server's line of a failed exchange. The mobile routes answer with
    /// the envelope `{ ok: false, requestID, error: { code, message,
    /// retryable } }`; an older route answers with `{ error: "..." }`.
    static func serverMessage(_ exchange: BackendExchange) -> String? {
        exchange.body?["error"]?["message"]?.stringValue?.nilIfBlank
            ?? exchange.body?["error"]?.stringValue?.nilIfBlank
    }

    private func replace(_ obligation: ObligationView) {
        guard var snapshot else { return }
        answered[obligation.id] = obligation
        if let index = snapshot.items.firstIndex(where: { $0.id == obligation.id }) {
            snapshot.items[index] = obligation
        } else {
            snapshot.items.append(obligation)
        }
        self.snapshot = snapshot
        saveCopy()
    }

    private func offerUndo(for outcome: ObligationActionResult, word: String, otherIDs: [String] = [], now: Date) {
        guard let until = outcome.undoUntil else {
            dismissUndo()
            return
        }
        undoTimer?.cancel()
        undo = UndoNotice(
            obligationID: outcome.obligation.id,
            word: word,
            asker: outcome.obligation.asker,
            until: until,
            otherIDs: otherIDs
        )
        let wait = max(0, until - NeedsYouClock.millis(now))
        undoTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(wait) + 50))
            guard !Task.isCancelled else { return }
            self?.expireUndo()
        }
    }
}
