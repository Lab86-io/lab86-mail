import ClerkConvex
import ClerkKit
import ConvexMobile
import Foundation
import MobileAPI
import Observation
import SwiftData

@MainActor
@Observable
final class AppEnvironment {
    let configuration: AppConfiguration
    let backend: BackendClient
    let tools: ToolClient
    let store: ProductStore
    let documents: DocumentStore
    let mailIdentity: MailIdentityStore
    let sessionStore: SessionStore
    let navigation = NavigationModel()
    #if os(iOS)
    let homeDecisions = MailAgentModel(attentionOnly: true)
    #endif
    let theme = ThemeStore()
    let notifications: NotificationCoordinator
    let oneTimeCodes: OneTimeCodeCoordinator
    let modelRouter: ModelRouter
    let webAuthentication: WebAuthenticationCoordinator
    let convex: ConvexClientWithAuth<String>?
    let mobileContainer: ModelContainer
    let commandOutbox: CommandOutbox
    let notificationResponseOutbox: NotificationResponseOutbox
    let syncCoordinator: SyncCoordinator
    // The mail list actions go through the command outbox (NAT-10).
    let mailCommands: OutboxMailCommandQueue
    private let drainCommandOutbox: @MainActor (String) async -> Bool
    let pendingSends: PendingSendCoordinator
    // Editable email drafts the agent produced inside conversations. Owned
    // here, not by a conversation, so they survive new chats and relaunch.
    let assistantDrafts: AssistantDraftStore
    let mobileClient: MobileV1Client?
    let briefHydration: BriefHydrationClient?
    // "Prepared for you" under the Brief: GET/POST /api/content?view=brief.
    let preparedWork: PreparedWorkClient?
    let accountStore: AccountStore
    // Recipient search for To, Cc, and Bcc, and each mailbox's contact status
    // (mobile v1 contacts endpoints).
    let recipientSearch: (any RecipientSearching)?
    let contactStatus: (any ContactStatusServing)?
    // The addresses each mailbox can send from (Gmail "Send mail as"), kept
    // for a short time for the composer's From control.
    let sendAs: SendAsDirectory
    // The plan, the trial note, and the optional Files surface (round 2).
    let trust: AccountTrustStore
    // The user's personal details: the form cards prefill from them, and
    // Settings edits them. Read-through, never written to disk.
    let personalDetails = PersonalDetailsStore()
    // Passwords and IDs: the items without their values. Settings lists them,
    // the sheets add and replace, the allow card and the ask card read them.
    let secureDetails = SecureDetailsStore()
    // The live thread list (docs/albatross-threads.md): the rows behind Back,
    // the poll, the seen mark, and the verbs a row offers in place.
    let threads = ThreadsStore()
    // Needs you (docs/needs-you.md, phase 5): the open obligations, the
    // actions on them, and the flag that shows the sidebar row.
    let needsYou: NeedsYouStore
    // The composer draft of each Albatross thread, kept across Back.
    let composerDrafts: ComposerDraftStore
    // The three newest thread models stay warm, so a return is instant and a
    // reply that streams here keeps its task.
    let threadModels = WorkThreadModelCache()
    // The rows that the person closed on Home, while their Undo is open.
    let homeLeaving = TodayLeavingRows()
    // The replies that the person writes on Home, kept across the other places.
    let homeReplies = TodayReplyDrafts()
    /// The person whose rows and words are in memory.
    private var stateOwner: String?

    /// The rows, the words, and the files of one person never wait for the next
    /// one. A session can also end outside Settings, and one account can follow
    /// another with no sign-out between them.
    func sessionChanged(_ state: SessionStore.State) {
        switch state {
        case .signedOut:
            stateOwner = nil
            clearThreadState()
        case .ready(let ownerID):
            if let stateOwner, stateOwner != ownerID {
                clearThreadState()
                needsYou.activate(ownerID: ownerID)
            }
            stateOwner = ownerID
        case .loading, .activating, .validating, .failed:
            break
        }
    }

    /// Sign-out: the thread rows, the drafts, and the warm thread models go.
    func clearThreadState() {
        assistantChat = nil
        threads.clear()
        needsYou.forget()
        composerDrafts.removeAll()
        threadModels.removeAll()
        homeLeaving.clear()
        homeReplies.clear()
    }

