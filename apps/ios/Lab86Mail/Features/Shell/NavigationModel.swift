import Foundation
import Observation

enum PrimaryTab: String, Hashable, CaseIterable, Identifiable, Sendable {
    case today
    case agents
    // What needs the user (docs/needs-you.md, phase 5). In the sidebar only
    // while the snapshot says the feature is on for this user.
    case needsYou
    case tasks
    case calendar
    case work
    case files
    case mail
    case chat

    var id: Self { self }

    var title: String {
        switch self {
        case .today: "Home"
        case .agents: "Agents"
        case .needsYou: "Needs you"
        case .mail: "Inbox"
        case .calendar: "Calendar"
        case .tasks: "Tasks"
        case .work: "Work"
        case .files: "Files"
        case .chat: "Ask"
        }
    }

    var symbol: String {
        switch self {
        case .today: "sun.horizon"
        case .agents: "gauge.with.dots.needle.50percent"
        case .needsYou: "bell"
        case .mail: "envelope"
        case .calendar: "calendar"
        case .tasks: "checklist"
        case .work: "checkmark.circle"
        case .files: "folder"
        case .chat: "bubble"
        }
    }

    static let sourceList: [PrimaryTab] = [.today, .mail, .chat]

    static func shortcuts(showsFiles: Bool) -> [PrimaryTab] {
        showsFiles ? [.calendar, .files] : [.calendar]
    }

    static func tools(showsNeedsYou: Bool) -> [PrimaryTab] {
        showsNeedsYou ? [.work, .needsYou, .agents] : [.work, .agents]
    }

    // Keep existing keyboard habits. Ask already has Command-K.
    static func commandShortcuts(showsFiles: Bool, showsNeedsYou: Bool = false) -> [(tab: PrimaryTab, key: Character)] {
        var tabs: [PrimaryTab] = [.today, .mail, .work] + shortcuts(showsFiles: showsFiles)
        if showsNeedsYou { tabs.insert(.needsYou, at: 1) }
        return tabs.prefix(9)
            .enumerated()
            .map { index, tab in (tab: tab, key: Character(String(index + 1))) }
    }
}

struct ThreadRoute: Identifiable, Hashable, Sendable {
    // Whether a list row is the thread this route opens; the Mac's reading
    // pane highlights it and the phone's list has no reason to.
    func matches(_ thread: MailThreadSummary) -> Bool {
        thread.accountID == accountID && thread.id == threadID
    }

    let accountID: String
    let threadID: String
    var messageID: String?
    var id: String { "\(accountID):\(threadID)" }

    func matchedMessage(in detail: MailThreadDetail) -> String? {
        guard let messageID, detail.messages.contains(where: { $0.id == messageID }) else { return nil }
        return messageID
    }
}

struct EventRoute: Identifiable, Hashable, Sendable {
    let accountID: String
    let eventID: String
    let calendarID: String?
    // Optional preloaded summary so detail opened from an Area event (which is
    // not in the Calendar window) still renders its header immediately. Excluded
    // from identity so it never churns the navigation destination.
    let preview: CalendarEventSummary?

    var id: String { "\(accountID):\(eventID)" }

    static func == (lhs: EventRoute, rhs: EventRoute) -> Bool {
        lhs.accountID == rhs.accountID && lhs.eventID == rhs.eventID && lhs.calendarID == rhs.calendarID
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(accountID)
        hasher.combine(eventID)
        hasher.combine(calendarID)
    }
}

struct AreaRoute: Identifiable, Hashable, Sendable {
    let areaID: String
    let name: String?

    var id: String { areaID }

    static func == (lhs: AreaRoute, rhs: AreaRoute) -> Bool { lhs.areaID == rhs.areaID }

    func hash(into hasher: inout Hasher) { hasher.combine(areaID) }
}

