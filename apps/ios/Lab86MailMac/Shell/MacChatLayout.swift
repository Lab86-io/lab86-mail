import SwiftUI

// The pure rules of Ask on the Mac: where the conversation shows, how large
// the corner panel is, and what gives way for it. The launcher, the panel,
// and the window are one object at three sizes, so exactly one of them is on
// screen at a time.

/// The corners of the Mac shell. They are concentric: an outer radius is the
/// inner radius plus the gap between the two.
enum MacCorner {
    /// Rows, controls, menus, and small insets.
    static let control: CGFloat = 12
    /// A field or a notice that holds controls.
    static let field: CGFloat = 20
    /// The floating chat panel: the field plus its 8 pt gap.
    static let panel: CGFloat = 28
}

/// Where the conversation shows now.
enum MacChatPlace: Equatable, Sendable {
    /// An open Albatross thread is the conversation, or the chat has its own
    /// window. The corner stays empty.
    case none
    case launcher
    case panel

    static func resolve(threadOpen: Bool, windowOpen: Bool, presented: Bool, hasChat: Bool) -> MacChatPlace {
        if threadOpen || windowOpen { return .none }
        return presented && hasChat ? .panel : .launcher
    }

    /// A request to show the chat when the corner cannot show it. The chat
    /// window answers it, so no click on Ask or New Chat is silent.
    static func opensWindow(presented: Bool, threadOpen: Bool, windowOpen: Bool) -> Bool {
        presented && (threadOpen || windowOpen)
    }
}

/// The corner that holds the panel. The raw value is stored.
enum MacChatCorner: String, CaseIterable, Sendable {
    case topLeading
    case topTrailing
    case bottomLeading
    case bottomTrailing

    static let storageKey = "macChatPanelCorner"

    var alignment: Alignment {
        switch self {
        case .topLeading: .topLeading
        case .topTrailing: .topTrailing
        case .bottomLeading: .bottomLeading
        case .bottomTrailing: .bottomTrailing
        }
    }

    func anchorPoint(in size: CGSize) -> CGPoint {
        CGPoint(
            x: self == .topTrailing || self == .bottomTrailing ? size.width : 0,
            y: self == .bottomLeading || self == .bottomTrailing ? size.height : 0
        )
    }

    static func nearest(to point: CGPoint, in size: CGSize) -> MacChatCorner {
        allCases.min { lhs, rhs in
            distanceSquared(lhs.anchorPoint(in: size), point) < distanceSquared(rhs.anchorPoint(in: size), point)
        } ?? .bottomTrailing
    }

    private static func distanceSquared(_ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = a.x - b.x
        let dy = a.y - b.y
        return dx * dx + dy * dy
    }
}

enum MacChatLayout {
    /// The space between the panel and the edge of the window.
    static let inset: CGFloat = 12
    static let launcherSize: CGFloat = 48
    static let launcherBird: CGFloat = 30
    static let panelWidth: CGFloat = 392
    /// The panel before the first message, and while a conversation runs.
    static let emptyHeight: CGFloat = 560
    static let conversationHeight: CGFloat = 700
    /// The one hit area of the header buttons.
    static let headerButton: CGFloat = 28
    /// The window of the chat.
    static let windowMinimum = CGSize(width: 380, height: 480)
    static let windowIdeal = CGSize(width: 480, height: 680)

    /// The panel in a window: shorter when the chat is empty, and never
    /// larger than the window less its inset on each side.
    static func panelSize(in container: CGSize, hasStarted: Bool) -> CGSize {
        let height = hasStarted ? conversationHeight : emptyHeight
        return CGSize(
            width: max(0, min(panelWidth, container.width - 2 * inset)),
            height: max(0, min(height, container.height - 2 * inset))
        )
    }

    /// The space that the Undo and send notices leave for the panel, so the
    /// panel never covers an Undo button.
    static func noticeInsets(place: MacChatPlace, corner: MacChatCorner) -> EdgeInsets {
        guard place == .panel else { return EdgeInsets() }
        let taken = panelWidth + inset
        switch corner {
        case .bottomTrailing: return EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: taken)
        case .bottomLeading: return EdgeInsets(top: 0, leading: taken, bottom: 0, trailing: 0)
        case .topLeading, .topTrailing: return EdgeInsets()
        }
    }
}

/// The main window at its smallest: the mail list beside the reading pane,
/// with the source list closed.
enum MacWindowSize {
    static let mainMinimum = CGSize(width: 760, height: 560)
}

/// The words of the chat chrome.
enum MacChatCopy {
    static let ask = "Ask Albatross"
    static let askHelp = "Ask Albatross (Command-K)"
    static let working = "Albatross works on your request"
    static let pastChats = "Past chats"
    static let talk = "Talk to Albatross"
    static let newChat = "New chat"
    static let ownWindow = "Open in its own window"
    static let close = "Close"
    static let newChatHelp = "New chat (Shift-Command-N)"
    static let ownWindowHelp = "Open in its own window (Option-Command-K)"
    static let closeHelp = "Close (Escape)"
    static let titleHint = "Shows past chats and voice"
    static let signedOutTitle = "Sign in to ask Albatross"
    static let signedOutDetail = "Open the main window and sign in."
}

extension MacChatPlace {
    /// Where the conversation shows now, from the live state of the app.
    @MainActor
    static func current(_ environment: AppEnvironment) -> MacChatPlace {
        resolve(
            threadOpen: environment.navigation.showsWorkThread,
            windowOpen: MacRequests.shared.chatWindowOpen,
            presented: environment.navigation.chatPanelPresented,
            hasChat: environment.assistantChat != nil
        )
    }
}