    // The current Albatross conversation. Held here so switching destinations
    // does not discard an in-flight exchange; the sidebar plus starts a fresh
    // one. Distinct from intent capture, which stays a form.
    private var chatOwner: String?
    private var currentAssistantChat: AssistantChatModel?
    private(set) var assistantChat: AssistantChatModel? {
        get { chatOwner == sessionStore.ownerID ? currentAssistantChat : nil }
        set {
            chatOwner = sessionStore.ownerID
            currentAssistantChat = newValue
        }
    }

    private static var installedImageAuthorization = false

    // Rendering tests build a second, isolated environment inside the host
    // app. Its local database lives in memory, so it never shares the app's
    // store file. The screenshot tour also gives a stub backend client, so
    // each screen loads fixture data through its own request paths. The app
    // never passes a backend client.
    init(
        configuration: AppConfiguration,
        inMemoryPersistence: Bool = false,
        backend backendOverride: BackendClient? = nil,
        sendAs sendAsOverride: (any SendAsFetching)? = nil
    ) {
        self.configuration = configuration
        // The app opens on this owner's last content while the token is read.
        // Rendering tests keep nothing on disk.
        let sessionStore = inMemoryPersistence ? SessionStore() : SessionStore(hasStoredCopy: ProductCache.hasSnapshot)
        self.sessionStore = sessionStore
        composerDrafts = ComposerDraftStore { sessionStore.ownerID }
        needsYou = NeedsYouStore(cache: inMemoryPersistence ? nil : .standard)
        let syncCoordinator = SyncCoordinator()
        self.syncCoordinator = syncCoordinator
        let tokenProvider: @Sendable () async throws -> String = {
            try await ClerkSessionAccess.activeToken()
        }
        let backend = backendOverride ?? BackendClient(baseURL: configuration.apiBaseURL)
        // Company logos sit behind the app's sign-in: image requests to the
        // API origin carry the token (M7). Once for the process; rendering
        // tests build a second environment.
        if !Self.installedImageAuthorization {
            Self.installedImageAuthorization = true
            APIImageRequestModifier.install(apiBaseURL: configuration.apiBaseURL, tokenProvider: tokenProvider)
        }
        let tools = ToolClient(backend: backend)
        let mobileContainer = MobilePersistence.makeContainer(inMemory: inMemoryPersistence)
        let convexClient: ConvexClientWithAuth<String>?
        if configuration.clerkPublishableKey != nil, let deploymentURL = configuration.convexDeploymentURL {
            convexClient = ConvexClientWithAuth(
                deploymentUrl: deploymentURL,
                authProvider: ClerkConvexAuthProvider()
            )
        } else {
            convexClient = nil
        }
        self.backend = backend
        self.tools = tools
        trust = AccountTrustStore(backend: backend)
        documents = DocumentStore(backend: backend)
        webAuthentication = WebAuthenticationCoordinator(backend: backend)
        pendingSends = PendingSendCoordinator(backend: backend, tools: tools)
        self.mobileContainer = mobileContainer
        let commandOutbox = CommandOutbox(modelContainer: mobileContainer)
        self.commandOutbox = commandOutbox
        let notificationResponseOutbox = NotificationResponseOutbox(modelContainer: mobileContainer)
        self.notificationResponseOutbox = notificationResponseOutbox
        let bootstrapSource: any MobileBootstrapFetching
        let processor: CommandOutboxProcessor?
        if let apiBaseURL = configuration.apiBaseURL {
            let mobileClient = MobileV1Client(
                baseURL: apiBaseURL,
                tokenProvider: tokenProvider
            )
            self.mobileClient = mobileClient
            recipientSearch = mobileClient
            contactStatus = mobileClient
            sendAs = SendAsDirectory(fetcher: sendAsOverride ?? mobileClient)
            briefHydration = BriefHydrationClient(
                baseURL: apiBaseURL,
                tokenProvider: tokenProvider
            )
            preparedWork = PreparedWorkClient(
                baseURL: apiBaseURL,
                tokenProvider: tokenProvider
            )
            bootstrapSource = mobileClient
            processor = CommandOutboxProcessor(
                outbox: commandOutbox,
                submitter: mobileClient
            )
        } else {
            mobileClient = nil
            recipientSearch = nil
            contactStatus = nil
            sendAs = SendAsDirectory(fetcher: sendAsOverride)
            briefHydration = nil
            preparedWork = nil
            processor = nil
            bootstrapSource = UnavailableMobileBootstrapSource()
        }
        // One drain at a time for each owner, whoever asks for it.
        let drainCommandOutbox: @MainActor (String) async -> Bool = { ownerID in
            guard let processor else { return false }
            return await syncCoordinator.run(ownerID: ownerID, domain: "command-outbox") {
                let result = await processor.drain(ownerID: ownerID)
                return result.deferred == 0 && result.permanentlyFailed == 0
            }
        }
        self.drainCommandOutbox = drainCommandOutbox
        let mailCommands = OutboxMailCommandQueue(
            outbox: commandOutbox,
            ownerID: { sessionStore.ownerID },
            drain: drainCommandOutbox
        )
        self.mailCommands = mailCommands
        accountStore = AccountStore(
            repository: AccountRepository(
                cache: AccountCache(modelContainer: mobileContainer),
                cursorStore: commandOutbox,
                remote: bootstrapSource
            )
        )
        convex = convexClient
        let store = ProductStore(
            tools: tools,
            backend: backend,
            convex: convexClient,
            mailPages: mobileClient,
            mailCommands: mailCommands
        )
        self.store = store
        #if os(iOS)
        let decisions = homeDecisions
        store.publishInbox = { owner, snapshot in
            guard owner == nil || owner == sessionStore.ownerID else { return }
            InboxWidgetBridge.update(snapshot)
            WidgetSignIn.shared.follow(owner: owner, baseURL: configuration.apiBaseURL, backend: backend)
            // A late mail bootstrap can clear its cache after the new desk has arrived.
            if owner == nil, sessionStore.ownerID == nil || decisions.ownerID != sessionStore.ownerID {
                decisions.reset()
                WorkWidgetBridge.clear()
            }
        }
        #endif
        assistantDrafts = AssistantDraftStore(transport: store)
        mailIdentity = MailIdentityStore(tools: tools, baseURL: configuration.apiBaseURL)
        notifications = NotificationCoordinator(
            backend: backend,
            responseOutbox: notificationResponseOutbox
        )
        oneTimeCodes = OneTimeCodeCoordinator(backend: backend)
        modelRouter = ModelRouter(tools: tools)
        NotificationCoordinator.installTextResponseHandler { [backend, store] response in
            do {
                switch response.kind {
                case .checkIn(let notificationID, let promptKind):
                    let result = try await backend.post(
                        path: "/api/mobile/notifications/respond",
                        body: .object([
                            "notificationId": .string(notificationID),
                            "promptKind": .string(promptKind),
                            "responseText": .string(response.text),
                        ])
                    )
                    guard result["ok"]?.boolValue == true else { return false }
                    // The answer is in. The refresh runs on its own, so the
                    // notification response completes inside its time limit
                    // on a background launch.
                    Task { await store.refreshToday() }
                    return true
                case .mail(let accountID, let threadID, let messageID):
                    try await store.reply(
                        accountID: accountID,
                        threadID: threadID,
                        messageID: messageID,
                        body: response.text
                    )
                    Task { await store.refreshMail() }
                    return true
                }
            } catch {
                return false
            }
        }
        // A mail action that waits for the network is tried again when due.
        mailCommands.onRetryDue = { [weak self] in
            guard let self else { return }
            _ = await self.flushCommandOutbox(ownerID: self.sessionStore.ownerID)
        }
    }

