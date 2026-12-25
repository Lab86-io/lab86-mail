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

    var body: some View {
        @Bindable var navigation = environment.navigation
        NavigationSplitView(columnVisibility: $columnVisibility) {
            MacSourceList()
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 340)
                .toolbar {
                    // The web rail's create button, in the sidebar's chrome.
                    ToolbarItem(placement: .automatic) {
                        GlobalCreateMenu {
                            Label("Create", systemImage: "plus")
                        }
                    }
                }
        } detail: {
            NavigationStack {
                MacRootDestinationView()
            }
        }
        .navigationSplitViewStyle(.balanced)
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
        }
        .overlay(alignment: .topTrailing) {
            MacWakeNudgeOverlay()
                .padding(.horizontal, 16)
                .padding(.top, 8)
        }
        .overlay {
            MacChatOverlay()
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

// Which source-list row reads as selected, and what a row asks the mail
// list for. Pure, so the rules are testable.
enum MacSourceSelection {
    // A primary row is selected while its tab is up. An open Area belongs to
    // its own row, an open Albatross belongs to its row in the Albatrosses
    // section, and a label view or the Snoozed mailbox belongs to its row.
    static func isPrimarySelected(
        _ destination: PrimaryTab,
        selectedTab: PrimaryTab,
        areaID: String?,
        mailLabelID: String?,
        mailbox: MailboxScope = .inbox,
        workOpen: Bool = false
    ) -> Bool {
        guard selectedTab == destination else { return false }
        switch destination {
        case .work: return areaID == nil && !workOpen
        case .mail: return mailLabelID == nil && mailbox != .snoozed
        default: return true
        }
    }

    static func isLabelSelected(_ labelID: String, selectedTab: PrimaryTab, mailLabelID: String?) -> Bool {
        selectedTab == .mail && mailLabelID == labelID
    }

    static func isSnoozedSelected(selectedTab: PrimaryTab, mailbox: MailboxScope) -> Bool {
        selectedTab == .mail && mailbox == .snoozed
    }

    // Where the detail goes when the Files switch changes (round 2, FEATURES
    // item 17). Nil keeps the current destination. Only the Files list gives
    // way when its row leaves; an open document stays, as a link to one does.
    static func destination(afterFilesShown showsFiles: Bool, selectedTab: PrimaryTab, documentOpen: Bool) -> PrimaryTab? {
        guard !showsFiles, selectedTab == .files, !documentOpen else { return nil }
        return .today
    }

    // The Mail row goes back to Main from a label view or the Snoozed
    // mailbox. Other rows ask the mail list for nothing.
    static func mailCategory(
        forPrimary destination: PrimaryTab,
        mailLabelID: String?,
        mailbox: MailboxScope = .inbox
    ) -> String? {
        destination == .mail && (mailLabelID != nil || mailbox == .snoozed) ? MailCategoryScope.main.rawValue : nil
    }

    // A label row opens Mail on that label (NAT-4).
    static func mailCategory(forLabel label: MailLabelSummary) -> String {
        label.rawCategory
    }
}

// The Mac sidebar: the same destinations as the iOS wheel — product sources,
// the labels shown in the sidebar, then the user's areas — as a conventional
// Mac source list.
struct MacSourceList: View {
    @Environment(AppEnvironment.self) private var environment
    @State private var showsNewArea = false
    @State private var newAreaName = ""
    @State private var isCreatingArea = false

    // Files shows only while Settings, Advanced turns it on (round 2). Needs
    // you shows only while the snapshot says the feature is on (phase 5).
    private var primaries: [PrimaryTab] {
        PrimaryTab.sourceList
    }
    private var needsYouNowCount: Int { environment.needsYou.nowCount() }
    private var labels: [MailLabelSummary] { environment.store.mailLabels }
    private var areas: [AreaSummary] { environment.store.areas }

    var body: some View {
        List {
            Section {
                searchRow
            }
            Section {
                ForEach(primaries) { destination in
                    sourceRow(destination)
                }
            }
            Section("Shortcuts") {
                ForEach(PrimaryTab.shortcuts(showsFiles: environment.trust.showsFiles)) { destination in
                    sourceRow(destination)
                }
                DisclosureGroup("More tools") {
                    ForEach(PrimaryTab.tools(showsNeedsYou: environment.needsYou.isEnabled)) { destination in
                        if destination == .work {
                            MacThreadRows { sourceRow(.work) }
                        } else {
                            sourceRow(destination)
                        }
                    }
                }
            }
            // Snoozed mail is archived until its time, so no other view
            // shows it.
            Section("Mailboxes") {
                snoozedRow
            }
            // Mail that a label-move rule files leaves Main, so the label
            // view must be reachable from here (NAT-4).
            if !labels.isEmpty {
                Section("Labels") {
                    ForEach(labels) { label in
                        labelRow(label)
                    }
                }
            }
            Section("Your areas") {
                if areas.isEmpty {
                    areaState
                } else {
                    ForEach(areas) { area in
                        areaRow(area)
                    }
                }
                newAreaRow
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 0) {
                Divider()
                Button {
                    environment.navigation.sheet = .settings
                } label: {
                    Label("Settings", systemImage: "gearshape")
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .contentShape(.rect)
                        .padding(.horizontal, 12)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens account and app settings")
            }
        }
        .navigationTitle("Albatross")
    }

    private var searchRow: some View {
        Button {
            environment.navigation.requestMailSearch()
            NotificationCenter.default.post(name: .albatrossFocusMailSearch, object: nil)
        } label: {
            HStack(spacing: 9) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                Text("Search mail")
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                Text("⌘F")
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            .background(environment.theme.paperColor.opacity(0.72), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(environment.theme.hairlineColor, lineWidth: 1)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help("Search mail (Command-F)")
        .accessibilityLabel("Search mail")
        .accessibilityHint("Opens Mail and places keyboard focus in search. Shortcut: Command-F.")
        .accessibilityIdentifier("mac-search-mail")
    }

    private func sourceRow(_ destination: PrimaryTab) -> some View {
        let navigation = environment.navigation
        let selected = destination == .chat ? navigation.chatPanelPresented : MacSourceSelection.isPrimarySelected(
            destination,
            selectedTab: navigation.selectedTab,
            areaID: navigation.areaRoute?.areaID,
            mailLabelID: navigation.mailLabelID,
            mailbox: navigation.mailbox,
            workOpen: navigation.workRoute != nil
        )
        return Button {
            if destination == .chat {
                environment.showAssistantChat()
                return
            }
            let category = MacSourceSelection.mailCategory(
                forPrimary: destination,
                mailLabelID: navigation.mailLabelID,
                mailbox: navigation.mailbox
            )
            navigation.selectPrimary(destination)
            if let category {
                navigation.pendingMailCategory = category
            }
        } label: {
            HStack(spacing: 8) {
                Label(destination.title, systemImage: destination.symbol)
                    .fontWeight(selected ? .semibold : .regular)
                Spacer(minLength: 0)
                // The Now count beside the Needs you row, as the web rail's
                // bell count and the iOS sidebar show it.
                if destination == .agents { MailAgentBadge().id(environment.sessionStore.ownerID) }
                if destination == .needsYou, needsYouNowCount > 0 {
                    Text("\(needsYouNowCount) now")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .lineLimit(1)
                        .fixedSize()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(
            selected
                ? RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.primary.opacity(0.08))
                : nil
        )
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private var snoozedRow: some View {
        let navigation = environment.navigation
        let selected = MacSourceSelection.isSnoozedSelected(
            selectedTab: navigation.selectedTab,
            mailbox: navigation.mailbox
        )
        return Button {
            navigation.selectPrimary(.mail)
            navigation.pendingMailbox = .snoozed
        } label: {
            Label(MailboxScope.snoozed.title, systemImage: MailboxScope.snoozed.symbol)
                .fontWeight(selected ? .semibold : .regular)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(
            selected
                ? RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.primary.opacity(0.08))
                : nil
        )
        .accessibilityHint("Shows mail that comes back to the inbox later")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private func labelRow(_ label: MailLabelSummary) -> some View {
        let navigation = environment.navigation
        let selected = MacSourceSelection.isLabelSelected(
            label.id,
            selectedTab: navigation.selectedTab,
            mailLabelID: navigation.mailLabelID
        )
        return Button {
            navigation.selectPrimary(.mail)
            navigation.pendingMailCategory = MacSourceSelection.mailCategory(forLabel: label)
        } label: {
            Label(label.name, systemImage: selected ? "tag.fill" : "tag")
                .fontWeight(selected ? .semibold : .regular)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(
            selected
                ? RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.primary.opacity(0.08))
                : nil
        )
        .accessibilityLabel("\(label.name) label")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    // NAT-9: an Area can be created from the source list, as on the web and
    // the iOS sidebar. Text only, in the secondary color, under the areas.
    private var newAreaRow: some View {
        Button {
            newAreaName = ""
            showsNewArea = true
        } label: {
            Text(isCreatingArea ? "Creating area…" : "New Area")
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isCreatingArea)
        .popover(isPresented: $showsNewArea, arrowEdge: .trailing) {
            MacNewAreaPopover(
                name: $newAreaName,
                onCancel: { showsNewArea = false },
                onCreate: createArea
            )
        }
        .accessibilityHint("Names a new area and opens it")
        .accessibilityIdentifier("mac-new-area")
    }

    private func createArea() {
        guard let name = MacNewArea.cleanName(newAreaName) else { return }
        showsNewArea = false
        isCreatingArea = true
        Task {
            defer { isCreatingArea = false }
            // A failure sets the store error, and the shell's alert shows it.
            if let areaID = await environment.store.createArea(name: name) {
                environment.navigation.openArea(id: areaID, name: name)
            }
        }
    }

    private func areaRow(_ area: AreaSummary) -> some View {
        let selected = environment.navigation.selectedTab == .work
            && environment.navigation.areaRoute?.areaID == area.id
        return Button {
            environment.navigation.openArea(id: area.id, name: area.name)
        } label: {
            HStack(spacing: 10) {
                AreaIdentityMark(
                    name: area.name,
                    seed: area.id,
                    imageURL: area.imageURL,
                    faviconURL: area.faviconURL,
                    size: 26
                )
                VStack(alignment: .leading, spacing: 1) {
                    Text(area.name)
                        .fontWeight(selected ? .semibold : .regular)
                        .lineLimit(1)
                    if let line = area.overview?.statusLine ?? area.detail, !line.isEmpty {
                        Text(line)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if area.overview?.needsAttention == true {
                    Circle()
                        .fill(environment.theme.accent2Color)
                        .frame(width: 7, height: 7)
                        .accessibilityLabel("Needs attention")
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(
            selected
                ? RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.primary.opacity(0.08))
                : nil
        )
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    @ViewBuilder private var areaState: some View {
        switch AreaListState.resolve(
            isLoading: environment.store.isLoadingWork,
            didLoad: environment.store.workDidLoad,
            hasError: environment.store.workError != nil
        ) {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Loading areas…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        case .failed:
            Button("Load areas again") {
                Task { await environment.store.refreshWork() }
            }
        case .empty:
            Text("No active areas")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}
