import SwiftUI

// Ask on the Mac: one object that grows. The launcher in the corner of the
// window is the bird; a click grows it into a panel; the panel goes to the
// corner its header is dragged to, or out into its own window. The launcher
// keeps the true status while the panel is closed: the bird glides while a
// reply runs, and lands when it ends.
struct MacChatOverlay: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.openWindow) private var openWindow
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Binding var corner: MacChatCorner
    @State private var island = MacChatIsland()
    @State private var showsPastChats = false
    @State private var launcherHovered = false
    @GestureState(resetTransaction: Transaction(animation: .snappy(duration: 0.28)))
    private var dragTranslation: CGSize = .zero

    private var requests: MacRequests { MacRequests.shared }
    private var place: MacChatPlace { MacChatPlace.current(environment) }
    private var hasStarted: Bool { environment.assistantChat?.hasStarted == true }
    private var motion: Animation? { reduceMotion ? nil : .spring(duration: 0.34, bounce: 0.1) }

    var body: some View {
        GeometryReader { geometry in
            if place != .none {
                chatObject(in: geometry.size)
                    .frame(
                        maxWidth: .infinity,
                        maxHeight: .infinity,
                        alignment: place == .panel ? corner.alignment : .bottomTrailing
                    )
                    .padding(MacChatLayout.inset)
            }
        }
        .animation(motion, value: place)
        .animation(motion, value: hasStarted)
        .animation(motion, value: corner)
        .onChange(of: scenePhase, initial: true) { _, phase in island.scenePhase = phase }
        .onChange(of: environment.sessionStore.ownerID) { _, _ in island.clear() }
        .onChange(of: environment.navigation.chatPanelPresented) { _, _ in answerInWindow() }
        // New Chat while a thread is open: the panel is already "open" behind
        // the thread, so only the conversation changes.
        .onChange(of: environment.assistantChat?.sessionID) { _, _ in answerInWindow() }
        .onChange(of: requests.pastChatsToken) { _, _ in
            guard !requests.chatWindowOpen else {
                openWindow(id: MacChatWindowScene.identifier)
                return
            }
            environment.showAssistantChat()
            if !environment.navigation.showsWorkThread { showsPastChats = true }
        }
        .sheet(isPresented: $showsPastChats) {
            if let chat = environment.assistantChat {
                MacPastChatsSheet(model: chat) { showsPastChats = false }
            }
        }
    }

    // MARK: - One object

    /// The launcher and the panel share the surface. Only its size and its
    /// corners change, so the panel grows out of the launcher.
    private func chatObject(in container: CGSize) -> some View {
        let open = place == .panel
        let full = MacChatLayout.panelSize(in: container, hasStarted: hasStarted)
        let size = open ? full : CGSize(width: MacChatLayout.launcherSize, height: MacChatLayout.launcherSize)
        let shape = RoundedRectangle(
            cornerRadius: open ? MacCorner.panel : MacChatLayout.launcherSize / 2,
            style: .continuous
        )
        return ZStack(alignment: open ? corner.alignment : .bottomTrailing) {
            if open, let chat = environment.assistantChat {
                panel(chat, container: container)
                    .frame(width: full.width, height: full.height)
                    .transition(.opacity)
            } else {
                launcher
                    .transition(.opacity)
            }
        }
        .frame(width: size.width, height: size.height, alignment: open ? corner.alignment : .bottomTrailing)
        .clipShape(shape)
        // One opaque paper surface under everything. The shadow belongs to
        // the shape, not to the content.
        .background {
            shape
                .fill(environment.theme.paperColor)
                .shadow(color: .black.opacity(open ? 0.2 : 0.14), radius: open ? 24 : 10, y: open ? 10 : 4)
        }
        .overlay {
            shape
                .strokeBorder(Color.primary.opacity(launcherHovered && !open ? 0.22 : 0.12), lineWidth: 1)
                .allowsHitTesting(false)
        }
        .offset(open ? dragTranslation : .zero)
    }

    // MARK: - The launcher

    private var launcher: some View {
        let working = MacChatStatus.isWorking(environment.assistantChat)
        return Button {
            environment.showAssistantChat()
        } label: {
            ConversationCompanion(working: working, listening: launcherHovered, size: MacChatLayout.launcherBird)
                .frame(width: MacChatLayout.launcherSize, height: MacChatLayout.launcherSize)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { launcherHovered = $0 }
        .onDisappear { launcherHovered = false }
        // Command-K is on the menu item. A second binding here would
        // register the shortcut two times.
        .help(working ? MacChatCopy.working : MacChatCopy.askHelp)
        .accessibilityLabel(MacChatCopy.ask)
        .accessibilityValue(working ? MacChatCopy.working : "")
    }

    // MARK: - The panel

    private func panel(_ chat: AssistantChatModel, container: CGSize) -> some View {
        VStack(spacing: 0) {
            header(chat)
                .contentShape(.rect)
                .gesture(dragGesture(container: container))
            MacChatIslandView(island: island, model: chat, environment: environment)
        }
        .onExitCommand(perform: close)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(MacChatCopy.ask)
    }

    /// The title at the left, then New chat, own window, Close.
    private func header(_ chat: AssistantChatModel) -> some View {
        HStack(spacing: 4) {
            titleMenu(chat)
            Spacer(minLength: 8)
            MacChatHeaderButton(symbol: "square.and.pencil", label: MacChatCopy.newChat, help: MacChatCopy.newChatHelp) {
                environment.startAssistantChat()
            }
            // Before the first message this chat is already the new one.
            .disabled(!MacChatStatus.canStartNew(chat))
            MacChatHeaderButton(symbol: "arrow.up.right.square", label: MacChatCopy.ownWindow, help: MacChatCopy.ownWindowHelp, action: moveToWindow)
            MacChatHeaderButton(symbol: "xmark", label: MacChatCopy.close, help: MacChatCopy.closeHelp, action: close)
        }
        .padding(.leading, 20)
        .padding(.trailing, 14)
        .padding(.top, 14)
        .padding(.bottom, 6)
    }

    private func titleMenu(_ chat: AssistantChatModel) -> some View {
        Menu {
            Button(MacChatCopy.pastChats) { showsPastChats = true }
            Button(MacChatCopy.talk) { chat.presentsVoice = true }
                .disabled(MacChatStatus.isWorking(chat))
        } label: {
            HStack(spacing: 5) {
                Text(chat.conversationTitle)
                    .font(.headline)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Image(systemName: "chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: MacChatLayout.headerButton)
            .contentShape(.rect)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .help(MacChatCopy.titleHint)
        .accessibilityLabel(chat.conversationTitle)
        .accessibilityHint(MacChatCopy.titleHint)
    }

    // MARK: - Actions

    private func close() {
        environment.navigation.chatPanelPresented = false
    }

    private func moveToWindow() {
        MacChatWindowScene.open(environment, with: openWindow)
    }

    /// The corner cannot show the chat now (an open thread, or the chat has
    /// its own window): the window answers.
    private func answerInWindow() {
        guard MacChatPlace.opensWindow(
            presented: environment.navigation.chatPanelPresented,
            threadOpen: environment.navigation.showsWorkThread,
            windowOpen: requests.chatWindowOpen
        ) else { return }
        moveToWindow()
    }

    // The header carries the panel, and the panel goes to the nearest corner
    // on release. The global space is needed: the header moves with the
    // panel, so its own space would move under the pointer.
    private func dragGesture(container: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .global)
            .updating($dragTranslation) { value, state, _ in
                state = value.translation
            }
            .onEnded { value in
                let origin = corner.anchorPoint(in: container)
                corner = MacChatCorner.nearest(
                    to: CGPoint(
                        x: origin.x + value.predictedEndTranslation.width,
                        y: origin.y + value.predictedEndTranslation.height
                    ),
                    in: container
                )
            }
    }
}

/// The true state of the conversation, for the launcher, the header, and the
/// menu bar.
@MainActor
enum MacChatStatus {
    /// Albatross does something for this chat now.
    static func isWorking(_ chat: AssistantChatModel?) -> Bool {
        guard let chat else { return false }
        return chat.isStreaming || chat.isUploading || chat.isHolding
    }

    /// Before the first message, a chat about everything is the new chat.
    static func canStartNew(_ chat: AssistantChatModel?) -> Bool {
        guard let chat else { return true }
        return chat.hasStarted || !chat.receipts.isEmpty || chat.scope != .global
    }
}

/// One plain button of the panel header. The glyph gets stronger under the
/// pointer; no box appears.
struct MacChatHeaderButton: View {
    @Environment(\.isEnabled) private var isEnabled
    let symbol: String
    let label: String
    let help: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(hovering && isEnabled ? .primary : .secondary)
                .opacity(isEnabled ? 1 : 0.4)
                .frame(width: MacChatLayout.headerButton, height: MacChatLayout.headerButton)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(label)
    }
}

/// The shared list of past chats at a Mac sheet size.
struct MacPastChatsSheet: View {
    @Environment(AppEnvironment.self) private var environment
    let model: AssistantChatModel
    let onDone: () -> Void

    var body: some View {
        AssistantHistorySheet(model: model) { session in
            // The words in the bar stay with the conversation that they are for.
            environment.keepDraft()
            await model.restore(sessionID: session.id)
            environment.returnDraft(to: model)
            onDone()
        }
        .macSheet(.editor)
    }
}

// The chat in its own window: the same conversation model, so the panel and
// the window are two sizes of one exchange.
enum MacChatWindowScene {
    static let identifier = "albatross-chat"

    /// Opens the window on the current conversation, or brings it to the
    /// front. The corner panel gives way.
    @MainActor
    static func open(_ environment: AppEnvironment, with openWindow: OpenWindowAction) {
        if environment.assistantChat == nil { environment.showAssistantChat() }
        environment.navigation.chatPanelPresented = false
        openWindow(id: identifier)
    }
}

struct MacChatWindowRoot: View {
    @Environment(AppEnvironment.self) private var environment
    @State private var showsPastChats = false

    private var requests: MacRequests { MacRequests.shared }

    var body: some View {
        Group {
            if let chat = environment.assistantChat, environment.sessionStore.ownerID != nil {
                NavigationStack {
                    AssistantChatView(model: chat)
                }
                .sheet(isPresented: $showsPastChats) {
                    MacPastChatsSheet(model: chat) { showsPastChats = false }
                }
            } else {
                signedOut
            }
        }
        .frame(
            minWidth: MacChatLayout.windowMinimum.width,
            idealWidth: MacChatLayout.windowIdeal.width,
            maxWidth: .infinity,
            minHeight: MacChatLayout.windowMinimum.height,
            idealHeight: MacChatLayout.windowIdeal.height,
            maxHeight: .infinity
        )
        .background(environment.theme.paperColor)
        // The appearance choice in Settings applies to this window too.
        .preferredColorScheme(environment.theme.appearance.colorScheme)
        .background { MacWindowWatch(onChange: windowChanged) }
        // The system can restore this window at launch, before a chat exists.
        .task(id: environment.sessionStore.ownerID) { startIfNeeded() }
        .onChange(of: requests.pastChatsToken) { _, _ in
            if requests.chatWindowOpen { showsPastChats = true }
        }
    }

    /// A closed window gives the conversation back to the launcher. It does
    /// not open the panel.
    private func windowChanged(_ open: Bool) {
        requests.setChatWindowOpen(open)
        if !open { environment.navigation.chatPanelPresented = false }
    }

    private func startIfNeeded() {
        guard environment.sessionStore.ownerID != nil, environment.assistantChat == nil else { return }
        // This call also asks for the panel. The window shows the chat.
        environment.showAssistantChat()
        environment.navigation.chatPanelPresented = false
    }

    private var signedOut: some View {
        VStack(spacing: 8) {
            Text(MacChatCopy.signedOutTitle)
                .font(environment.theme.displayType.displayFont(size: 22))
            Text(MacChatCopy.signedOutDetail)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}
