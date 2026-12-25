#if os(iOS)
import SwiftUI
import UIKit

struct AppShellView: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsSourceList = false
    @Environment(\.scenePhase) private var workPhase
    @GestureState private var sourceListDragOffset: CGFloat = 0

    var body: some View {
        @Bindable var navigation = environment.navigation
        Group {
            if horizontalSizeClass == .regular {
                regularWidthShell
            } else {
                compactWidthShell
            }
        }
        .overlay(alignment: .bottom) {
            ShellStatusOverlay()
                .padding(.horizontal, 16)
                .padding(.bottom, max(windowSafeAreaInsets.bottom, 12))
        }
        .task(id: "\(workPhase)-\(environment.sessionStore.ownerID ?? "")") {
            guard workPhase == .active else { return }
            await environment.homeDecisions.follow(environment)
        }
        // The wake nudge sits under the navigation bar, at the trailing edge.
        .shellWakeNudge(topInset: windowSafeAreaInsets.top + 52)
        .task {
            let environment = self.environment
            let ownerID = environment.sessionStore.ownerID
            BackgroundRefreshCoordinator.shared.install { wake in
                guard let ownerID, ownerID == environment.sessionStore.ownerID else { return false }
                return await Self.refresh(for: wake, environment: environment, ownerID: ownerID)
            }
            // The outbox drain and the account read run beside the
            // bootstrap, not ahead of it (K4). The bootstrap itself reads
            // its domains at once and paints the brief first.
            async let outbox: Bool = environment.flushCommandOutbox(ownerID: ownerID)
            async let accounts: Bool = Self.refreshAccounts(environment, ownerID: ownerID)
            // Home shows the Needs you list first, so its read does not wait
            // for the bootstrap.
            environment.needsYou.activate(ownerID: ownerID)
            async let needsYou: Void = environment.needsYou.load(environment.backend)
            await environment.store.bootstrap(cacheOwner: ownerID)
            _ = await (outbox, accounts)
            await environment.refreshTodayWidget()
            await environment.notifications.refreshAuthorizationStatus()
            await environment.notifications.retryPendingTextResponses()
            // The cached flag decides where a push tap goes before the first
            // Needs you read lands (phase 5).
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
            environment.navigation.consumeAppIntentRequests()
            await consumeMailNotificationAction()
            await environment.pendingSends.reconcile(ownerID: environment.sessionStore.ownerID)
            await needsYou
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
            BackgroundRefreshCoordinator.shared.schedule()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
            environment.navigation.consumeAppIntentRequests()
            BackgroundRefreshCoordinator.shared.schedule()
            // The thread list poll comes back with the app (K3).
            environment.threads.resumeFollowing(environment.backend)
            Task {
                let environment = self.environment
                guard let ownerID = environment.sessionStore.ownerID else { return }
                // Start the inbox read alongside delivery and notification recovery.
                async let refreshed = environment.store.refreshIfStale()
                _ = await environment.flushCommandOutbox(ownerID: ownerID)
                guard ownerID == environment.sessionStore.ownerID else { return }
                await environment.notifications.retryPendingTextResponses()
                await consumeMailNotificationAction()
                await environment.pendingSends.reconcile(ownerID: environment.sessionStore.ownerID)
                // Needs you reads again on return (phase 5).
                await environment.needsYou.refreshOnForeground(environment.backend)
                environment.navigation.needsYouEnabled = environment.needsYou.isEnabled
                if await refreshed, ownerID == environment.sessionStore.ownerID {
                    await environment.refreshTodayWidget()
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .lab86MailNotificationAction)) { _ in
            Task { await consumeMailNotificationAction() }
        }
        .sheet(item: $navigation.sheet) { destination in
            switch destination {
            case .assistant:
                AssistantView()
            case .activity:
                ActivityView()
            case .compose:
                ComposeView()
            case .settings:
                SettingsView()
            case .workspace(let destination):
                NativeWorkspaceView(destination: destination)
            case .savedFile(let target):
                SavedFileSheet(target: target)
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

    private var regularWidthShell: some View {
        NavigationSplitView {
            SourceList(isActive: true, onSelect: {
                // Selection updates the detail immediately; the regular-width
                // source list remains visible.
            })
            .navigationSplitViewColumnWidth(min: 250, ideal: 290, max: 360)
        } detail: {
            // The destination renders on commit and not before. Building a
            // preview per crossing meant a full view teardown and a synchronous
            // store query inside the gesture, several times a second.
            destinationStack(showsNavigationButton: false)
        }
        .navigationSplitViewStyle(.balanced)
    }

    private var compactWidthShell: some View {
        GeometryReader { geometry in
            let revealWidth = min(max(geometry.size.width * 0.82, 286), 332)
            let baseOffset = showsSourceList ? revealWidth : 0
            let pageOffset = min(max(baseOffset + sourceListDragOffset, 0), revealWidth)
            let revealProgress = revealWidth > 0 ? pageOffset / revealWidth : 0

            // Pinned to the top as well as the leading edge: every child here is
            // full height, so this changes nothing in the normal case — but a
            // child that ever overflows now hangs off the bottom instead of
            // silently recentring the page.
            ZStack(alignment: .topLeading) {
                environment.theme.railColor

                SourceList(isActive: showsSourceList, onSelect: dismissSourceList)
                    .padding(.top, windowSafeAreaInsets.top)
                    .padding(.bottom, windowSafeAreaInsets.bottom)
                    .frame(width: revealWidth)
                    .frame(maxHeight: .infinity)
                    .offset(x: -14 * (1 - revealProgress))
                    .opacity(0.6 + (0.4 * revealProgress))
                    .allowsHitTesting(showsSourceList)
                    .accessibilityHidden(!showsSourceList)

                // The page keeps its full size and a constant display-concentric
                // corner radius while it slides: at rest the rounding coincides
                // with the screen corners, so revealing the navigation never
                // changes the radius — matching ChatGPT/Claude.
                destinationStack(showsNavigationButton: true)
                    .frame(width: geometry.size.width, height: geometry.size.height)
                    .background(Color(uiColor: .systemBackground))
                    .clipShape(pageShape)
                    .overlay {
                        if showsSourceList {
                            // Attached to the page itself so the dismiss hit
                            // area always matches the visible strip and can
                            // never sit over the source list.
                            Color.clear
                                .contentShape(pageShape)
                                .onTapGesture { dismissSourceList() }
                                .gesture(sourceListDrag(revealWidth: revealWidth))
                                .accessibilityHidden(true)
                        }
                    }
                    .shadow(color: .black.opacity(0.18 * revealProgress), radius: 24, x: -8)
                    .offset(x: pageOffset)
                    .accessibilityHidden(showsSourceList)

                if !showsSourceList, environment.navigation.canRevealSourceList {
                    Color.clear
                        .frame(width: 24, height: geometry.size.height)
                        .contentShape(.rect)
                        .gesture(sourceListDrag(revealWidth: revealWidth))
                        .accessibilityHidden(true)
                }
            }
            .animation(reduceMotion ? nil : .snappy(duration: 0.32, extraBounce: 0.04), value: showsSourceList)
        }
        .ignoresSafeArea()
        .onChange(of: environment.navigation.requestsSourceList) { _, requested in
            guard requested else { return }
            environment.navigation.requestsSourceList = false
            guard environment.navigation.canRevealSourceList else { return }
            showsSourceList = true
            UIAccessibility.post(notification: .screenChanged, argument: "Navigation")
        }
    }

    private var pageShape: ConcentricRectangle {
        ConcentricRectangle(corners: .concentric(minimum: 28), isUniform: true)
    }

    // The compact shell ignores the safe area so the page can slide as a
    // full-bleed sheet; the source list re-applies the real window insets
    // (GeometryProxy reports zero inside the ignored container).
    private var windowSafeAreaInsets: UIEdgeInsets {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)?
            .safeAreaInsets ?? .zero
    }

    private func sourceListDrag(revealWidth: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .updating($sourceListDragOffset) { value, offset, _ in
                let horizontal = value.translation.width
                guard abs(horizontal) > abs(value.translation.height) else { return }
                offset = showsSourceList ? min(0, horizontal) : max(0, horizontal)
            }
            .onEnded { value in
                let horizontal = value.translation.width
                guard abs(horizontal) > abs(value.translation.height) else { return }
                let predicted = value.predictedEndTranslation.width
                if showsSourceList {
                    if horizontal < -(revealWidth * 0.16) || predicted < -(revealWidth * 0.34) {
                        dismissSourceList()
                    }
                } else if horizontal > revealWidth * 0.14 || predicted > revealWidth * 0.3 {
                    showsSourceList = true
                    UIAccessibility.post(notification: .screenChanged, argument: "Navigation")
                }
            }
    }

    private func destinationStack(showsNavigationButton: Bool) -> some View {
        NavigationStack {
            rootDestination
                .toolbar {
                    if showsNavigationButton && !environment.navigation.hasNestedDestination {
                        ToolbarItem(placement: .topBarLeading) {
                            Button {
                                showsSourceList = true
                                UIAccessibility.post(notification: .screenChanged, argument: "Navigation")
                            } label: {
                                Label("Open navigation", systemImage: "line.3.horizontal")
                            }
                            .accessibilityLabel("Open navigation")
                        }
                    }
                }
        }
        .overlay(alignment: .bottomTrailing) {
            // The create surface floats over root pages as a liquid-glass
            // button. Mail hides the floating copy because it mounts the same
            // menu in its bottom toolbar beside the system search field; chat
            // hides it because its composer owns that corner.
            if GlobalCreateMenuPolicy.showsFloatingButton(
                selectedTab: environment.navigation.selectedTab,
                hasNestedDestination: environment.navigation.hasNestedDestination
            ) {
                GlobalCreateMenu {
                    Image(systemName: "plus")
                        .font(.system(size: 22, weight: .medium))
                        .foregroundStyle(.primary)
                        .frame(width: 56, height: 56)
                        .contentShape(Circle())
                }
                .glassEffect(.regular.interactive(), in: .circle)
                .padding(.trailing, 20)
                .padding(.bottom, 24)
            }
        }
    }

    private var rootDestination: some View {
        RootDestinationView()
    }

    private func dismissSourceList() {
        showsSourceList = false
        UIAccessibility.post(notification: .screenChanged, argument: environment.navigation.selectedTab.title)
    }

    private func consumeMailNotificationAction() async {
        await ShellNotificationActions.consumePendingMailAction(environment: environment)
    }

    private static func refreshAccounts(_ environment: AppEnvironment, ownerID: String?) async -> Bool {
        guard let ownerID else { return true }
        return await environment.refreshAccounts(ownerID: ownerID)
    }

    // The one handler for a background refresh and for a push with
    // `content-available`. A background refresh reads everything; a push
    // drains the outbox and refreshes only the domain it names, and skips a
    // domain the app read a moment ago while active (K2).
    private static func refreshWorkStatus(_ environment: AppEnvironment, ownerID: String) async {
        guard !Task.isCancelled, ownerID == environment.sessionStore.ownerID else { return }
        await environment.homeDecisions.refresh(environment)
    }

    private static func refresh(for wake: RemoteWake, environment: AppEnvironment, ownerID: String) async -> Bool {
        async let outbox = environment.flushCommandOutbox(ownerID: ownerID)
        async let workStatus: Void = Self.refreshWorkStatus(environment, ownerID: ownerID)
        switch wake {
        case .backgroundRefresh:
            async let accounts = Self.refreshAccounts(environment, ownerID: ownerID)
            await environment.store.bootstrap(cacheOwner: ownerID)
            let (drained, loaded) = await (outbox, accounts)
            guard !Task.isCancelled, ownerID == environment.sessionStore.ownerID else { return false }
            await environment.refreshTodayWidget()
            await workStatus
            return drained && loaded && environment.store.errorMessage == nil && environment.store.mailErrorMessage == nil
        case .push(let payload):
            let plan = RemoteRefreshPlan.make(payload)
            let appIsActive = UIApplication.shared.applicationState == .active
            await environment.store.refresh(for: plan, appIsActive: appIsActive)
            let drained = await outbox
            guard !Task.isCancelled, ownerID == environment.sessionStore.ownerID else { return false }
            if !appIsActive { await environment.store.flushCacheWrite() }
            if plan.isUnspecific || !plan.domains.isDisjoint(with: [.mail, .brief, .tasks, .calendar]) {
                await environment.refreshTodayWidget()
            }
            if plan.domains.contains(.work) {
                environment.navigation.refreshOpenWork()
            }
            // A Needs you push names its mail thread, as a mail push does;
            // the list reads again whenever the feature is on.
            await environment.needsYou.refreshAfterPush(environment.backend)
            await workStatus
            return drained && environment.store.errorMessage == nil &&
                (!plan.domains.contains(.mail) || environment.store.mailErrorMessage == nil)
        }
    }
}

/// Keep both shortcuts in reach without taking height away from the wheel.
/// Pick a single presentation for the whole row using its actual width.
struct SidebarShortcutBar: View {
    let showsFiles: Bool
    let showsNeedsYou: Bool
    let onSelect: (PrimaryTab) -> Void

    var body: some View {
        HStack(spacing: 12) {
            ViewThatFits(in: .horizontal) {
                shortcuts.labelStyle(.titleAndIcon).fixedSize()
                shortcuts.labelStyle(.titleOnly).fixedSize()
                shortcuts.labelStyle(.iconOnly).imageScale(.small)
            }
            Spacer(minLength: 0)
            Menu {
                ForEach(PrimaryTab.tools(showsNeedsYou: showsNeedsYou)) { destination in
                    Button(destination.title, systemImage: destination.symbol) {
                        onSelect(destination)
                    }
                }
            } label: {
                Image(systemName: "ellipsis").frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .accessibilityLabel("More tools")
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 16)
    }

    private var shortcuts: some View {
        HStack(spacing: 12) {
            ForEach(PrimaryTab.shortcuts(showsFiles: showsFiles)) { destination in
                Button {
                    onSelect(destination)
                } label: {
                    Label(destination.title, systemImage: destination.symbol)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                }
                .accessibilityLabel(Text(destination.title))
                .accessibilityShowsLargeContentViewer {
                    Label(destination.title, systemImage: destination.symbol)
                        .labelStyle(.titleAndIcon)
                }
            }
        }
    }
}

private struct SourceList: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    // The wheel's recognizer lives on the window, so the sidebar being merely
    // laid out is not enough — while the page covers it, vertical drags on the
    // page sit inside the sidebar's rectangle and are not the wheel's.
    let isActive: Bool
    let onSelect: () -> Void

    @State private var model = SidebarWheelModel()
    @State private var showsNewArea = false
    @State private var newAreaName = ""
    @State private var isCreatingArea = false
    @State private var showsWhatsNew = false

    @State private var measurementSequence = SidebarMeasurementSequence()
    @State private var wheelFrame: CGRect = .zero
    // The row glyph column grows with the text, so a large text size cannot
    // push the glyph into its label.
    @ScaledMetric(relativeTo: .body) private var glyphWidth: CGFloat = 20

    private var primaries: [PrimaryTab] {
        PrimaryTab.sourceList
    }
    private var areas: [AreaSummary] { environment.store.areas }
    private var labels: [MailLabelSummary] { environment.store.mailLabels }

    var body: some View {
        VStack(spacing: 0) {
            // The masthead sits outside the wheel: it is the sidebar's title,
            // not a place you can go, so it neither turns nor fans.
            HStack {
                Text("Albatross")
                    .font(environment.theme.displayType.displayFont(size: 23))
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 4)

            wheel

            Divider()

            SidebarShortcutBar(
                showsFiles: environment.trust.showsFiles,
                showsNeedsYou: environment.needsYou.isEnabled,
                onSelect: openShortcut
            )

            // After an update, one quiet row above Settings until the notes
            // are read. The sidebar holds it so nothing covers a page.
            whatsNewRow

            // Settings is outside the wheel deliberately — see SidebarDestination.
            Button {
                environment.navigation.sheet = .settings
                onSelect()
            } label: {
                Label("Settings", systemImage: "gearshape")
                    .font(.body)
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(.rect)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens account and app settings")
        }
        .background(environment.theme.railColor)
        .task { await ProductReleaseStore.shared.load(backend: environment.backend) }
        .sheet(isPresented: $showsWhatsNew) {
            NavigationStack {
                WhatsNewView()
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { showsWhatsNew = false }
                        }
                    }
            }
        }
        .onAppear { refresh() }
        .onChange(of: areaIdentity) { _, _ in refresh() }
        .onChange(of: reduceMotion) { _, value in model.reduceMotion = value }
        .onDisappear { model.stop() }
    }

    private func openShortcut(_ destination: PrimaryTab) {
        model.cancelPreview()
        environment.navigation.selectPrimary(destination)
        onSelect()
    }

    // MARK: - What's new

    @ViewBuilder private var whatsNewRow: some View {
        let releases = ProductReleaseStore.shared
        if releases.hasUnseenRelease, let release = releases.release {
            Button {
                showsWhatsNew = true
            } label: {
                HStack(spacing: 8) {
                    Text("What’s new in \(release.version)")
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 8)
                    Circle()
                        .fill(environment.theme.accentColor)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
                .padding(.horizontal, 16)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens the notes for this version")
        }
    }

    // MARK: - The wheel

    private var wheel: some View {
        SidebarWheelLayout(
            position: model.position,
            slotY: model.slotY,
            engagement: model.engagement,
            restOffset: model.restOffset,
            spacing: 4,
            onMeasure: { [measurementSequence] centers, total in
                // Layout may measure off the main actor; the model is
                // main-actor state, so hand the measurement over rather than
                // assume. The sequence lets the model drop a measurement that
                // arrives after a newer one, since task order is not promised.
                let sequence = measurementSequence.next()
                Task { @MainActor in
                    model.setMeasurement(centers: centers, total: total, sequence: sequence)
                }
            }
        ) {
            rows
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.horizontal, 8)
        .clipped()
        // Rows that run past either edge fade out, so a cut row reads as
        // more list rather than as a broken one.
        .mask { SidebarWheelEdgeFade() }
        .coordinateSpace(name: SidebarWheelSpace.name)
        .onGeometryChange(for: CGRect.self) { proxy in
            proxy.frame(in: .global)
        } action: { frame in
            wheelFrame = frame
            model.activeRect = frame
            model.viewportHeight = frame.height
        }
        .background {
            SidebarWheelGestureAttachment(
                isEnabled: isActive,
                activeRect: wheelFrame,
                onChange: { start, translation, velocity in
                    model.handleChange(start: start, translation: translation, velocity: velocity)
                },
                onEnd: { velocity, completed in
                    model.handleEnd(velocity: velocity, completed: completed)
                }
            )
            .allowsHitTesting(false)
        }
        // The wheel is the sidebar's scroll, so the whole hierarchy is
        // realised up front. Twenty rows do not need laziness, and lazy
        // instantiation mid-fling is its own source of pop-in.
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var rows: some View {
        let engagement = model.engagement
        let focus = model.focusY

        // Room above the first row, so the top fade only touches rows that
        // the list has scrolled past.
        Color.clear
            .frame(height: SidebarWheelEdgeFade.top)
            .accessibilityHidden(true)

        ForEach(Array(primaries.enumerated()), id: \.element) { offset, destination in
            sourceButton(destination)
                .sidebarWheelDetent(offset)
                .sidebarPage(engagement: engagement, focusY: focus)
        }

        // Custom labels the user shows in the sidebar (NAT-4). Mail a
        // label-move rule files leaves Main, so its view must be reachable.
        if !labels.isEmpty {
            Divider()
                .padding(.vertical, 12)
                .sidebarPage(engagement: engagement, focusY: focus)

            sectionHeader("Labels")
                .sidebarPage(engagement: engagement, focusY: focus)

            ForEach(Array(labels.enumerated()), id: \.element.id) { offset, label in
                labelButton(label)
                    .sidebarWheelDetent(primaries.count + offset)
                    .sidebarPage(engagement: engagement, focusY: focus)
            }
        }

        Divider()
            .padding(.vertical, 12)
            .sidebarPage(engagement: engagement, focusY: focus)

        sectionHeader("Your areas")
            .sidebarPage(engagement: engagement, focusY: focus)

        if areas.isEmpty {
            areaState
                .sidebarPage(engagement: engagement, focusY: focus)
        } else {
            ForEach(Array(areas.enumerated()), id: \.element.id) { offset, area in
                areaButton(area)
                    .sidebarWheelDetent(primaries.count + labels.count + offset)
                    .sidebarPage(engagement: engagement, focusY: focus)
            }
        }

        newAreaButton
            .sidebarPage(engagement: engagement, focusY: focus)

        // Room under the last row, so a list scrolled to its end lifts that
        // row clear of the bottom fade.
        Color.clear
            .frame(height: SidebarWheelEdgeFade.bottom)
            .accessibilityHidden(true)
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.bottom, 2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: - Wiring

    private var areaIdentity: [String] {
        areas.map { "\($0.id):\($0.name)" } + labels.map { "label:\($0.id):\($0.name)" }
            + ["needs-you:\(environment.needsYou.isEnabled)"]
    }

    private func refresh() {
        model.destinations = primaries.map(SidebarDestination.primary)
            + labels.map { SidebarDestination.mailLabel(id: $0.id, name: $0.name) }
            + areas.map { SidebarDestination.area(id: $0.id, name: $0.name) }
        // The seams between product sources, labels, and the user's
        // contextual hierarchy.
        model.boundaryIndices = [primaries.count, primaries.count + labels.count]
        model.reduceMotion = reduceMotion
        model.currentIndex = { [weak model] in
            guard let model else { return nil }
            return SidebarDestination.index(of: currentDestination, in: model.destinations)
        }
        model.onCommit = { destination in
            tap(destination)
        }
        model.onPreview = { destination in
            load(destination)
        }
    }

    // The page that shows beside the sidebar now.
    private var currentDestination: SidebarDestination? {
        let navigation = environment.navigation
        if let route = navigation.areaRoute {
            return .area(id: route.areaID, name: route.name ?? "")
        }
        switch navigation.selectedTab {
        case .mail:
            if let labelID = navigation.mailLabelID {
                let name = labels.first { $0.id == labelID }?.name ?? ""
                return .mailLabel(id: labelID, name: name)
            }
            return .primary(.mail)
        case let tab: return .primary(tab)
        }
    }

    // A tap on a row. A first tap loads the row's page beside the sidebar and
    // the sidebar stays open; a tap on the row whose page already shows goes
    // to it. Rows reach this only through the wheel model's `activate`, which
    // refuses a tap while the wheel is held or travelling.
    private func tap(_ destination: SidebarDestination) {
        switch SidebarRowTap.outcome(
            for: destination,
            showing: currentDestination,
            voiceOver: UIAccessibility.isVoiceOverRunning
        ) {
        case .load:
            load(destination)
        case .open:
            show(destination)
            onSelect()
        }
    }

    // The riffle's resting pick and a first tap: the page beside the sidebar
    // changes, and the sidebar stays open.
    private func load(_ destination: SidebarDestination) {
        guard currentDestination?.id != destination.id else { return }
        show(destination)
        SidebarPageLoadFeedback.play()
    }

    private func show(_ destination: SidebarDestination) {
        let navigation = environment.navigation
        switch destination {
        case .primary(.chat):
            environment.showAssistantChat()
        case .primary(let tab):
            // Mail from a label goes back to Main, as on the Mac. Without it
            // the Mail row would load a page that still shows the label.
            let leavesLabel = tab == .mail && navigation.mailLabelID != nil
            navigation.selectPrimary(tab)
            if leavesLabel {
                navigation.pendingMailCategory = MailCategoryScope.main.rawValue
            }
        case .mail(let scope):
            navigation.selectPrimary(.mail)
            navigation.pendingMailCategory = scope.rawValue
        case .mailLabel(let id, _):
            navigation.selectPrimary(.mail)
            navigation.pendingMailCategory = "custom:\(id)"
        case .area(let id, let name):
            navigation.openArea(id: id, name: name)
        case .settings:
            navigation.sheet = .settings
        }
    }

    // MARK: - Rows

    private func sourceButton(_ destination: PrimaryTab) -> some View {
        let selected = currentDestination == .primary(destination)
        return Button {
            model.activate(.primary(destination))
        } label: {
            HStack(spacing: 12) {
                Image(systemName: destination.symbol)
                    .font(.body)
                    .frame(width: glyphWidth)
                SidebarRowTitle(
                    text: destination.title,
                    font: .body,
                    model: model,
                    destination: .primary(destination),
                    restingWeight: selected ? .semibold : .regular
                )
                Spacer(minLength: 0)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.rect)
            .background {
                SidebarRowBackground(selected: selected, model: model)
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private func labelButton(_ label: MailLabelSummary) -> some View {
        let destination = SidebarDestination.mailLabel(id: label.id, name: label.name)
        let selected = currentDestination?.id == destination.id
        return Button {
            model.activate(destination)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "tag")
                    .font(.body)
                    .frame(width: glyphWidth)
                SidebarRowTitle(
                    text: label.name,
                    font: .body,
                    model: model,
                    destination: destination,
                    restingWeight: .regular
                )
                Spacer(minLength: 0)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.rect)
            .background {
                SidebarRowBackground(selected: selected, model: model)
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    // NAT-9: an Area can be created from the sidebar, as on the web.
    private var newAreaButton: some View {
        Button {
            guard model.acceptsRowTap() else { return }
            newAreaName = ""
            showsNewArea = true
        } label: {
            Text(isCreatingArea ? "Creating area…" : "New Area")
                .font(.body)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isCreatingArea)
        .alert("New Area", isPresented: $showsNewArea) {
            TextField("Name", text: $newAreaName)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                let name = newAreaName
                isCreatingArea = true
                Task {
                    defer { isCreatingArea = false }
                    if let areaID = await environment.store.createArea(name: name) {
                        environment.navigation.openArea(
                            id: areaID,
                            name: name.trimmingCharacters(in: .whitespacesAndNewlines)
                        )
                        onSelect()
                    }
                }
            }
            .disabled(newAreaName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("Name one part of your life that Albatross should keep track of.")
        }
    }

    private func areaButton(_ area: AreaSummary) -> some View {
        let destination = SidebarDestination.area(id: area.id, name: area.name)
        return Button {
            model.activate(destination)
        } label: {
            HStack(spacing: 10) {
                AreaIdentityMark(
                    name: area.name,
                    seed: area.id,
                    imageURL: area.imageURL,
                    faviconURL: area.faviconURL,
                    size: 30
                )
                VStack(alignment: .leading, spacing: 2) {
                    SidebarRowTitle(
                        text: area.name,
                        font: .body,
                        model: model,
                        destination: destination,
                        restingWeight: .regular
                    )
                    // The open page has room the closed ones do not, so it is
                    // the one allowed to run to a second line.
                    SidebarRowDetail(
                        line: area.overview?.statusLine ?? area.detail,
                        model: model,
                        destination: destination
                    )
                }
                // Clearance for the picked title, which renders 12% wider than
                // the width it reserves.
                Spacer(minLength: 14)
                if area.overview?.needsAttention == true {
                    Circle()
                        .fill(environment.theme.accent2Color)
                        .frame(width: 7, height: 7)
                        .accessibilityLabel("Needs attention")
                }
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
            .contentShape(.rect)
            .background {
                SidebarRowBackground(selected: isSelected(area), model: model)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(areaAccessibilityLabel(area))
        .accessibilityAddTraits(isSelected(area) ? [.isButton, .isSelected] : .isButton)
    }

    @ViewBuilder private var areaState: some View {
        let store = environment.store
        switch AreaListState.resolve(
            isLoading: store.isLoadingWork,
            didLoad: store.workDidLoad,
            hasError: store.workError != nil
        ) {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Loading areas…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        case .failed:
            // A failed first load leaves `workDidLoad` false. The old check
            // for loading first kept "Loading areas…" up for good.
            Button("Load areas again") {
                Task { await store.refreshWork() }
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        case .empty:
            Text("No active areas")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
    }

    private func isSelected(_ area: AreaSummary) -> Bool {
        environment.navigation.selectedTab == .work
            && environment.navigation.areaRoute?.areaID == area.id
    }

    private func areaAccessibilityLabel(_ area: AreaSummary) -> String {
        var parts = [area.name, area.kind]
        if let status = area.overview?.statusLine { parts.append(status) }
        if area.overview?.needsAttention == true { parts.append("needs attention") }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Row pieces that follow the pick

// These read `detent` and nothing else, so the pick can move without dragging
// whole rows — avatars, icons, backgrounds — through a rebuild with it.

private struct SidebarRowTitle: View {
    let text: String
    let font: Font
    let model: SidebarWheelModel
    let destination: SidebarDestination
    let restingWeight: Font.Weight

    @Environment(AppEnvironment.self) private var environment

    var body: some View {
        let picked = model.isPicked(destination)
        let accent = environment.theme.accentColor
        // Neither font size nor weight interpolates, so either one flipped on
        // pick would snap. The size comes from `scaleEffect`, which does
        // animate, anchored leading so the word grows out from the spine like
        // everything else. The two weights crossfade underneath it, and the
        // glow rides in on the same curve.
        Text(text)
            .font(font.weight(.semibold))
            .lineLimit(1)
            .hidden()
            .overlay(alignment: .leading) {
                ZStack(alignment: .leading) {
                    Text(text)
                        .font(font.weight(restingWeight))
                        .foregroundStyle(.primary)
                        .opacity(picked ? 0 : 1)
                    Text(text)
                        .font(font.weight(.semibold))
                        // Accent-tinted rather than a dark halo: on warm paper a
                        // grey shadow reads as a smudge, where a chromatic one
                        // reads as light.
                        .foregroundStyle(accent)
                        .shadow(color: accent.opacity(0.55), radius: 4)
                        .shadow(color: accent.opacity(0.32), radius: 11)
                        .shadow(color: accent.opacity(0.18), radius: 22)
                        .opacity(picked ? 1 : 0)
                }
                .lineLimit(1)
                .scaleEffect(picked ? 1.12 : 1, anchor: .leading)
                .animation(.smooth(duration: 0.26), value: picked)
            }
    }
}

private struct SidebarRowDetail: View {
    let line: String?
    let model: SidebarWheelModel
    let destination: SidebarDestination

    var body: some View {
        let picked = model.isPicked(destination)
        if let line, !line.isEmpty {
            Text(line)
                .font(.caption)
                .foregroundStyle(picked ? .primary : .secondary)
                .lineLimit(picked ? 2 : 1)
        }
    }
}

// The page you are on keeps its block while the wheel turns. The riffle only
// looks, so the row that says where you are must stay marked under the pick.
private struct SidebarRowBackground: View {
    let selected: Bool
    let model: SidebarWheelModel

    var body: some View {
        if selected {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color.primary.opacity(
                    SidebarSelectionMark.opacity(selected: true, engagement: model.engagement)
                ))
        }
    }
}

// MARK: - Sidebar edges and feedback

// The wheel's viewport fades at its top and bottom edges. A row cut by an
// edge then reads as more list, not as a broken one.
private struct SidebarWheelEdgeFade: View {
    static let top: CGFloat = 10
    static let bottom: CGFloat = 28

    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                .frame(height: Self.top)
            Rectangle()
            LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                .frame(height: Self.bottom)
        }
    }
}

// One soft tap as a page loads beside the sidebar. The wheel's own ticks
// mark the rows; this marks the page.
@MainActor
private enum SidebarPageLoadFeedback {
    static func play() {
        let generator = UIImpactFeedbackGenerator(style: .soft)
        generator.impactOccurred(intensity: 0.7)
    }
}

#endif