struct WorkRoute: Identifiable, Hashable, Sendable {
    /// What the thread does as soon as it opens. A "Ready for you" row with a
    /// page handoff opens the page; a notification reply focuses the composer.
    enum Intent: Hashable, Sendable {
        case openPage
        case focusComposer
    }

    let workID: String
    let title: String?
    var intent: Intent?

    init(workID: String, title: String?, intent: Intent? = nil) {
        self.workID = workID
        self.title = title
        self.intent = intent
    }

    var id: String { workID }

    // The intent and the title are not identity: a second open of the same
    // Work with an intent updates the mounted thread instead of a new push.
    static func == (lhs: WorkRoute, rhs: WorkRoute) -> Bool { lhs.workID == rhs.workID }

    func hash(into hasher: inout Hasher) { hasher.combine(workID) }
}

struct ProjectRoute: Identifiable, Hashable, Sendable {
    let project: ProjectSummary
    var id: String { project.id }
}

struct GoogleDocumentRoute: Hashable, Sendable {
    let connectionID: String
    let fileID: String
    let mimeType: String
    let webURL: URL?
}

enum DocumentRouteSource: Hashable, Sendable {
    case albatross(documentID: String)
    case google(GoogleDocumentRoute)
}

struct DocumentRoute: Identifiable, Hashable, Sendable {
    let source: DocumentRouteSource

    var documentID: String {
        switch source {
        case .albatross(let documentID):
            return documentID
        case .google(let google):
            return google.fileID
        }
    }

    var id: String {
        switch source {
        case .albatross(let documentID):
            return "albatross:\(documentID)"
        case .google(let google):
            return "google:\(google.connectionID):\(google.fileID)"
        }
    }
}

struct ComposePrefill: Hashable, Sendable {
    let recipient: String
    let cc: String
    let bcc: String
    let subject: String
    let body: String
    let mode: String
    let accountID: String?
    let threadID: String?
    let messageID: String?
    let replyAll: Bool
    let attachmentsKey: String?
    let draftID: String?
    // The send-as address of a restored draft. Nil uses the mailbox default.
    var fromAddress: String? = nil
    // The saved files that go with the draft, as removable rows
    // (docs/albatross-goal-runs.md, G3). The server reads the bytes at send time.
    var fileAttachments: [DraftAttachment] = []
}

/// A saved file opened outside the thread (a chat tool card): the native
/// viewer in a sheet (docs/albatross-goal-runs.md, G5).
struct SavedFileSheetTarget: Hashable, Sendable {
    let fileID: String
    let title: String
}

/// The item Needs you opens first: by id from a link, or by its mail thread
/// from a push (a phase 1 push names the thread, not the obligation).
enum ObligationTarget: Hashable, Sendable {
    case id(String)
    case thread(accountID: String, threadID: String)
}

enum SheetDestination: Identifiable, Sendable {
    case assistant
    case activity
    case compose
    case settings
    case workspace(NativeWorkspaceDestination)
    case savedFile(SavedFileSheetTarget)

    var id: String {
        switch self {
        case .assistant: "assistant"
        case .activity: "activity"
        case .compose: "compose"
        case .settings: "settings"
        case .workspace(let destination): "workspace:\(destination.id)"
        case .savedFile(let target): "savedFile:\(target.fileID)"
        }
    }
}

