import SwiftUI

// The Mac shell: a persistent three-pane arrangement — sidebar, then the
// selected product surface with its own navigation — carrying the same
// bootstrap, sheet routing, status overlays, and notification-action loops as
// the iOS shell. Freshness on the Mac comes from Convex live subscriptions,
// foreground activation, and remote-notification wakes; there is no
// BGTaskScheduler here and the process simply stays alive.
struct MacShellView: View {
    @Environment(AppEnvironment.self) private var environment
    @State private var columnVisibility = NavigationSplitViewVisibility.all
    @State private var activationRefresh = MacActivationRefresh()
    @AppStorage(MacChatCorner.storageKey) private var chatCorner = MacChatCorner.bottomTrailing

    var body: some View {
        @Bindable var navigation = environment.navigation
        NavigationSplitView(columnVisibility: $columnVisibility) {
            MacSourceList()
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 340)
                .toolbar {
                    // One Create button in the window. Inbox has its own
                    // beside its search field, so this one leaves there.
                    if MacSourceSelection.showsCreate(environment.navigation.selectedTab) {
                        ToolbarItem(placement: .automatic) {
                            GlobalCreateMenu {
                                Label("Create", systemImage: "plus")
                            }
                            .help("Ask, write an email, or make a file")
                        }
                    }
                }
        } detail: {
            NavigationStack {
                MacRootDestinationView()
            }
        }
        .navigationSplitViewStyle(.balanced)
        .frame(minWidth: MacWindowSize.mainMinimum.width, minHeight: MacWindowSize.mainMinimum.height)
        // The Albatross thread collapses the source list when its pane needs
        // the room, and restores it after. The shell mirrors the live state.
        .onChange(of: MacRequests.shared.sidebarToken) { _, _ in
            columnVisibility = MacRequests.shared.sidebarVisible ? .all : .detailOnly
        }
        .onChange(of: columnVisibility, initial: true) { _, visibility in
            MacRequests.shared.sidebarShown = visibility != .detailOnly
        }
        .overlay(alignment: .bottom) {
            ShellStatusOverlay()
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                // The chat panel never covers an Undo button.
                .padding(MacChatLayout.noticeInsets(place: MacChatPlace.current(environment), corner: chatCorner))
        }
        .overlay(alignment: .topTrailing) {
            MacWakeNudgeOverlay()
                .padding(.horizontal, 16)
                .padding(.top, 8)
        }
        .overlay {
            MacChatOverlay(corner: $chatCorner)
        }
        // Edit > Undo and Command-Z take back the change the undo notice
        // names (round 2).
        .macUndoBridge()
        // The Dock badge is the count of Albatrosses that need the user
        // (docs/albatross-threads.md, lead decision 10).
        .macDockBadge()
        // The shell is on screen for as long as the window is: it keeps the
        // thread list live (every 5 s while a row works, else 30 s), so the
        // source list, the Dock badge, and the Go menu agree. A hidden app
        // pauses the poll; a hidden sidebar does not.
        .onAppear { environment.threads.beginFollowing(environment.backend) }
        .onDisappear { environment.threads.endFollowing() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didHideNotification)) { _ in
            environment.threads.pauseFollowing()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didUnhideNotification)) { _ in
            environment.threads.resumeFollowing(environment.backend)
        }
        // The Go menu (T3): the next or previous Albatross in the source
        // list's order, or the next one that needs the user.
        .onChange(of: MacRequests.shared.threadMoveToken) { _, _ in
            moveThread(MacRequests.shared.threadMoveTarget)
        }
        // Files leaves the source list when Settings turns it off. The list
        // behind a hidden row gives way to Today; an open document stays.
        .onChange(of: environment.trust.showsFiles) { _, showsFiles in
            if let destination = MacSourceSelection.destination(
                afterFilesShown: showsFiles,
                selectedTab: environment.navigation.selectedTab,
                documentOpen: environment.navigation.documentRoute != nil
            ) {
                environment.navigation.selectPrimary(destination)
            }
        }
        .task {
            let ownerID = environment.sessionStore.ownerID
            // The outbox drain, the account read, and the Needs you read run
            // beside the bootstrap, the same as on the phone: the bootstrap
            // paints the last content from this Mac before any answer.
            async let outbox: Bool = environment.flushCommandOutbox(ownerID: ownerID)
            async let accounts: Bool = Self.refreshAccounts(environment, ownerID: ownerID)
            environment.needsYou.activate(ownerID: ownerID)
            async let needsYou: Void = environment.needsYou.load(environment.backend)
            await environment.store.bootstrap(cacheOwner: ownerID)
            _ = await (outbox, accounts)
            await environment.notifications.refreshAuthorizationStatus()
            await environment.notifications.retryPendingTextResponses()
            // The cached flag decides where a push tap goes before the first
            // Needs you read lands (phase 5).
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
            environment.navigation.consumeAppIntentRequests()
            await ShellNotificationActions.consumePendingMailAction(environment: environment)
            await environment.pendingSends.reconcile(ownerID: environment.sessionStore.ownerID)
            await needsYou
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
            environment.navigation.consumeAppIntentRequests()
            environment.threads.resumeFollowing(environment.backend)
            Task {
                // Mail actions saved while offline go out on return (NAT-10).
                _ = await environment.flushCommandOutbox(ownerID: environment.sessionStore.ownerID)
                await environment.notifications.retryPendingTextResponses()
                await ShellNotificationActions.consumePendingMailAction(environment: environment)
                await environment.pendingSends.reconcile(ownerID: environment.sessionStore.ownerID)
                // Needs you reads again on return (phase 5).
                await environment.needsYou.refreshOnForeground(environment.backend)
                environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
                // The Mac process stays up for days: the Files choice, the
                // trial note, and the source line are read again on return.
                await activationRefresh.run(environment)
                // Data older than five minutes, or from another day, reads
                // again (K3), the same as the phone.
                await environment.store.refreshIfStale()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .lab86RemoteWake)) { _ in
            Task {
                let ownerID = environment.sessionStore.ownerID
                _ = await environment.flushCommandOutbox(ownerID: ownerID)
                if let ownerID {
                    _ = await environment.refreshAccounts(ownerID: ownerID)
                }
                await environment.store.bootstrap(cacheOwner: ownerID)
                // A Needs you push wakes the Mac as a mail push does; the
                // list reads again whenever the feature is on.
                await environment.needsYou.refreshAfterPush(environment.backend)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .lab86MailNotificationAction)) { _ in
            Task { await ShellNotificationActions.consumePendingMailAction(environment: environment) }
        }
        .sheet(item: $navigation.sheet) { destination in
            switch destination {
            case .assistant:
                AssistantView()
                    .frame(minWidth: 520, minHeight: 560)
            case .activity:
                // Grouped keeps AppKit's legacy columnar Form layout (clipped
                // leading labels) out of every sheet-hosted settings surface.
                ActivityView()
                    .formStyle(.grouped)
                    .frame(minWidth: 520, minHeight: 560)
            case .compose:
                ComposeView()
                    .frame(minWidth: 640, minHeight: 560)
            case .settings:
                SettingsView()
                    .formStyle(.grouped)
                    .frame(minWidth: 620, minHeight: 620)
            case .workspace(let destination):
                NativeWorkspaceView(destination: destination)
            case .savedFile(let target):
                SavedFileSheet(target: target)
                    .frame(minWidth: 720, minHeight: 640)
            }
        }
        .alert(
            "Albatross couldn’t finish that",
            isPresented: Binding(
                get: { environment.store.errorMessage != nil },
                set: { if !$0 { environment.store.clearError() } }
            )
        ) {
            Button("OK") { environment.store.clearError() }
        } message: {
            Text(environment.store.errorMessage ?? "Try again.")
        }
        .alert(
            "Pending message",
            isPresented: Binding(
                get: { environment.pendingSends.errorMessage != nil },
                set: { if !$0 { environment.pendingSends.errorMessage = nil } }
            )
        ) {
            Button("OK") { environment.pendingSends.errorMessage = nil }
        } message: {
            Text(environment.pendingSends.errorMessage ?? "Albatross will check again.")
        }
    }

    private static func refreshAccounts(_ environment: AppEnvironment, ownerID: String?) async -> Bool {
        guard let ownerID else { return true }
        return await environment.refreshAccounts(ownerID: ownerID)
    }

    /// ⌥⌘↓, ⌥⌘↑, ⌥⌘↩: the rows the source list shows now, under its filter,
    /// from the open thread. The keys work with the source list hidden.
    private func moveThread(_ move: MacThreadListLayout.Move) {
        let rows = MacGoCommandState.rows(environment)
        let current = MacGoCommandState.current(environment)
        guard let target = MacThreadListLayout.target(move, from: current, in: rows) else { return }
        environment.navigation.openWork(id: target.id, title: target.title)
    }
}

// The Mac's own surfaces take the place of the shared ones where the window
// has room for two panes: Needs you shows its list beside the detail (phase
// 5), as Mail shows the reading pane. Everything else is the shared switch.
struct MacRootDestinationView: View {
    @Environment(AppEnvironment.self) private var environment

    var body: some View {
        if environment.navigation.selectedTab == .needsYou {
            MacNeedsYouSplitView()
        } else {
            RootDestinationView()
        }
    }
}
