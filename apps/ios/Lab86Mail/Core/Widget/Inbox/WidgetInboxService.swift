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
    private var inFlight: Set<String> = []

    init(
        files: WidgetInboxFiles = .shared,
        credentials: any WidgetCredentialStoring = WidgetKeychain(),
        appSnapshot: URL? = InboxWidgetSnapshot.containerURL(),
        client: @escaping @Sendable (WidgetCredential) -> WidgetInboxClient = { WidgetInboxClient(credential: $0) },
        now: @escaping @Sendable () -> Date = { .now },
        calendar: Calendar = .current
    ) {
        self.files = files
        self.credentials = credentials
        self.appSnapshot = appSnapshot
        self.client = client
        self.now = now
        self.calendar = calendar
    }

    // MARK: - Read

    func plan(for scope: WidgetInboxScope) async -> Plan {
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
            // Sign-out during the read wins: nothing goes back into the files.
            guard credentials.read()?.token == credential.token else { return withoutToken(scope, at: now()) }
            files.save(page, for: scope)
            return Plan(boards: boards(page, scope, at: now()), reloadAt: nextRead(after: now()))
        } catch .signIn {
            credentials.remove()
            files.removeMail()
            return withoutToken(scope, at: now())
        } catch {
            let at = now()
            let retry = at.addingTimeInterval(12 * 60)
            if let page = files.page(for: scope) { return Plan(boards: boards(page, scope, at: at), reloadAt: retry) }
            return Plan(boards: [.message(.unreachable, scope: scope, names: files.choices, palette: files.palette, date: at)], reloadAt: retry)
        }
    }

    /// The last rows, with no network. The gallery and the first draw use it.
    func snapshot(for scope: WidgetInboxScope) -> WidgetInboxBoard? {
        guard credentials.read() != nil, let page = files.page(for: scope) else { return nil }
        return boards(page, scope, at: now()).first
    }

    /// The rows come from the app when there is no token yet (an older server,
    /// or the first minutes after an update). They have no buttons.
    private func withoutToken(_ scope: WidgetInboxScope, at date: Date) -> Plan {
        let later = date.addingTimeInterval(60 * 60)
        if let snapshot = InboxWidgetSnapshot.read(from: appSnapshot, at: date), let page = snapshot.page(for: scope) {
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
    /// draw it before the server answers.
    func close(_ rowID: String, in scope: WidgetInboxScope, drawNow: @Sendable () -> Void = {}) async {
        guard let credential = credentials.read(),
              let row = files.page(for: scope)?.rows.first(where: { $0.id == rowID }), row.action != nil else { return }
        let start = now()
        files.save(files.closes(at: start).filter { $0.row.id != rowID } + [WidgetInboxClose(row: row, startedAt: start)])
        drawNow()
        await settle(rowID, with: credential)
    }

    func undo(_ rowID: String) async {
        guard change(rowID, { $0.wantsUndo = true }) != nil, let credential = credentials.read() else { return }
        await settle(rowID, with: credential)
    }

    /// Sends what is not sent yet for one row: the change, then its Undo.
    private func settle(_ rowID: String, with credential: WidgetCredential) async {
        guard inFlight.insert(rowID).inserted else { return }
        defer { inFlight.remove(rowID) }
        guard var close = files.closes(at: now()).first(where: { $0.row.id == rowID }) else { return }
        if close.state == .sending {
            // Undo before the first send: there is nothing to reverse.
            if close.wantsUndo { return forget(rowID) }
            do {
                let result = try await client(credential).close(close.row)
                change(rowID) { $0.state = .sent; $0.undoOperationID = result.operationID }
            } catch .unreachable {
                return
            } catch {
                change(rowID) { $0.state = .refused }
                return
            }
            guard let fresh = files.closes(at: now()).first(where: { $0.row.id == rowID }) else { return }
            close = fresh
        }
        guard close.wantsUndo, close.state == .sent else { return }
        do {
            try await client(credential).undo(close)
            forget(rowID)
        } catch .unreachable {
            return
        } catch {
            // The Undo came too late. The change stays.
            change(rowID) { $0.wantsUndo = false; $0.undoUntil = $0.startedAt }
        }
    }

    @discardableResult
    private func change(_ rowID: String, _ edit: (inout WidgetInboxClose) -> Void) -> WidgetInboxClose? {
        var closes = files.closes(at: now())
        guard let index = closes.firstIndex(where: { $0.row.id == rowID }) else { return nil }
        edit(&closes[index])
        files.save(closes)
        return closes[index]
    }

    private func forget(_ rowID: String) {
        files.save(files.closes(at: now()).filter { $0.row.id != rowID })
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
