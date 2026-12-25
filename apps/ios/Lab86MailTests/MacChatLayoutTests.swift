#if os(macOS)
import AppKit
import SwiftUI
import Testing
@testable import Lab86Mail

// Ask on the Mac: one conversation on screen at a time, a panel that fits its
// window, and the menu items that go with it.
@MainActor
struct MacChatLayoutTests {
    // MARK: - One place

    @Test
    func theConversationShowsInOnePlaceAtATime() {
        #expect(MacChatPlace.resolve(threadOpen: false, windowOpen: false, presented: false, hasChat: true) == .launcher)
        #expect(MacChatPlace.resolve(threadOpen: false, windowOpen: false, presented: true, hasChat: true) == .panel)
        // A request before the chat exists keeps the launcher.
        #expect(MacChatPlace.resolve(threadOpen: false, windowOpen: false, presented: true, hasChat: false) == .launcher)
        // The chat window or an open thread leaves the corner empty.
        #expect(MacChatPlace.resolve(threadOpen: false, windowOpen: true, presented: true, hasChat: true) == .none)
        #expect(MacChatPlace.resolve(threadOpen: true, windowOpen: false, presented: true, hasChat: true) == .none)
    }

    @Test
    func aRequestTheCornerCannotShowGoesToTheWindow() {
        #expect(MacChatPlace.opensWindow(presented: true, threadOpen: true, windowOpen: false))
        #expect(MacChatPlace.opensWindow(presented: true, threadOpen: false, windowOpen: true))
        #expect(!MacChatPlace.opensWindow(presented: true, threadOpen: false, windowOpen: false))
        #expect(!MacChatPlace.opensWindow(presented: false, threadOpen: true, windowOpen: true))
    }

    @Test
    func theAskRowSaysOpenForThePanelAndTheWindow() {
        #expect(MacSourceSelection.isAskOpen(place: .panel, windowOpen: false))
        #expect(MacSourceSelection.isAskOpen(place: .none, windowOpen: true))
        #expect(!MacSourceSelection.isAskOpen(place: .launcher, windowOpen: false))
        #expect(!MacSourceSelection.isAskOpen(place: .none, windowOpen: false))
    }

    // MARK: - The panel

    @Test
    func thePanelIsShorterBeforeTheFirstMessage() {
        let window = CGSize(width: 1_440, height: 900)
        let empty = MacChatLayout.panelSize(in: window, hasStarted: false)
        let started = MacChatLayout.panelSize(in: window, hasStarted: true)
        #expect(empty == CGSize(width: 392, height: 560))
        #expect(started == CGSize(width: 392, height: 700))
    }

    @Test
    func thePanelStaysInsideASmallWindow() {
        let small = CGSize(width: 300, height: 400)
        for hasStarted in [false, true] {
            let size = MacChatLayout.panelSize(in: small, hasStarted: hasStarted)
            #expect(size.width <= small.width - 2 * MacChatLayout.inset)
            #expect(size.height <= small.height - 2 * MacChatLayout.inset)
        }
        #expect(MacChatLayout.panelSize(in: .zero, hasStarted: true) == .zero)
    }

    @Test
    func thePanelFitsBesideTheUndoNoticeInTheSmallestWindow() {
        let insets = MacChatLayout.noticeInsets(place: .panel, corner: .bottomTrailing)
        #expect(insets.trailing == MacChatLayout.panelWidth + MacChatLayout.inset)
        #expect(MacWindowSize.mainMinimum.width - insets.trailing >= 320)
        #expect(MacChatLayout.noticeInsets(place: .panel, corner: .bottomLeading).leading == insets.trailing)
        // A panel at the top, and the launcher, take no space from it.
        #expect(MacChatLayout.noticeInsets(place: .panel, corner: .topTrailing) == EdgeInsets())
        #expect(MacChatLayout.noticeInsets(place: .launcher, corner: .bottomTrailing) == EdgeInsets())
    }

    @Test
    func theCornersAreConcentric() {
        #expect(MacCorner.panel == MacCorner.field + 8)
        #expect(MacCorner.field == MacCorner.control + 8)
    }

    @Test
    func theHeaderGoesToTheNearestCorner() {
        let window = CGSize(width: 1_000, height: 800)
        #expect(MacChatCorner.nearest(to: CGPoint(x: 100, y: 90), in: window) == .topLeading)
        #expect(MacChatCorner.nearest(to: CGPoint(x: 900, y: 90), in: window) == .topTrailing)
        #expect(MacChatCorner.nearest(to: CGPoint(x: 100, y: 700), in: window) == .bottomLeading)
        #expect(MacChatCorner.nearest(to: CGPoint(x: 1_200, y: 1_000), in: window) == .bottomTrailing)
        // The stored value stays readable.
        #expect(MacChatCorner(rawValue: "bottomTrailing") == .bottomTrailing)
    }

