import Foundation

/// The work behind the Inbox widget: it reads the rows, and it sends a button
/// press. It runs in the widget extension while the app is closed. The actor
/// keeps two presses, or a press and a read, from writing over each other.
actor WidgetInboxService {
    struct Plan: Equatable, Sendable {
        let boards: [WidgetInboxBoard]
        let reloadAt: Date
    }

    static let shared = WidgetInboxService()

    private let files: WidgetInboxFiles
    private let credentials: any WidgetCredentialStoring
    private let appSnapshot: URL?
    private let client: @Sendable (WidgetCredential) -> WidgetInboxClient
    private let now: @Sendable () -> Date
    private let calendar: Calendar
    private let patience: Duration
    /// Older rows than this are not worth a place on the Home Screen.
    private static let keepFor: TimeInterval = 3 * 24 * 60 * 60
    private var inFlight: Set<String> = []

    init(
        files: WidgetInboxFiles = .shared,
        credentials: any WidgetCredentialStoring = WidgetKeychain(),
        appSnapshot: URL? = InboxWidgetSnapshot.containerURL(),
        client: @escaping @Sendable (WidgetCredential) -> WidgetInboxClient = { WidgetInboxClient(credential: $0) },
        now: @escaping @Sendable () -> Date = { .now },
        calendar: Calendar = .current,
        patience: Duration = .seconds(2)
    ) {
        self.files = files
        self.credentials = credentials
        self.appSnapshot = appSnapshot
        self.client = client
        self.now = now
        self.calendar = calendar
        self.patience = patience
    }

    // MARK: - Read

    func plan(for scope: WidgetInboxScope) async -> Plan { await plan(for: scope, mayRenew: true) }

    private func plan(for scope: WidgetInboxScope, mayRenew: Bool) async -> Plan {
        let start = now()
        guard let credential = credentials.read(), credential.isUsable(at: start) else { return withoutToken(scope, at: start) }
        // A press is on the screen now. Draw it from the file at once, and read
        // the network when its Undo ends.
        if let until = files.closes(at: start).filter({ $0.undoUntil > start && !$0.wantsUndo && $0.state != .refused }).map(\.undoUntil).max(),
           let page = files.page(for: scope) {
            return Plan(boards: boards(page, scope, at: start), reloadAt: until.addingTimeInterval(1))
        }
        for close in files.closes(at: start) { await settle(close.row.id, with: credential) }
        do {
            let page = try await client(credential).page(scope)
            // Sign-out during the read wins, and so does the next person. The
            // app removes the token first and the files second, so the check
            // after the write finds each case that the first one misses.
            guard isSignedIn(credential.ownerID) else { return await afterSignOut(scope, mayRenew: mayRenew) }
            files.save(page, for: scope)
            guard isSignedIn(credential.ownerID) else {
                files.removePage(scope)
                return await afterSignOut(scope, mayRenew: mayRenew)
            }
            return Plan(boards: boards(page, scope, at: now()), reloadAt: nextRead(after: now()))
        } catch .signIn {
            // The app can renew the token during the read. Only the token that
            // the server refused is removed.
            if let current = credentials.read(), current.token != credential.token {
                return mayRenew ? await plan(for: scope, mayRenew: false) : offline(scope)
            }
            // The rows of the app belong to the same sign-in, so they go too.
            credentials.remove()
            files.removeMail()
            InboxWidgetSnapshot.remove(at: appSnapshot)
            return withoutToken(scope, at: now())
        } catch {
            return offline(scope)
        }
    }

    private func isSignedIn(_ ownerID: String) -> Bool { credentials.read()?.ownerID == ownerID }

    /// Another person can be signed in now. That person's rows and presses stay.
    private func afterSignOut(_ scope: WidgetInboxScope, mayRenew: Bool) async -> Plan {
        guard credentials.read() != nil else {
            files.removeMail()
            return withoutToken(scope, at: now())
        }
        return mayRenew ? await plan(for: scope, mayRenew: false) : offline(scope)
    }

    /// The last rows, while they still say something useful.
    private func savedPage(_ scope: WidgetInboxScope, at date: Date) -> WidgetInboxPage? {
        files.page(for: scope).flatMap { date.timeIntervalSince($0.readAt) < Self.keepFor ? $0 : nil }
    }

    /// The last rows, with their time.
    private func offline(_ scope: WidgetInboxScope) -> Plan {
        let at = now()
        let page = savedPage(scope, at: at)
        // One bad moment gets a quick second try. A long fault must not use up the reloads of the day.
        let isRecent = page.map { at.timeIntervalSince($0.readAt) < 60 * 60 } ?? false
        let retry = at.addingTimeInterval((isRecent ? 12 : 40) * 60)
        guard let page else {
            return Plan(boards: [.message(.unreachable, scope: scope, names: files.choices, palette: files.palette, date: at)], reloadAt: retry)
        }
        return Plan(boards: boards(page, scope, at: at), reloadAt: retry)
    }

    /// The accounts and Areas for Edit Widget. A new widget can have no read yet.
    func choices() async -> WidgetInboxFiles.Choices {
        if files.choices.accounts.isEmpty { _ = await plan(for: .needsReply) }
        return files.choices
    }

    /// The last rows, with no network. The gallery and the first draw use it.
    func snapshot(for scope: WidgetInboxScope) -> WidgetInboxBoard? {
        let at = now()
        guard credentials.read()?.isUsable(at: at) == true, let page = savedPage(scope, at: at) else { return nil }
        return boards(page, scope, at: at).first
    }

    /// The rows come from the app when there is no token yet (an older server,
    /// or the first minutes after an update). They have no buttons.
    private func withoutToken(_ scope: WidgetInboxScope, at date: Date) -> Plan {
        let later = date.addingTimeInterval(60 * 60)
        // The app knows only its unread rows. No rows there does not mean that nothing needs a reply.
        if let snapshot = InboxWidgetSnapshot.read(from: appSnapshot, at: date), let page = snapshot.page(for: scope), !page.rows.isEmpty {
            return Plan(boards: boards(page, scope, at: date), reloadAt: min(later, snapshot.expiresAt))
        }
        return Plan(boards: [.message(.signIn, scope: scope, names: files.choices, palette: files.palette, date: date)], reloadAt: later)
    }

    private func boards(_ page: WidgetInboxPage, _ scope: WidgetInboxScope, at date: Date) -> [WidgetInboxBoard] {
        let app = InboxWidgetSnapshot.read(from: appSnapshot, at: date)
        return WidgetInboxBoard.boards(
            page: page, scope: scope, closes: files.closes(at: date), hiddenByApp: app?.hiddenRows(of: page) ?? [],
            palette: files.palette, now: date, calendar: calendar
        )
    }

    /// iOS gives a widget 40 to 70 reloads each day. This plan uses about 45,
    /// so a push and a button press still have room.
    private func nextRead(after date: Date) -> Date {
        let hour = calendar.component(.hour, from: date)
        return date.addingTimeInterval((hour < 6 ? 75 : 25) * 60)
    }

    // MARK: - Buttons

    /// Done or Archive. The row changes in the file first, so the widget can
    /// draw it before the server answers. `shown` is the mail that the person
    /// saw: when a newer one is in the file, nothing closes, and the widget
    /// draws the new row.
    func close(
        _ rowID: String, in scope: WidgetInboxScope, shown: String? = nil, drawNow: @escaping @Sendable () -> Void = {}
    ) async {
        guard let credential = credentials.read(),
              let row = files.page(for: scope)?.rows.first(where: { $0.id == rowID }), row.action != nil else { return }
        if let shown, shown != row.shown { return drawNow() }
        let start = now()
        files.save(files.closes(at: start).filter { $0.row.id != rowID } + [WidgetInboxClose(row: row, scope: scope, startedAt: start)])
        drawNow()
        await settleSoon(rowID, with: credential, drawNow: drawNow)
    }

    func undo(_ rowID: String, drawNow: @escaping @Sendable () -> Void = {}) async {
        guard let close = files.closes(at: now()).first(where: { $0.row.id == rowID }), let credential = credentials.read() else { return }
        change(close) { $0.wantsUndo = true }
        await settleSoon(rowID, with: credential, drawNow: drawNow)
    }

    /// iOS draws the widget again when the button's work ends. A slow server
    /// must not hold the press on the screen, so the wait is short. The request
    /// goes on, and a late answer draws again. The next timeline sends again
    /// what did not arrive.
    private func settleSoon(_ rowID: String, with credential: WidgetCredential, drawNow: @escaping @Sendable () -> Void) async {
        let (ended, end) = AsyncStream.makeStream(of: Void.self)
        let patience = patience
        let limit = ContinuousClock.now + patience
        Task {
            await settle(rowID, with: credential)
            end.finish()
            if ContinuousClock.now >= limit { drawNow() }
        }
        Task {
            try? await Task.sleep(for: patience)
            end.finish()
        }
        for await _ in ended {}
    }

    /// Sends what is not sent yet for one row: the change, then its Undo. A new
    /// press can come during a request, so it reads the file again after each one.
    private func settle(_ rowID: String, with credential: WidgetCredential) async {
        guard inFlight.insert(rowID).inserted else { return }
        defer { inFlight.remove(rowID) }
        // A change and its Undo are two steps. The limit is for a phone that
        // cannot write the file: the state then stays, and the loop must end.
        for _ in 0..<4 {
            guard let close = files.closes(at: now()).first(where: { $0.row.id == rowID }) else { return }
            switch (close.state, close.wantsUndo) {
            case (.sending, true) where !close.wasTried:
                // Undo before the first send: there is nothing to reverse.
                forget(close)
            case (.sending, true):
                // The answer was lost, and the server can have the change.
                do {
                    try await client(credential).undo(close)
                    forget(close)
                } catch .refused {
                    // The change did not arrive, or its Undo ended. The next read shows which one.
                    forget(close)
                } catch {
                    return
                }
            case (.sending, false):
                change(close) { $0.wasTried = true }
                do {
                    let result = try await client(credential).close(close)
                    let at = now()
                    change(close) {
                        $0.state = .sent
                        $0.answeredAt = at
                        if $0.row.action == .archive, !result.canUndo {
                            // It was archived before, so there is nothing to undo.
                            $0.undoUntil = $0.startedAt
                        } else if at.timeIntervalSince($0.startedAt) < 3 {
                            // The server counts its ten seconds from the change, not from the press.
                            $0.undoUntil = at.addingTimeInterval(result.undoFor ?? WidgetInboxClose.undoWindow)
                        }
                    }
                } catch .refused {
                    let at = now()
                    change(close) { $0.state = .refused; $0.answeredAt = at }
                } catch {
                    return
                }
            case (.sent, true):
                do {
                    try await client(credential).undo(close)
                    forget(close)
                } catch .refused {
                    // The Undo came too late. The change stays.
                    change(close) { $0.wantsUndo = false; $0.undoUntil = $0.startedAt }
                } catch {
                    return
                }
            case (.sent, false), (.refused, _):
                return
            }
        }
    }

    /// Changes only this press. A newer press on the same row has its own id.
    private func change(_ close: WidgetInboxClose, _ edit: (inout WidgetInboxClose) -> Void) {
        var closes = files.closes(at: now())
        guard let index = closes.firstIndex(where: { $0.id == close.id }) else { return }
        edit(&closes[index])
        files.save(closes)
    }

    private func forget(_ close: WidgetInboxClose) {
        files.save(files.closes(at: now()).filter { $0.id != close.id })
    }
}