@MainActor
@Observable
final class NavigationModel {
    var selectedTab: PrimaryTab = .today
    var threadRoute: ThreadRoute?
    var eventRoute: EventRoute?
    var areaRoute: AreaRoute?
    var workRoute: WorkRoute?
    var projectRoute: ProjectRoute?
    var documentRoute: DocumentRoute?
    var sheet: SheetDestination?
    var pendingCapture: String?
    var pendingMailSearch: String?
    // A `brief_ready` notification names its edition (`/brief?id=`). Today
    // consumes this and selects that edition, not the latest one.
    var pendingBriefEditionID: String?
    var pendingCalendarDay: Date?
    // Chrome-free surfaces (the area brief hides its navigation bar) raise
    // this to ask the compact shell to reveal the source list; the shell
    // consumes and resets it.
    var requestsSourceList = false
    // Raw MailCategoryScope value chosen from the sidebar's smart filters.
    var pendingMailCategory: String?
    // The custom label the mail list shows, or nil for a built-in scope. The
    // Mac source list highlights that label's row.
    var mailLabelID: String?
    // A mailbox a source-list row asks the mail list to show (Snoozed).
    var pendingMailbox: MailboxScope?
    // The mailbox the mail list shows. The Mac source list highlights the
    // Snoozed row while it is up.
    var mailbox: MailboxScope = .inbox
    var pendingCompose: ComposePrefill?
    // The Inbox widget asked to answer this conversation (WidgetReplyLink.swift).
    var widgetReply: WidgetReplyRequest?
    // macOS presents Albatross chat as a floating corner panel (with a
    // tear-out window), never as a tab. Unused on iOS.
    var chatPanelPresented = false
    // A push for the open Albatross bumps this; the thread re-reads its runs.
    private(set) var workRefreshToken = 0
    // The banner's "Show" asks the Albatrosses list for one filter ("Needs
    // you"). The list reads and clears it.
    var pendingWorkFilter: WorkFilter?
    // Needs you (phase 5). The shell sets `needsYouEnabled` from the store
    // before it reads a pending link, so a push tap on a cold start goes to
    // the right page. The page reads and clears `pendingObligation`.
    var needsYouEnabled = false
    var pendingObligation: ObligationTarget?

    // The Ask bar of Home opens Ask with the keyboard up. A visit through the
    // place switch or the sidebar leaves the offers in view.
    private(set) var wantsComposerFocus = false
    /// Words that wait for the Ask composer. The person reads and changes
    /// them there. Nothing starts until Send.
    private(set) var composerWords: String?
    /// The thread whose reader opens its reply as soon as the mail is there.
    var pendingReply: ThreadRoute?

    func requestComposerFocus(words: String? = nil) {
        wantsComposerFocus = true
        composerWords = words
    }

    func consumeComposerFocus() -> Bool {
        defer { wantsComposerFocus = false }
        return wantsComposerFocus
    }

    func consumeComposerWords() -> String? {
        defer { composerWords = nil }
        return composerWords
    }

    func consumeReply(for route: ThreadRoute) -> Bool {
        guard let pendingReply, pendingReply.id == route.id else { return false }
        self.pendingReply = nil
        return true
    }

    func openNeedsYou(_ target: ObligationTarget? = nil) {
        selectPrimary(.needsYou)
        if let target { pendingObligation = target }
    }

    func consumeObligation() -> ObligationTarget? {
        defer { pendingObligation = nil }
        return pendingObligation
    }

    /// Where a notification tap goes. A push that names an obligation always
    /// opens Needs you. A mail-thread push opens Needs you only while the
    /// feature is on; the page falls back to the thread when no item matches.
    static func opensNeedsYou(_ tap: ObligationNotificationTap, enabled: Bool) -> Bool {
        if tap.isObligation { return true }
        return enabled && tap.target != nil
    }

    func refreshOpenWork() {
        workRefreshToken += 1
    }

    var hasNestedDestination: Bool {
        threadRoute != nil || eventRoute != nil || workRoute != nil
            || projectRoute != nil || documentRoute != nil
    }

    // The compact shell's leading-edge reveal must never compete with the
    // system interactive-pop gesture. Once the pushed destination closes, the
    // same edge is available again to reveal the source list.
    var canRevealSourceList: Bool { !hasNestedDestination }

    func selectPrimary(_ destination: PrimaryTab) {
        selectedTab = destination
        areaRoute = nil
        threadRoute = nil
        eventRoute = nil
        workRoute = nil
        projectRoute = nil
        documentRoute = nil
    }

