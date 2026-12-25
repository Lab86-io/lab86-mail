import SwiftUI

// The chat in the File menu, and the two groups that the system fills with
// items this app cannot answer. The File menu offered "New Window" on
// Command-N, the key of New Message, and a second window showed the same
// page as the first. The Help menu offered a help book that does not exist.

/// The words of the chat menu items.
enum MacAskCommandState {
    static let newChat = "New Chat"
    static let pastChats = "Past Chats…"
    static let talk = "Talk to Albatross"
    static let ownWindow = "Open Chat in Its Own Window"

    /// Voice starts when nothing runs in the chat.
    static func talkEnabled(signedIn: Bool, working: Bool) -> Bool {
        signedIn && !working
    }

    /// The window command opens it, or brings it to the front.
    static func windowEnabled(signedIn: Bool) -> Bool { signedIn }
}

struct MacAskCommands: Commands {
    @Environment(\.openWindow) private var openWindow
    let environment: AppEnvironment

    private var requests: MacRequests { MacRequests.shared }
    private var signedIn: Bool { environment.sessionStore.ownerID != nil }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button(MacAskCommandState.newChat) {
                environment.startAssistantChat()
            }
            .keyboardShortcut("n", modifiers: [.shift, .command])
            .disabled(!signedIn)

            Button(MacAskCommandState.pastChats) {
                requests.requestPastChats()
            }
            .keyboardShortcut("y", modifiers: .command)
            .disabled(!signedIn)

            Button(MacAskCommandState.talk) {
                environment.showAssistantChat()
                environment.assistantChat?.presentsVoice = true
            }
            .keyboardShortcut("t", modifiers: [.control, .command])
            .disabled(!MacAskCommandState.talkEnabled(
                signedIn: signedIn,
                working: MacChatStatus.isWorking(environment.assistantChat)
            ))

            Divider()

            Button(MacAskCommandState.ownWindow) {
                MacChatWindowScene.open(environment, with: openWindow)
            }
            .keyboardShortcut("k", modifiers: [.option, .command])
            .disabled(!MacAskCommandState.windowEnabled(signedIn: signedIn))
        }

        // Show Sidebar, with its system shortcut, in the View menu.
        SidebarCommands()

        CommandGroup(replacing: .help) {}
    }
}