    // Returning through Ask preserves a running conversation, including its Area.
    func showAssistantChat() {
        // An empty chat about one mail does not keep the Ask place. A person
        // who left it and comes back gets the open desk.
        if assistantChat?.isUnusedScopedChat ?? true {
            let model = makeAssistantChat(scope: .global)
            returnDraft(to: model)
            assistantChat = model
        }
        #if os(macOS)
        navigation.chatPanelPresented = true
        #else
        navigation.selectPrimary(.chat)
        #endif
    }

    /// A widget or a link names the place only. When there is no conversation
    /// yet, Ask opens the desk.
    func openAskIfNeeded() {
        guard navigation.selectedTab == .chat, assistantChat == nil else { return }
        showAssistantChat()
    }

    /// `returnsDraft` is false when a button starts its own request: the words
    /// that wait for the open desk do not go into that conversation.
    func startAssistantChat(scope: AssistantChatScope = .global, route: BarRoute = .ask, returnsDraft: Bool = true) {
        // A Work has one conversation: its thread. Open the Work instead of a
        // second chat about it.
        if scope.kind == .work, let workID = scope.contextID, !workID.isEmpty {
            navigation.openWork(id: workID, title: scope.label)
            return
        }
        keepDraft()
        let model = makeAssistantChat(scope: scope)
        if returnsDraft { returnDraft(to: model) }
        if route == .hold { model.presetRoute(.hold) }
        assistantChat = model
        #if os(macOS)
        navigation.chatPanelPresented = true
        #else
        navigation.selectPrimary(.chat)
        #endif
    }