    /// A page from the sidebar or the place switch. Inbox from a label goes
    /// back to Main.
    func openPlace(_ place: PrimaryTab) {
        let leavesLabel = place == .mail && mailLabelID != nil
        selectPrimary(place)
        if leavesLabel { pendingMailCategory = MailCategoryScope.main.rawValue }
    }

    // Search is a destination-level request, not only a transient toolbar
    // event. Keeping the request on navigation means Command-F can move from
    // any Mac surface to Mail and the newly-mounted MailView still knows to
    // reveal and focus its native search field.
    func requestMailSearch(query: String = "") {
        selectPrimary(.mail)
        pendingMailSearch = query
    }

    /// Both mounted and newly presented Mail views consume the same request.
    /// An empty request focuses search without erasing the user's current query.
    func consumeMailSearch(currentQuery: String) -> String? {
        guard let pendingMailSearch else { return nil }
        self.pendingMailSearch = nil
        return pendingMailSearch.isEmpty ? currentQuery : pendingMailSearch
    }

    // When opened from an Area, mail remains inside that Area's back stack.
    // Global notification/search routes use Mail as a hidden routable root.
    func openThread(accountID: String, threadID: String, messageID: String? = nil, preservingCurrentRoot: Bool = false) {
        guard !accountID.isEmpty, !threadID.isEmpty else { return }
        if !preservingCurrentRoot {
            selectedTab = .mail
            areaRoute = nil
            eventRoute = nil
            workRoute = nil
            projectRoute = nil
            documentRoute = nil
        }
        threadRoute = ThreadRoute(accountID: accountID, threadID: threadID, messageID: messageID?.nilIfBlank)
    }

    func openEvent(_ summary: CalendarEventSummary, preservingCurrentRoot: Bool = false) {
        openEvent(
            accountID: summary.accountID,
            eventID: summary.id,
            calendarID: summary.calendarID,
            preview: summary,
            preservingCurrentRoot: preservingCurrentRoot
        )
    }

    func openEvent(
        accountID: String,
        eventID: String,
        calendarID: String?,
        preview: CalendarEventSummary?,
        preservingCurrentRoot: Bool = false
    ) {
        guard !accountID.isEmpty, !eventID.isEmpty else { return }
        if !preservingCurrentRoot {
            selectedTab = .calendar
            areaRoute = nil
            threadRoute = nil
            workRoute = nil
            projectRoute = nil
            documentRoute = nil
        }
        eventRoute = EventRoute(
            accountID: accountID,
            eventID: eventID,
            calendarID: calendarID,
            preview: preview
        )
    }

    func openArea(id: String, name: String?) {
        guard !id.isEmpty else { return }
        selectedTab = .work
        threadRoute = nil
        eventRoute = nil
        workRoute = nil
        projectRoute = nil
        documentRoute = nil
        areaRoute = AreaRoute(areaID: id, name: name)
    }

    func openWork(id: String, title: String?, intent: WorkRoute.Intent? = nil) {
        guard !id.isEmpty else { return }
        selectedTab = .work
        threadRoute = nil
        eventRoute = nil
        projectRoute = nil
        documentRoute = nil
        // The same Albatross again (a push while it is open): the thread
        // stays mounted, re-reads, and applies the intent.
        if workRoute?.workID == id {
            workRoute = WorkRoute(workID: id, title: title ?? workRoute?.title, intent: intent)
            refreshOpenWork()
            return
        }
        workRoute = WorkRoute(workID: id, title: title, intent: intent)
    }

    func openProject(_ project: ProjectSummary) {
        selectedTab = .tasks
        threadRoute = nil
        eventRoute = nil
        workRoute = nil
        areaRoute = nil
        documentRoute = nil
        projectRoute = ProjectRoute(project: project)
    }

    /// A saved file from a chat tool card (`open_document` with a
    /// `?view=files&file=` path): the native viewer in a sheet.
    func openSavedFile(id: String, title: String?) {
        guard !id.isEmpty else { return }
        sheet = .savedFile(SavedFileSheetTarget(fileID: id, title: title?.nilIfBlank ?? HandoffItem.Kind.file.word))
    }