extension InboxWidgetSnapshot {
    /// The app archives before the server knows, so its newer list wins for some
    /// minutes. A message that came after it is a new reason to show the row.
    func hiddenRows(of page: WidgetInboxPage) -> Set<String> {
        guard let hidden, fetchedAt.addingTimeInterval(WidgetInboxClose.settleTime) > page.readAt else { return [] }
        let keys = Set(hidden)
        return Set(page.rows.filter { keys.contains($0.id) && $0.sentAt <= fetchedAt }.map(\.id))
    }

    /// The app's own unread rows as a page. An Area needs the server.
    func page(for scope: WidgetInboxScope) -> WidgetInboxPage? {
        var rows = rows
        switch scope {
        case .area: return nil
        case .account(let id): rows = rows.filter { $0.accountID == id }
        case .needsReply, .main: break
        }
        return WidgetInboxPage(
            version: WidgetInboxPage.version, scope: scope.key, available: true,
            generatedAt: fetchedAt.timeIntervalSince1970 * 1000,
            count: scope == .main ? rows.count : 0, more: false,
            rows: rows.map {
                WidgetInboxRow(
                    id: "\($0.accountID):\($0.threadID)", accountId: $0.accountID, threadId: $0.threadID,
                    group: .new, sender: $0.sender, title: $0.subject,
                    date: $0.date.timeIntervalSince1970 * 1000, unread: true
                )
            },
            accounts: [], areas: []
        )
    }
}