    /// "Ask Albatross to handle it": a conversation about the item, with a
    /// proposed instruction in the bar. The person changes it or sends it.
    func handOff(_ request: String, about scope: AssistantChatScope) {
        navigation.requestComposerFocus(words: request)
        startAssistantChat(scope: scope)
    }

    /// A button that names its work ("Prepare") starts it at once. Words that
    /// wait in the bar are not part of it. They stay with their own
    /// conversation, and they come back when the person opens it again.
    func startNow(_ request: String, about scope: AssistantChatScope = .global) {
        startAssistantChat(scope: scope, returnsDraft: false)
        assistantChat?.send(request)
    }

    /// The words and the files in the bar belong to one conversation. They wait
    /// here while another conversation is on screen.
    func keepDraft() {
        guard let chat = assistantChat else { return }
        guard !chat.composerFiles.isEmpty || chat.composerText.nilIfBlank != nil else { return }
        composerDrafts.set(chat.composerText, files: chat.composerFiles, for: chat.draftKey)
        chat.composerText = ""
        chat.composerFiles = []
    }

    func returnDraft(to chat: AssistantChatModel) {
        guard chat.composerFiles.isEmpty, chat.composerText.nilIfBlank == nil else { return }
        chat.composerText = composerDrafts.draft(for: chat.draftKey)
        chat.composerFiles = composerDrafts.files(for: chat.draftKey)
        composerDrafts.clear(for: chat.draftKey)
    }

    private func makeAssistantChat(scope: AssistantChatScope) -> AssistantChatModel {
        let sessionStore = self.sessionStore
        return AssistantChatModel(
            backend: backend,
            baseURL: configuration.apiBaseURL,
            scope: scope,
            draftStore: assistantDrafts,
            ownerIDProvider: { sessionStore.ownerID }
        )
    }

    /// Brings the conversation that holds an inline draft back on screen,
    /// restoring it from history when it is not the current one.
    func revealAssistantChat(sessionID: String) async {
        if assistantChat?.sessionID != sessionID {
            let model = makeAssistantChat(scope: .global)
            let owner = sessionStore.ownerID
            await model.restore(sessionID: sessionID)
            guard owner == sessionStore.ownerID else { return }
            keepDraft()
            returnDraft(to: model)
            assistantChat = model
        }
        #if os(macOS)
        navigation.chatPanelPresented = true
        #else
        navigation.selectPrimary(.chat)
        #endif
    }

    // ⌘K and the chat button. The Mac toggles its floating panel, keeping the
    // in-flight conversation; iOS keeps its start-a-chat behavior.
    func toggleAssistantChatPanel() {
        #if os(macOS)
        if navigation.chatPanelPresented {
            navigation.chatPanelPresented = false
        } else {
            // Command-K is a wish to write, also in an old conversation.
            navigation.requestComposerFocus()
            showAssistantChat()
        }
        #else
        // Command-K is a wish to write.
        navigation.requestComposerFocus()
        showAssistantChat()
        #endif
    }

    func createAndOpenDocument(kind: AlbatrossDocumentKind) async throws {
        let document = try await documents.create(kind: kind)
        navigation.openDocument(id: document.id)
    }

    func flushCommandOutbox(ownerID: String?) async -> Bool {
        guard let ownerID else { return true }
        let drained = await drainCommandOutbox(ownerID)
        // A drain settles mail list actions sent earlier, also before a
        // relaunch; the lists keep or roll back their changes (NAT-10).
        guard sessionStore.ownerID == ownerID else { return false }
        let commands = await mailCommands.listCommands(ownerID: ownerID)
        guard sessionStore.ownerID == ownerID else { return false }
        await store.reconcileMailCommands(commands)
        return drained
    }

    /// Reads the Today summary and hands it to the widget (round 2, FEATURES
    /// item 19). A failed read keeps the widget's last good snapshot.
    func refreshTodayWidget() async {
        #if os(iOS)
        guard let owner = sessionStore.ownerID, let mobileClient else { return }
        guard let snapshot = try? await mobileClient.fetchTodaySummary(),
              !Task.isCancelled, sessionStore.ownerID == owner else { return }
        TodayWidgetBridge.publish(snapshot)
        #endif
    }

    func refreshAccounts(ownerID: String) async -> Bool {
        let accountStore = accountStore
        return await syncCoordinator.run(ownerID: ownerID, domain: MobileDomain.accounts.rawValue) {
            await accountStore.load(ownerID: ownerID)
        }
    }
}