    func openDocument(id: String) {
        guard !id.isEmpty else { return }
        selectedTab = .files
        threadRoute = nil
        eventRoute = nil
        workRoute = nil
        areaRoute = nil
        projectRoute = nil
        documentRoute = DocumentRoute(source: .albatross(documentID: id))
    }

    func openGoogleDocument(_ item: CloudFileItem) {
        guard let connectionID = item.connectionID,
              let mimeType = item.mimeType else { return }
        selectedTab = .files
        threadRoute = nil
        eventRoute = nil
        workRoute = nil
        areaRoute = nil
        projectRoute = nil
        documentRoute = DocumentRoute(
            source: .google(
                GoogleDocumentRoute(
                    connectionID: connectionID,
                    fileID: item.id,
                    mimeType: mimeType,
                    webURL: item.webURL
                )
            )
        )
    }

    func openPrimaryView(_ raw: String) {
        let normalized = raw.lowercased()
        if Self.isFilesRoute(normalized) {
            selectPrimary(.files)
            return
        }
        switch normalized {
        case "agents": selectPrimary(.agents)
        case "mail", "inbox": selectPrimary(.mail)
        case "calendar", "events": selectPrimary(.calendar)
        case "tasks", "board": selectPrimary(.tasks)
        case "work", "area", "areas": selectPrimary(.work)
        case "needs-you", "needs_you", "needsyou", "obligations": selectPrimary(.needsYou)
        case "notifications", "activity": sheet = .activity
        default: selectPrimary(.today)
        }
    }

    /// True for a link a chat reply can hand to `open(appPath:)`: an app
    /// path (`/?view=files&file=<id>`), a `lab86://` or `mailto:` link, or a
    /// link into the app's own site.
    nonisolated static func isAppLink(_ href: String) -> Bool {
        let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if trimmed.hasPrefix("/") || trimmed.hasPrefix("?") { return true }
        guard let url = URL(string: trimmed) else { return false }
        return url.scheme == "lab86" || url.scheme == "mailto" || isAppHost(url.host)
    }

    /// The app's own site: `lab86.io` or one of its subdomains. A host that
    /// only contains the text (`lab86.io.example.com`) is not.
    nonisolated static func isAppHost(_ host: String?) -> Bool {
        guard let host = host?.lowercased(), !host.isEmpty else { return false }
        return host == "lab86.io" || host.hasSuffix(".lab86.io")
    }

    /// An app path from a chat reply (`/?view=files&file=<id>`) goes through
    /// the same router as a `lab86://` link.
    func open(appPath: String) {
        open(route: appPath)
    }

    // A notification tap and a Siri deep link both write the route down before
    // announcing it, because the tap that launches the app has nobody to
    // announce to. Reading it here, once, is what makes either arrival open the
    // destination exactly one time.
    func consumePendingDeepLink(defaults: UserDefaults = .standard) {
        let tap = ObligationNotificationTap.consume(from: defaults)
        guard let route = defaults.string(forKey: "pendingAlbatrossDeepLink") else { return }
        defaults.removeObject(forKey: "pendingAlbatrossDeepLink")
        if let tap, Self.opensNeedsYou(tap, enabled: needsYouEnabled) {
            openNeedsYou(tap.target)
            return
        }
        open(route: route)
    }

