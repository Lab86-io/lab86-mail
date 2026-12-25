import Foundation
import Observation

// Requests that cross from the menu bar or one surface into another surface
// on the Mac. A menu item runs before the surface that answers it is on
// screen, so the request is a value the surface reads when it appears, not
// a call the surface must be alive to receive.
//
// Tokens count up. A surface watches a token and acts on every change. A
// stale token is never acted on twice because the watcher only fires on a
// change.
@MainActor
@Observable
final class MacRequests {
    static let shared = MacRequests()

    static let threadFilterKey = "macSidebarThreadFilter"
    static let threadsExpandedKey = "macSidebarAlbatrossesExpanded"

    // ⌘R "Sync Calendar". The calendar surface runs a manual sync per change.
    private(set) var syncCalendarToken = 0

    // ⇧⌘H "Horizon…". The open Albatross shows its horizon control.
    private(set) var openHorizonToken = 0

    // ⌘K while an Albatross thread is on screen. The thread focuses its
    // composer instead of the corner chat.
    private(set) var focusComposerToken = 0

    // ⌘Y "Past Chats…" from the File menu. The corner panel or the chat
    // window answers.
    private(set) var pastChatsToken = 0

    // True while the chat has its own window. The launcher and the panel
    // leave the corner then: there is one conversation on screen.
    private(set) var chatWindowOpen = false

    // ⌃⌘P and ⌃⌘I from the View menu. The open thread shows or hides the
    // pane named by `threadPaneTarget`.
    private(set) var threadPaneToken = 0
    private(set) var threadPaneTarget: MacThreadPaneMode = .page

    // What the open thread's pane shows now, for the View menu titles. The
    // thread writes it and clears it when it leaves the screen.
    var threadPaneMode: MacThreadPaneMode = .none

    // "Close Document" from the View menu (docs/albatross-document-handoff.md,
    // D5). The open thread closes its document mode.
    private(set) var closeDocumentToken = 0

    // True while the open thread shows a document, for the View menu item.
    // The thread writes it and clears it when it leaves the screen.
    var threadDocumentOpen = false

    // "Next Item" and "Previous Item" in document mode with a package
    // (docs/albatross-goal-runs.md, G3). The open thread moves its selection.
    private(set) var itemMoveToken = 0
    private(set) var itemMoveStep = 1

    // True while the open thread shows more than one item, for the View menu.
    var threadItemsOpen = false

    // ⌥⌘↑, ⌥⌘↓, and ⌥⌘↩ from the Go menu (docs/albatross-threads.md, T3).
    // The shell opens the row named by `threadMoveTarget`.
    private(set) var threadMoveToken = 0
    private(set) var threadMoveTarget: MacThreadListLayout.Move = .next

    // ⇧⌘. "Stop and Redirect…". The open thread stops its run and arms the
    // composer (T8).
    private(set) var redirectToken = 0

    // ⇧⌘U "Mark as Unread" / "Mark as Read". The open thread flips its mark.
    private(set) var toggleUnreadToken = 0

    // The Needs You menu (docs/needs-you.md, phase 5). The page acts on the
    // row named by `needsYouSelectedID`, which the page writes while it is
    // on screen and clears when it leaves.
    private(set) var needsYouActionToken = 0
    private(set) var needsYouAction: MacNeedsYouAction = .done
    var needsYouSelectedID: String?

    // The Albatrosses section of the source list: its filter (T12) and its
    // disclosure, shared with the View menu and kept across launches.
    private(set) var threadFilter: WorkFilter
    private(set) var threadsExpanded: Bool

    // The source list. The thread collapses it when the pane needs the room
    // and restores it when the pane closes. The shell mirrors the live state
    // into `sidebarShown`.
    private(set) var sidebarToken = 0
    private(set) var sidebarVisible = true
    var sidebarShown = true

    // A day the Calendar tab must select when it appears. Week-ahead prose
    // sets it; the calendar surface clears it once applied.
    var calendarDay: Date?

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        threadFilter = defaults.string(forKey: Self.threadFilterKey).flatMap(WorkFilter.init(rawValue:)) ?? .all
        threadsExpanded = defaults.object(forKey: Self.threadsExpandedKey) as? Bool ?? true
    }

    func requestCalendarSync() {
        syncCalendarToken += 1
    }

    func requestHorizonPopover() {
        openHorizonToken += 1
    }

    func requestComposerFocus() {
        focusComposerToken += 1
    }

    func requestPastChats() {
        pastChatsToken += 1
    }

    func setChatWindowOpen(_ open: Bool) {
        guard chatWindowOpen != open else { return }
        chatWindowOpen = open
    }

    func requestThreadPane(_ target: MacThreadPaneMode) {
        threadPaneTarget = target
        threadPaneToken += 1
    }

    func requestCloseDocument() {
        closeDocumentToken += 1
    }

    /// +1 for the next item, -1 for the previous one.
    func requestItemMove(_ step: Int) {
        itemMoveStep = step
        itemMoveToken += 1
    }

    func requestThreadMove(_ move: MacThreadListLayout.Move) {
        threadMoveTarget = move
        threadMoveToken += 1
    }

    func requestRedirect() {
        redirectToken += 1
    }

    func requestToggleUnread() {
        toggleUnreadToken += 1
    }

    func requestNeedsYouAction(_ action: MacNeedsYouAction) {
        needsYouAction = action
        needsYouActionToken += 1
    }

    /// The header pull-down and the View menu write the same filter.
    func setThreadFilter(_ filter: WorkFilter) {
        guard threadFilter != filter else { return }
        threadFilter = filter
        defaults.set(filter.rawValue, forKey: Self.threadFilterKey)
    }

    /// The disclosure of the section, from its chevron or the View menu.
    func setThreadsExpanded(_ expanded: Bool) {
        guard threadsExpanded != expanded else { return }
        threadsExpanded = expanded
        defaults.set(expanded, forKey: Self.threadsExpandedKey)
    }

    func requestSidebar(visible: Bool) {
        sidebarVisible = visible
        sidebarToken += 1
    }

    // The calendar surface calls this once. A second appearance of the
    // surface must not re-select an old day.
    func takeCalendarDay() -> Date? {
        defer { calendarDay = nil }
        return calendarDay
    }
}