    // MARK: - The keyboard

    @Test
    func theComposerIsTheLowestEditableField() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 300, height: 400))
        let form = NSTextField(frame: NSRect(x: 10, y: 300, width: 200, height: 24))
        let label = NSTextField(labelWithString: "Not a field")
        label.frame = NSRect(x: 10, y: 4, width: 200, height: 20)
        let holder = NSView(frame: NSRect(x: 0, y: 20, width: 300, height: 60))
        let composer = NSTextField(frame: NSRect(x: 10, y: 10, width: 200, height: 24))
        holder.addSubview(composer)
        [form, label, holder].forEach(root.addSubview)
        #expect(MacChatIslandContainer.lowestField(in: root) === composer)
        composer.isEditable = false
        #expect(MacChatIslandContainer.lowestField(in: root) === form)
        #expect(MacChatIslandContainer.lowestField(in: NSView()) == nil)
    }

    @Test
    func anotherConversationGetsTheKeyboardToo() async throws {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 400),
            styleMask: [.titled],
            backing: .buffered,
            defer: true
        )
        window.isReleasedWhenClosed = false
        let container = MacChatIslandContainer(frame: NSRect(x: 0, y: 0, width: 300, height: 400))
        let content = NSView(frame: container.bounds)
        let composer = NSTextView(frame: NSRect(x: 10, y: 10, width: 200, height: 24))
        content.addSubview(composer)
        window.contentView?.addSubview(container)
        let first = NSObject()
        let second = NSObject()
        container.show(content, conversation: ObjectIdentifier(first))
        try await waitForFocus(on: composer, in: window)
        #expect(window.firstResponder === composer)

        window.makeFirstResponder(nil)
        container.show(content, conversation: ObjectIdentifier(first))
        try await Task.sleep(for: .milliseconds(160))
        #expect(window.firstResponder !== composer)

        container.show(content, conversation: ObjectIdentifier(second))
        try await waitForFocus(on: composer, in: window)
        #expect(window.firstResponder === composer)
    }

    private func waitForFocus(on view: NSView, in window: NSWindow) async throws {
        for _ in 0..<100 where window.firstResponder !== view {
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    // MARK: - The menus and the window

    @Test
    func voiceWaitsForTheChatToBeFree() {
        #expect(MacAskCommandState.talkEnabled(signedIn: true, working: false))
        #expect(!MacAskCommandState.talkEnabled(signedIn: true, working: true))
        #expect(!MacAskCommandState.talkEnabled(signedIn: false, working: false))
        #expect(!MacAskCommandState.windowEnabled(signedIn: false))
    }

    @Test
    func theChatRequestsCountAndTheWindowStateIsKept() throws {
        let suite = "MacChatLayoutTests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let requests = MacRequests(defaults: defaults)
        requests.requestPastChats()
        requests.requestPastChats()
        #expect(requests.pastChatsToken == 2)
        #expect(!requests.chatWindowOpen)
        requests.setChatWindowOpen(true)
        #expect(requests.chatWindowOpen)
        requests.setChatWindowOpen(false)
        #expect(!requests.chatWindowOpen)
    }

    @Test
    func theWindowWatchFollowsTheWindow() async throws {
        var reports: [Bool] = []
        let view = MacWindowWatchView()
        view.onChange = { reports.append($0) }
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 200, height: 200),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: true
        )
        window.isReleasedWhenClosed = false
        window.contentView?.addSubview(view)
        #expect(view.isOpen)
        window.close()
        #expect(!view.isOpen)
        NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
        #expect(view.isOpen)
        view.removeFromSuperview()
        #expect(!view.isOpen)
        // The reports come after the current pass.
        for _ in 0..<20 where reports.count < 4 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(reports == [true, false, true, false])
    }

    // MARK: - The source list

    @Test
    func createShowsOneTimeInTheWindow() {
        // Inbox has the same menu in the toolbar.
        #expect(!MacSourceSelection.showsCreate(.mail))
        for tab in PrimaryTab.allCases where tab != .mail {
            #expect(MacSourceSelection.showsCreate(tab))
        }
    }

    @Test
    func theThreePlacesComeFirstAndMoreHoldsTheRest() {
        #expect(PrimaryTab.sourceList == [.today, .mail, .chat])
        #expect(MacSourceSelection.moreRows(showsFiles: true, showsNeedsYou: true) == [.calendar, .files, .work, .needsYou, .agents])
        #expect(MacSourceSelection.moreRows(showsFiles: false, showsNeedsYou: false) == [.calendar, .work, .agents])
        let more = MacSourceSelection.moreRows(showsFiles: true, showsNeedsYou: true)
        #expect(Set(more).isDisjoint(with: PrimaryTab.sourceList))
    }
}
#endif