    func consumeAppIntentRequests(defaults: UserDefaults = .standard) {
        if defaults.string(forKey: "pendingAlbatrossRoute") == "today" {
            defaults.removeObject(forKey: "pendingAlbatrossRoute")
            selectPrimary(.today)
        }
        consumePendingDeepLink(defaults: defaults)
        if let query = defaults.string(forKey: "pendingAlbatrossMailSearch") {
            defaults.removeObject(forKey: "pendingAlbatrossMailSearch")
            selectPrimary(.mail)
            pendingMailSearch = query
        }
        if let recipient = defaults.string(forKey: "pendingAlbatrossComposeRecipient") {
            pendingCompose = ComposePrefill(
                recipient: recipient,
                cc: defaults.string(forKey: "pendingAlbatrossComposeCC") ?? "",
                bcc: defaults.string(forKey: "pendingAlbatrossComposeBCC") ?? "",
                subject: defaults.string(forKey: "pendingAlbatrossComposeSubject") ?? "",
                body: defaults.string(forKey: "pendingAlbatrossComposeBody") ?? "",
                mode: defaults.string(forKey: "pendingAlbatrossComposeMode") ?? "new",
                accountID: defaults.string(forKey: "pendingAlbatrossComposeAccount"),
                threadID: defaults.string(forKey: "pendingAlbatrossComposeThread"),
                messageID: defaults.string(forKey: "pendingAlbatrossComposeMessage"),
                replyAll: defaults.bool(forKey: "pendingAlbatrossComposeReplyAll"),
                attachmentsKey: defaults.string(forKey: "pendingAlbatrossComposeAttachmentsKey"),
                draftID: defaults.string(forKey: "pendingAlbatrossComposeDraftID")
            )
            for key in [
                "pendingAlbatrossComposeRecipient",
                "pendingAlbatrossComposeCC",
                "pendingAlbatrossComposeBCC",
                "pendingAlbatrossComposeSubject",
                "pendingAlbatrossComposeBody",
                "pendingAlbatrossComposeMode",
                "pendingAlbatrossComposeAccount",
                "pendingAlbatrossComposeThread",
                "pendingAlbatrossComposeMessage",
                "pendingAlbatrossComposeReplyAll",
                "pendingAlbatrossComposeAttachmentsKey",
                "pendingAlbatrossComposeDraftID",
            ] { defaults.removeObject(forKey: key) }
            sheet = .compose
        }
        if let capture = defaults.string(forKey: "pendingAlbatrossCapture") {
            defaults.removeObject(forKey: "pendingAlbatrossCapture")
            pendingCapture = capture
            sheet = .assistant
        }
    }

    func open(_ url: URL) {
        if url.scheme == "mailto" {
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let query = Dictionary(
                (components?.queryItems ?? []).compactMap { item in item.value.map { (item.name.lowercased(), $0) } },
                uniquingKeysWith: { _, latest in latest }
            )
            pendingCompose = ComposePrefill(
                recipient: components?.path.removingPercentEncoding ?? components?.path ?? "",
                cc: query["cc"] ?? "",
                bcc: query["bcc"] ?? "",
                subject: query["subject"] ?? "",
                body: query["body"] ?? "",
                mode: "new",
                accountID: nil,
                threadID: nil,
                messageID: nil,
                replyAll: false,
                attachmentsKey: nil,
                draftID: nil
            )
            sheet = .compose
            return
        }
        guard url.scheme == "lab86" || Self.isAppHost(url.host) else { return }
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        // The server builds mail routes with URLSearchParams. "+" represents a space, "%2B" a literal plus.
        if url.path == "/mail/thread", let encoded = components?.percentEncodedQuery {
            components?.percentEncodedQuery = encoded.replacingOccurrences(of: "+", with: "%20")
        }
        var query: [String: String] = [:]
        for item in components?.queryItems ?? [] {
            if let value = item.value { query[item.name] = value }
        }
        let route = [url.host, url.path].compactMap { $0 }.joined(separator: "/").lowercased()
        // A web app path (`/?view=files&file=<id>`) names its target in the
        // query, not the path. The named ids win; `id` alone needs the path.
        let routedID: (String) -> String? = { word in route.contains(word) ? query["id"] : nil }
        if let obligation = query["obligation"] ?? query["obligationId"], !obligation.isEmpty {
            // `/?view=needs-you&obligation=<id>`: one item on the page.
            openNeedsYou(.id(obligation))
        } else if Self.isNeedsYouView(query["view"]),
                  let account = query["account"] ?? query["accountId"],
                  let thread = query["thread"] ?? query["threadId"] {
            openNeedsYou(.thread(accountID: account, threadID: thread))
        } else if let editionID = Self.briefEditionID(route: route, query: query) {
            openBriefEdition(id: editionID)
        } else if let account = query["account"] ?? query["accountId"],
                  let thread = query["thread"] ?? query["threadId"] ?? routedID("thread") {
            openThread(accountID: account, threadID: thread, messageID: query["message"] ?? query["messageId"])
            // "Reply" on the Inbox widget opens the reply over its conversation.
            if query["reply"] == "1" { openReply(accountID: account, threadID: thread) }
        } else if let account = query["account"] ?? query["accountId"],
                  let event = query["event"] ?? query["eventId"] ?? routedID("event") {
            openEvent(
                accountID: account,
                eventID: event,
                calendarID: query["calendar"] ?? query["calendarId"],
                preview: nil
            )
        } else if let work = query["work"] ?? query["workId"] ?? routedID("work") {
            if let area = query["area"] ?? query["areaId"] {
                openArea(id: area, name: nil)
            }
            openWork(id: work, title: nil)
        } else if let area = query["area"] ?? query["areaId"] ?? routedID("area") {
            openArea(id: area, name: nil)
        } else if let document = query["document"] ?? query["documentId"] ?? query["office"] ?? routedID("document") {
            // `office=` is a Word file in the document editor.
            openDocument(id: document)
        } else if let file = query["file"], !file.isEmpty {
            // `?view=files&file=<id>`: the saved file viewer.
            openSavedFile(id: file, title: query["title"])
        } else if let view = query["view"], !view.isEmpty {
            openPrimaryView(view)
        } else if url.scheme == "lab86", url.host == "ask" {
            selectPrimary(.chat)
        } else if Self.isFilesRoute(route) {
            selectPrimary(.files)
        } else if route.contains("needs-you") || route.contains("obligation") {
            selectPrimary(.needsYou)
        } else if route.contains("calendar") {
            selectPrimary(.calendar)
        } else if route.contains("task") {
            selectPrimary(.tasks)
        } else if route.contains("work") || route.contains("area") {
            selectPrimary(.work)
        } else if route.contains("activity") || route.contains("approval") || route.contains("checkin") {
            sheet = .activity
        } else {
            selectPrimary(.today)
        }
    }

    // Opens Today on one daily edition. Today reads and clears the request.
    func openBriefEdition(id: String) {
        selectPrimary(.today)
        pendingBriefEditionID = id
    }

    func consumeBriefEdition() -> String? {
        defer { pendingBriefEditionID = nil }
        return pendingBriefEditionID
    }

    // `/brief?id=<reportId>` names an edition. `/brief` alone opens Today.
    static func briefEditionID(route: String, query: [String: String]) -> String? {
        guard route.split(separator: "/").contains("brief") else { return nil }
        guard let id = query["id"] ?? query["reportId"], !id.isEmpty else { return nil }
        return id
    }

    func open(route: String) {
        if let url = URL(string: route), url.scheme != nil {
            open(url)
        } else if let url = URL(string: "lab86://open\(route.hasPrefix("/") ? route : "/\(route)")") {
            open(url)
        }
    }

    private static let filesRouteAliases: Set<Substring> = ["files", "drive", "documents"]
    private static let needsYouViews: Set<String> = ["needs-you", "needs_you", "needsyou", "obligations"]

    private static func isNeedsYouView(_ view: String?) -> Bool {
        guard let view else { return false }
        return needsYouViews.contains(view.lowercased())
    }

    private static func isFilesRoute(_ raw: String) -> Bool {
        raw.lowercased()
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .contains(where: filesRouteAliases.contains)
    }
}
