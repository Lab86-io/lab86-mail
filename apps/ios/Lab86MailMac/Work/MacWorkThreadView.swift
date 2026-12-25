import AppKit
import SwiftUI
import UniformTypeIdentifiers

// The Albatross thread on the Mac (docs/albatross-thread.md): one
// conversation per Work in the detail column, the plan line in the toolbar,
// and one trailing pane for the page or the details. The model, the blocks,
// the forms, and the composer are the shared ones; this screen adds the
// window: the pane, the toolbar, the keyboard, and the source list that
// gives way when the pane needs the room. Design note:
// docs/research/albatross-thread-macos-design-2026-10-07.md.
struct MacWorkThreadView: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let route: WorkRoute

    @State private var model: WorkThreadModel?
    /// The rows of the "needs you" banner at the top, shown only while the
    /// source list is hidden (its rows show the change otherwise).
    @State private var banner: [ThreadRow] = []
    @State private var bannerTask: Task<Void, Never>?
    /// ⇧⌘U marked the open thread unread: the auto-seen rule waits until
    /// the next thread opens.
    @State private var keepUnread = false
    @State private var draft = ""
    // The thread the view shows now. The view stays when the route changes,
    // so a send that finishes late checks this before it touches the draft.
    @State private var openWorkID: String?
    // False after the view leaves the screen. A send that finishes after
    // that changes only the stored draft.
    @State private var isOnScreen = false
    @State private var pendingFiles: [ComposeAttachment] = []
    @State private var attachRequest: ComposerAttachSource?
    @State private var showsPlan = false
    @State private var showsDetailsPopover = false
    @State private var showsHorizonSheet = false
    @State private var showsArchiveConfirmation = false
    @State private var signInOffer: SignInSaveOffer?
    @State private var atBottom = true
    @State private var announced: String?
    @FocusState private var composerFocused: Bool

    // The pane and the window. The rules read the window, not the column:
    // the column shrinks when the pane opens.
    @State private var paneMode: MacThreadPaneMode = .none
    @State private var pendingPane: MacThreadPaneMode?
    @State private var windowSize: CGSize = .zero
    @State private var hostWindow: NSWindow?
    @State private var collapsedSidebar = false

    // The page: its session, and the sheet of a narrow window.
    @State private var follower = PageSessionFollower()
    @State private var tookOver = false
    @State private var checking = false
    @State private var acting = false
    @State private var pageSheetRun: ThreadRunView?

    /// The banner leaves by itself after this long.
    static let bannerDuration: Duration = .seconds(10)

    // The body is four layers, so the type checker reads each chain on its
    // own: the loaded thread and its tasks, the page and the menu requests,
    // the refresh events and the file importer, then the thread-list hooks
    // (docs/albatross-threads.md).
    var body: some View {
        refreshed
            .onChange(of: draft) { _, next in
                environment.composerDrafts.set(next, files: pendingFiles, for: route.workID)
            }
            .onChange(of: pendingFiles.count) { _, _ in
                environment.composerDrafts.set(draft, files: pendingFiles, for: route.workID)
            }
            // The thread is on screen: new activity is seen at once (T2).
            .onChange(of: environment.threads.row(for: route.workID)?.unread) { _, unread in
                guard unread == true, !keepUnread else { return }
                Task { await environment.threads.markSeen(workID: route.workID, transport: environment.backend) }
            }
            // Another Albatross needs the user while this one is open and the
            // source list is hidden (T3); with the list shown, its row says so.
            .onChange(of: environment.threads.attention?.id) { _, _ in
                guard MacThreadListLayout.showsBanner(sidebarShown: MacRequests.shared.sidebarShown),
                      let attention = environment.threads.attention else { return }
                let rows = attention.rows.filter { $0.workID != route.workID }
                guard !rows.isEmpty else { return }
                showBanner(rows)
            }
            .onAppear {
                isOnScreen = true
                environment.threads.beginFollowing(environment.backend)
            }
            .onChange(of: paneMode, initial: true) { _, mode in
                MacRequests.shared.threadPaneMode = mode
            }
            .onDisappear {
                isOnScreen = false
                environment.threads.endFollowing()
                hideBanner()
                MacRequests.shared.threadPaneMode = .none
                MacRequests.shared.threadDocumentOpen = false
                MacRequests.shared.threadItemsOpen = false
                restoreSidebar()
            }
    }

    /// The page and the requests, with the events that refresh the thread and the file importer.
    private var refreshed: some View {
        withPageAndRequests
            .onChange(of: environment.navigation.workRefreshToken) { _, _ in
                guard let model else { return }
                Task { await model.refresh() }
            }
            .onChange(of: environment.navigation.workRoute?.intent) { _, intent in
                applyIntent(intent)
            }
            .onChange(of: model?.threadState) { previous, next in
                guard let model, let previous, let next else { return }
                announce(previous: previous, next: next, model: model)
            }
            .composerAttachmentSources(request: $attachRequest, files: $pendingFiles)
    }

    /// The thread, its title, its window, and the tasks that load and follow it.
    private var loaded: some View {
        Group {
            if let model {
                content(model)
            } else {
                ProgressView("Loading…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(environment.theme.paperColor)
        .background(MacWindowReader { window in
            hostWindow = window
            windowSize = window?.frame.size ?? .zero
        })
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResizeNotification)) { notification in
            guard let hostWindow, (notification.object as? NSWindow) === hostWindow else { return }
            windowSize = hostWindow.frame.size
        }
        .navigationTitle(model?.title ?? route.title ?? "Albatross")
        .task(id: route.id) {
            // The three newest threads stay warm (T4): a hop back is instant,
            // and the draft comes back with the thread.
            let model = environment.threadModels.model(for: route.workID, title: route.title, environment: environment)
            self.model = model
            openWorkID = route.workID
            model.actions = actions(for: model)
            keepUnread = false
            draft = environment.composerDrafts.draft(for: route.workID)
            pendingFiles = environment.composerDrafts.files(for: route.workID)
            await model.open(intent: route.intent)
            await environment.threads.markSeen(workID: route.workID, transport: environment.backend)
            // Focus goes to the composer unless a form waits (section 2.8).
            if model.pendingQuestion == nil { composerFocused = true }
        }
        .task(id: followKey) {
            guard let model else { return }
            await model.followOpenRun()
        }
        // A reply that runs on the server (T5): wait for it, then read it.
        .task(id: model?.workID) {
            guard let model else { return }
            await model.followServerReply()
        }
        // A turn that ends may have started a run the poll did not see yet.
        .onChange(of: model?.chat.isStreaming ?? false) { wasStreaming, isStreaming in
            guard wasStreaming, !isStreaming, let model else { return }
            Task { await model.turnDidEnd() }
        }
    }

    /// The loaded thread with the page session and the menu and window requests.
    private var withPageAndRequests: some View {
        loaded
            .task(id: model?.pageRun?.id) {
                checking = false
                tookOver = false
                follower = PageSessionFollower()
                guard let model, model.pageRun != nil else { return }
                await follower.follow(workID: route.workID, environment: environment)
            }
            .onChange(of: model?.pageRun?.id) { _, next in
                guard let model else { return }
                pageDidChange(hasPage: next != nil, model: model)
            }
            .onChange(of: windowSize.width) { _, _ in roomDidChange() }
            .onChange(of: MacRequests.shared.sidebarShown) { _, _ in roomDidChange() }
            .onChange(of: MacRequests.shared.threadPaneToken) { _, _ in
                guard let model else { return }
                request(MacRequests.shared.threadPaneTarget, model: model)
            }
            .onChange(of: MacRequests.shared.focusComposerToken) { _, _ in
                composerFocused = true
            }
            .onChange(of: MacRequests.shared.openHorizonToken) { _, _ in
                showsHorizonSheet = true
            }
            // ⇧⌘. "Stop and Redirect…": the run stops at once; the composer
            // waits for the note (T8).
            .onChange(of: MacRequests.shared.redirectToken) { _, _ in
                guard let model, let run = model.openRun else { return }
                Task {
                    await model.armRedirect(run)
                    composerFocused = true
                }
            }
            // ⇧⌘U: the open thread's unread mark flips (T2). A manual unread
            // holds until the next thread opens.
            .onChange(of: MacRequests.shared.toggleUnreadToken) { _, _ in
                guard let row = environment.threads.row(for: route.workID) else { return }
                if row.unread {
                    keepUnread = false
                    Task { await environment.threads.markSeen(workID: route.workID, transport: environment.backend) }
                } else {
                    keepUnread = true
                    Task { await environment.threads.markUnread(workID: route.workID, transport: environment.backend) }
                }
            }
    }

    /// The poll task restarts when a run opens or closes, or a turn streams.
    private var followKey: String {
        guard let model else { return "none" }
        return "\(model.openRun?.id ?? "none")-\(model.chat.isStreaming)"
    }

    // MARK: - Content

    private func content(_ model: WorkThreadModel) -> some View {
        ScrollViewReader { proxy in
            stage(model, proxy: proxy)
            .environment(\.workThread, model)
            // Document mode (D5): the pane gives way, and the View menu
            // learns that a document is open.
            .onChange(of: model.documentOpen) { _, open in
                documentDidChange(open: open, model: model)
            }
            .onChange(of: model.documentSet?.count) { _, _ in
                MacRequests.shared.threadItemsOpen = itemsOpen(model)
            }
            .onChange(of: MacRequests.shared.closeDocumentToken) { _, _ in
                model.closeDocument()
            }
            // "Next Item" and "Previous Item" (docs/albatross-goal-runs.md, G3).
            .onChange(of: MacRequests.shared.itemMoveToken) { _, _ in
                model.selectItem(step: MacRequests.shared.itemMoveStep)
            }
            .toolbar { toolbar(model, proxy: proxy) }
            .inspector(isPresented: paneShown(model)) {
                MacThreadPane(
                    mode: paneMode,
                    detail: model.detail,
                    runs: model.store.runs,
                    pageRun: model.pageRun,
                    session: follower.session,
                    followed: follower.followed,
                    tookOver: tookOver,
                    checking: checking,
                    busy: acting || model.store.busy,
                    onTakeOver: { Task { await takeOver(model) } },
                    onDone: { Task { await done(model) } },
                    onEnlarge: { pageSheetRun = model.pageRun },
                    onClose: { apply(.none, model: model) },
                    onReload: { await model.refresh() },
                    onArtifact: { artifact in Task { await openArtifact(artifact, model: model) } }
                )
                .inspectorColumnWidth(
                    min: MacThreadLayout.paneMinWidth,
                    ideal: paneWidth,
                    max: MacThreadLayout.paneMaxWidth
                )
            }
            .sheet(item: $pageSheetRun) { run in
                PageSheet(
                    workID: route.workID,
                    run: run,
                    busy: model.store.busy,
                    onTakeOver: { view in
                        await model.stop(view)
                        return model.store.notice == nil
                    },
                    onDone: { view in await model.resume(view) }
                )
                // A web view has no size of its own; the sheet names one that
                // fits the window.
                .macSheet(.liveBrowser(fitting: windowSize))
            }
            .sheet(isPresented: $showsHorizonSheet) {
                HorizonSheet(title: model.title, initial: model.detail?.work.horizon) { horizon in
                    let ok = await WorkHorizonWriter.set(horizon, for: route.workID, environment: environment)
                    if ok {
                        model.setHorizon(horizon)
                        if horizon?.isDormant(at: .now) == true { environment.navigation.workRoute = nil }
                    }
                    return ok
                }
            }
            .confirmationDialog("Archive this Albatross?", isPresented: $showsArchiveConfirmation, titleVisibility: .visible) {
                Button("Archive", role: .destructive) {
                    Task { await leave(model, state: "archived") }
                }
            } message: {
                Text("An archived Albatross leaves its Area. It stays in history.")
            }
            // "Save a sign-in" on a sign-in handoff (V13): the add sheet with
            // the site filled in. A save marks the run, so its block reads
            // "Saved. Press Continue, and Albatross signs in."
            .sheet(item: $signInOffer) { offer in
                SecureItemEditorView(target: .newSignIn(site: offer.site, label: nil), siteSource: .run) { item in
                    if item != nil { model.markSignInSaved(offer.run) }
                }
                .macFormSheet()
            }
            // The identity check of an allow (V6) presents from the thread,
            // the view on top when "Allow once" or "Always on {site}" is pressed.
            .identityCheckSheet(model.identity)
        }
    }

    /// The transcript alone, or document mode: the document in the center
    /// and the transcript in a column on the right under the "your part"
    /// card (docs/albatross-document-handoff.md, D5).
    @ViewBuilder private func stage(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some View {
        if let set = model.documentSet {
            MacDocumentSplit(
                set: set,
                selection: Binding(get: { set.selectedID }, set: { model.selectItem(id: $0) }),
                reloadToken: model.documentReloadToken,
                columnWidth: documentColumnWidth,
                showsList: MacDocumentModeLayout.showsList(
                    itemCount: set.count,
                    windowWidth: windowSize.width,
                    sidebarShown: MacRequests.shared.sidebarShown
                ),
                onClose: { model.closeDocument() },
                onOpenWeb: { if let url = model.webURL { openURL(url) } },
                onEditDraft: { id, accountID in
                    Task { _ = await StepRunActions.open(.openDraft(id: id, accountID: accountID), environment: environment, openURL: openURL) }
                }
            ) {
                documentColumn(model, proxy: proxy)
            }
        } else {
            transcript(model, proxy: proxy)
        }
    }

    /// The thread column of document mode. No card when no handoff waits
    /// on the document (the user opened an older artifact).
    private func documentColumn(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some View {
        VStack(spacing: 0) {
            if let yourPart = MacDocumentMode.yourPart(of: model.documentHandoff) {
                MacDocumentYourPartCard(
                    stepLabel: MacDocumentMode.stepLabel(detail: model.detail, run: model.documentHandoff),
                    yourPart: yourPart,
                    busy: model.isMarkingDone,
                    notice: model.stepNotice,
                    onDone: { Task { await model.finishDocument() } },
                    onBack: { model.closeDocument() }
                )
                Divider()
            }
            transcript(model, proxy: proxy)
        }
    }

    /// The transcript with the jump pill, the composer, and the banner.
    private func transcript(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some View {
        transcriptScroll(model, proxy: proxy)
            .overlay(alignment: .bottomTrailing) {
                if let pill = ThreadJumpPill.text(
                    atBottom: atBottom,
                    pendingFormOffscreen: (model.pendingQuestion != nil || model.pendingAllow != nil) && !atBottom
                ) {
                    ThreadJumpControl(text: pill) {
                        guard let last = model.newestItemID else { return }
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
                            proxy.scrollTo(last, anchor: .bottom)
                        }
                    }
                    .padding(.trailing, 20)
                    .padding(.bottom, 12)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.chat.holdCards.isEmpty {
                    composer(model)
                } else {
                    holdLanding(model)
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if !banner.isEmpty {
                    NeedsYouBanner(
                        rows: banner,
                        onOpen: { row in openFromBanner(row) },
                        onDismiss: { hideBanner() }
                    )
                    .frame(maxWidth: MacThreadLayout.readingMeasure + 40)
                    .frame(maxWidth: .infinity)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                }
            }
    }

    private func transcriptScroll(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some View {
        // Computed once for the list (C7): the timeline merge and the
        // streaming flags do not run again for each row.
        let items = model.items
        let streaming = model.chat.isStreaming
        let lastID = model.chat.messages.last?.id
        let latestReplyID = model.chat.latestReplyID
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                ForEach(items) { item in
                    itemView(item, model: model, streaming: streaming, lastID: lastID, latestReplyID: latestReplyID)
                        .id(item.id)
                }
                chatFooter(model)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            // The transcript keeps a reading measure; the column may be wider.
            .frame(maxWidth: MacThreadLayout.readingMeasure + 40)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - 80
        } action: { _, isAtBottom in
            atBottom = isAtBottom
        }
        .onChange(of: items.count) { _, _ in
            guard atBottom, let last = items.last?.id else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                proxy.scrollTo(last, anchor: .bottom)
            }
        }
    }

    @ViewBuilder private func itemView(
        _ item: ThreadItem,
        model: WorkThreadModel,
        streaming: Bool,
        lastID: String?,
        latestReplyID: String?
    ) -> some View {
        switch item {
        case .outcome:
            // In document mode the "Your part" card names the step; the
            // plan stays in Details, as on the web.
            if !model.documentOpen {
                OutcomeBlockView(
                    detail: model.detail,
                    routeTitle: route.title,
                    threadState: model.threadState,
                    runs: model.store.runs,
                    busy: model.store.busy || model.isMarkingDone,
                    onHandle: { step in Task { await model.handle(step: step) } },
                    onHandleGoal: { Task { await model.handleGoal() } },
                    onOpenPlan: { showsPlan = true },
                    onOpenDetails: { request(.details, model: model) }
                )
                .padding(.bottom, 4)
            }
        case .earlierDivider:
            HStack(spacing: 10) {
                Rectangle().fill(environment.theme.hairlineColor).frame(height: 1)
                Text(WorkThreadView.earlierDivider)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize()
                Rectangle().fill(environment.theme.hairlineColor).frame(height: 1)
            }
            .accessibilityElement(children: .combine)
        case .message(let message):
            AssistantMessageRow(
                model: model.chat,
                message: message,
                isStreamingReply: streaming && message.id == lastID,
                isLatestReply: message.id == latestReplyID
            )
        case .run(let view, let continues):
            RunBlockView(
                view: view,
                step: model.step(for: view.run),
                continues: continues,
                ownsWaitingShortcut: model.ownsWaitingShortcut(view),
                hasContinuation: model.hasContinuation(view),
                isNewest: model.store.newestRun?.id == view.id,
                busy: model.store.busy || model.isMarkingDone,
                pageShown: pageShown(view, model: model),
                questionState: model.questionState(for: view),
                allowState: model.allowState(for: view),
                signInSaved: model.signInSaved(for: view),
                identityWindowOpen: model.identityWindowOpen,
                actions: model.actions
            )
        }
    }

    /// The hold receipts and the chat errors, under the newest item.
    @ViewBuilder private func chatFooter(_ model: WorkThreadModel) -> some View {
        // The plan's open questions, so "Needs your answer" points at something.
        WorkQuestionsView(model: model)
        // A reply runs on the server (T5): one quiet row until it lands.
        if model.replyInProgress {
            HStack(spacing: 8) {
                RevealDot()
                Text(RunBlockCopy.replyInProgress)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
        ForEach(model.chat.receipts) { receipt in
            HoldReceiptRow(
                model: receipt,
                isUndoing: model.chat.isUndoingHold,
                onOpen: { environment.navigation.openWork(id: receipt.id, title: receipt.title) },
                onUndo: model.chat.canUndoHold(receipt) ? { undoHold(receipt, model: model) } : nil
            )
        }
        if let holdError = model.chat.holdError {
            Text(holdError).font(.footnote).foregroundStyle(.red)
        }
        if let notice = model.store.notice {
            Text(notice).font(.footnote).foregroundStyle(.red)
        }
        // A refused "Mark step done". In document mode the card shows it.
        if let notice = model.stepNotice, !model.documentOpen {
            Text(notice).font(.footnote).foregroundStyle(.red)
        }
        if let error = model.detailError, model.detail == nil {
            Text(error).font(.footnote).foregroundStyle(.red)
        }
        if model.chat.errorMessage != nil || model.chat.canContinue {
            VStack(alignment: .leading, spacing: 8) {
                if let error = model.chat.errorMessage {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                HStack {
                    if model.chat.canRetry {
                        Button("Retry", action: model.chat.retryLastTurn).buttonStyle(.bordered)
                    }
                    if model.chat.canContinue {
                        Button("Continue", action: model.chat.continueResponse).buttonStyle(.bordered)
                    }
                }
            }
        }
    }

    // MARK: - The toolbar

    @ToolbarContentBuilder private func toolbar(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some ToolbarContent {
        MacThreadToolbar(
            planLine: model.planLine,
            planAvailable: model.detail != nil,
            showsPlan: $showsPlan,
            paneMode: paneMode,
            pageAvailable: pageCandidate(model) != nil,
            pageDot: pageDot(model),
            showsDetailsPopover: $showsDetailsPopover,
            busy: model.store.busy,
            isPaused: model.detail?.work.workState == "paused",
            onTogglePage: { request(.page, model: model) },
            onToggleDetails: { request(.details, model: model) },
            onSplit: {
                draft = WorkThreadView.splitPrompt
                composerFocused = true
            },
            onPutDown: { Task { _ = await model.setWorkState("paused") } },
            onPickUp: { Task { _ = await model.setWorkState("active") } },
            onHorizon: { showsHorizonSheet = true },
            // After "Mark done" the next Albatross that needs the user
            // opens (lead decision 4).
            onMarkDone: { Task { await leave(model, state: "done") } },
            onArchive: { showsArchiveConfirmation = true },
            planPopover: { planPopover(model, proxy: proxy) },
            detailsPopover: { detailsPopover(model) }
        )
    }

    /// The plan at a glance (S3): the shared list in a popover under the
    /// plan line. A click on a step scrolls the thread to its newest run.
    @ViewBuilder private func planPopover(_ model: WorkThreadModel, proxy: ScrollViewProxy) -> some View {
        if model.isGoalWork {
            // A goal Work keeps a checklist, not a plan (docs/albatross-goal-runs.md, G1).
            ChecklistBody(items: model.checklist)
                .frame(width: MacThreadLayout.popoverWidth)
        } else if let detail = model.detail {
            PlanListView(
                detail: detail,
                runs: model.store.runs,
                threadState: model.threadState,
                busy: model.store.busy,
                onHandle: { step in
                    showsPlan = false
                    Task { await model.handle(step: step) }
                },
                onSelect: { step in
                    showsPlan = false
                    scroll(to: step, model: model, proxy: proxy)
                },
                onOpenSite: { openURL($0) }
            )
            .frame(width: MacThreadLayout.popoverWidth)
        } else {
            Text(OutcomeBlockView.planningLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(20)
                .frame(width: MacThreadLayout.popoverWidth)
        }
    }

    /// The details of a narrow window: the shared body in a popover.
    @ViewBuilder private func detailsPopover(_ model: WorkThreadModel) -> some View {
        if let detail = model.detail {
            ScrollView {
                WorkDetailsBody(
                    detail: detail,
                    runs: model.store.runs,
                    onReload: { await model.refresh() },
                    onArtifact: { artifact in Task { await openArtifact(artifact, model: model) } }
                )
            }
            .frame(width: MacThreadLayout.popoverWidth, height: MacThreadLayout.popoverMaxHeight)
        } else {
            Text(MacThreadPaneCopy.noDetails)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(20)
                .frame(width: MacThreadLayout.popoverWidth)
        }
    }

    private func scroll(to step: WorkDetail.ExecutionStep, model: WorkThreadModel, proxy: ScrollViewProxy) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
            if let target = model.store.runs.last(where: { $0.run.stepKey == step.id }) {
                proxy.scrollTo("run:\(target.id)", anchor: .top)
            } else {
                proxy.scrollTo(ThreadItem.outcome.id, anchor: .top)
            }
        }
    }

    // MARK: - The pane

    /// The room for the pane. The document takes the column while it is
    /// open: a page is a sheet, and the details a popover.
    private var room: MacThreadLayout.Room {
        guard model?.documentOpen != true else { return .none }
        return MacThreadLayout.room(windowWidth: windowSize.width, sidebarShown: MacRequests.shared.sidebarShown)
    }

    private var paneWidth: CGFloat {
        MacThreadLayout.paneWidth(for: detailWidth)
    }

    private var detailWidth: CGFloat {
        MacThreadLayout.detailWidth(windowWidth: windowSize.width, sidebarShown: MacRequests.shared.sidebarShown)
    }

    // MARK: - Document mode

    private var documentColumnWidth: CGFloat {
        MacThreadLayout.documentColumnWidth(for: detailWidth)
    }

    /// A document opened or closed (docs/albatross-document-handoff.md, D5).
    /// The pane gives way, and the source list when the window needs it.
    /// "Next Item" and "Previous Item" work when an open document has more than one item.
    private func itemsOpen(_ model: WorkThreadModel) -> Bool {
        model.documentOpen && (model.documentSet?.showsSwitcher ?? false)
    }

    private func documentDidChange(open: Bool, model: WorkThreadModel) {
        MacRequests.shared.threadDocumentOpen = open
        MacRequests.shared.threadItemsOpen = itemsOpen(model)
        if open {
            if paneMode != .none { apply(.none, model: model) }
            let room = MacThreadLayout.documentRoom(windowWidth: windowSize.width, sidebarShown: MacRequests.shared.sidebarShown)
            if room == .collapseSidebarFirst { collapseSidebar() }
        } else {
            restoreSidebar()
        }
    }

    /// A document handoff's primary button, a package row, or a click on an
    /// artifact: the item opens inside the thread, not in Files, with the
    /// other items of its package (docs/albatross-goal-runs.md, G3).
    private func openContent(_ content: DocumentModeItem.Content, title: String?, model: WorkThreadModel) {
        showsPlan = false
        showsDetailsPopover = false
        model.openItem(content, title: title)
    }

    private func paneShown(_ model: WorkThreadModel) -> Binding<Bool> {
        Binding(
            get: { paneMode != .none },
            set: { shown in if !shown { apply(.none, model: model) } }
        )
    }

    /// The run whose page the pane shows: the one on screen, else the newest
    /// run with a page.
    private func pageCandidate(_ model: WorkThreadModel) -> ThreadRunView? {
        model.pageRun ?? model.store.runs.last(where: { WorkThreadModel.hasPage($0.run) })
    }

    private func pageShown(_ view: ThreadRunView, model: WorkThreadModel) -> Bool {
        model.pageRun?.id == view.id && (paneMode == .page || pageSheetRun != nil)
    }

    /// The dot at the page glyph: a live page that is not on screen.
    private func pageDot(_ model: WorkThreadModel) -> Color? {
        guard model.pageRun != nil, paneMode != .page, pageSheetRun == nil else { return nil }
        return follower.session?.agentHasPage == true ? environment.theme.accent2Color : environment.theme.accentColor
    }

    /// A toolbar toggle or a View menu item. The same pane again closes it.
    private func request(_ target: MacThreadPaneMode, model: WorkThreadModel) {
        guard target != .none else { return }
        if paneMode == target {
            apply(.none, model: model)
            return
        }
        switch target {
        case .page:
            if pageSheetRun != nil {
                pageSheetRun = nil
                model.pageRun = nil
                return
            }
            guard pageCandidate(model) != nil else { return }
        case .details:
            if showsDetailsPopover {
                showsDetailsPopover = false
                return
            }
        case .none:
            return
        }
        pendingPane = target
        settle(model: model)
    }

    /// The page row, or a page handoff's primary button (decision 13).
    private func showPage(_ view: ThreadRunView, model: WorkThreadModel) {
        let changed = model.pageRun?.id != view.id
        model.pageRun = view
        // A new page opens through the change handler. The same page again
        // (the pane closed by hand, or the details on top) needs the request.
        if !changed {
            pendingPane = .page
            settle(model: model)
        }
    }

    /// A page appeared or went away (the model's auto-open, a handoff, a
    /// continuation, or "Hide the page").
    private func pageDidChange(hasPage: Bool, model: WorkThreadModel) {
        if hasPage {
            pendingPane = .page
            settle(model: model)
        } else {
            pageSheetRun = nil
            if paneMode == .page { apply(.none, model: model) }
        }
    }

    /// The window changed size, or the source list came or went.
    private func roomDidChange() {
        guard let model, windowSize.width > 0 else { return }
        if paneMode != .none, room != .pane {
            apply(.none, model: model)
        }
        settle(model: model)
    }

    /// Settles a pane request against the room the window has now: the
    /// pane, the source list first, or the narrow surfaces.
    private func settle(model: WorkThreadModel) {
        guard let target = pendingPane, windowSize.width > 0 else { return }
        switch room {
        case .pane:
            pendingPane = nil
            apply(target, model: model)
        case .collapseSidebarFirst:
            collapseSidebar()
        case .none:
            pendingPane = nil
            switch target {
            case .page:
                if model.pageRun == nil { model.pageRun = pageCandidate(model) }
                pageSheetRun = model.pageRun
            case .details:
                showsDetailsPopover = true
            case .none:
                break
            }
        }
    }

    private func apply(_ next: MacThreadPaneMode, model: WorkThreadModel) {
        if next == .page, model.pageRun == nil {
            model.pageRun = pageCandidate(model)
        }
        if next == .none {
            if paneMode == .page { model.pageRun = nil }
            // The source list stays away while a document has the column.
            if !model.documentOpen { restoreSidebar() }
        }
        guard next != paneMode else { return }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
            paneMode = next
        }
    }

    private func collapseSidebar() {
        guard MacRequests.shared.sidebarShown, !collapsedSidebar else { return }
        collapsedSidebar = true
        MacRequests.shared.requestSidebar(visible: false)
    }

    private func restoreSidebar() {
        guard collapsedSidebar else { return }
        collapsedSidebar = false
        MacRequests.shared.requestSidebar(visible: true)
    }

    // MARK: - The page

    private func takeOver(_ model: WorkThreadModel) async {
        guard let run = model.pageRun else { return }
        acting = true
        defer { acting = false }
        await model.stop(run)
        if model.store.notice == nil { tookOver = true }
    }

    private func done(_ model: WorkThreadModel) async {
        guard let run = model.pageRun else { return }
        acting = true
        checking = true
        defer { acting = false }
        // A refused "Continue" leaves the run id as it was: clear "checking" here.
        if !(await model.resume(run)) { checking = false }
        tookOver = false
    }

    // MARK: - The composer

    private func composer(_ model: WorkThreadModel) -> some View {
        AssistantComposer(
            model: model.chat,
            draft: $draft,
            pendingFiles: $pendingFiles,
            focus: $composerFocused,
            placeholder: model.composerPlaceholder,
            hidesContextChip: true,
            routeLine: model.runRouteLine,
            armed: model.redirectArmed == nil ? nil : ComposerArmedNotice(
                text: RunBlockCopy.redirectStripLine(hasFiles: !pendingFiles.isEmpty),
                onCancel: { model.disarmRedirect() }
            ),
            // A redirect note is text only: an attached file holds the send.
            sendDisabled: model.sendsAreHeld || (model.redirectArmed != nil && !pendingFiles.isEmpty),
            onSubmit: { submitDraft(model) },
            onAttach: { attachRequest = $0 }
        )
        .frame(maxWidth: MacThreadLayout.readingMeasure + 40)
        .frame(maxWidth: .infinity)
    }

    /// The cards stand where the composer was, then travel to the Work rail.
    private func holdLanding(_ model: WorkThreadModel) -> some View {
        VStack(spacing: 6) {
            ForEach(Array(model.chat.holdCards.enumerated()), id: \.element.id) { index, card in
                HoldCard(model: card, phase: model.chat.holdPhase, isWorking: model.chat.isHolding)
                    .animation(
                        .easeIn(duration: HoldPhase.travelDuration).delay(Double(index) * 0.06),
                        value: model.chat.holdPhase
                    )
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private var canSend: Bool {
        (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingFiles.isEmpty)
            && model?.chat.isUploading == false
    }

    /// Return follows the chip. Run sends to the run that works. Ask sends
    /// to Albatross. Hold makes new Work and produces no reply.
    private func submitDraft(_ model: WorkThreadModel) {
        guard canSend, !model.chat.isStreaming, !model.chat.isHolding, !model.sendsAreHeld else { return }
        // "Stop and redirect" waits for this message: the stopped run goes
        // on with it (T8).
        if model.redirectArmed != nil {
            // A run takes text only; the file and the text stay in the field.
            guard pendingFiles.isEmpty else { return }
            let text = draft
            clearDraft()
            Task {
                // The run did not continue: the text comes back to the field.
                let continued = await model.sendRedirect(text)
                if !continued, draft.isEmpty { draft = text }
            }
            return
        }
        // A note to the run that works, straight to the run (T7).
        if model.chat.route == .run, pendingFiles.isEmpty {
            let text = draft
            clearDraft()
            Task { await model.steer(text) }
            return
        }
        if model.chat.route == .hold {
            // New Work takes words only. The files never go to Ask instead.
            guard pendingFiles.isEmpty else {
                model.chat.refuseHoldWithFiles()
                return
            }
            let text = draft
            clearDraft()
            Task {
                guard await !model.chat.hold(text) else { return }
                // Nothing was made, so the words come back.
                draft = HoldUndo.restoredDraft(current: draft, held: text)
                model.chat.presetRoute(.hold)
            }
            return
        }
        model.chat.clearHoldError()
        // The draft and the files leave once the turn has started; a failed
        // upload keeps both, so the send control is the retry (C10).
        let text = draft
        let files = pendingFiles
        guard !files.isEmpty else {
            model.send(text, attachments: [])
            clearDraft()
            model.chat.clearRoute()
            return
        }
        let sendingWorkID = route.workID
        Task {
            guard await model.chat.sendDraft(text, attachments: files) else { return }
            model.chat.clearRoute()
            // Only what went out leaves the draft. Edits made during the
            // upload stay: changed text, and files added after the send (a
            // photo import ends late). The stored draft changes first: another
            // thread can be open now, or this view can be gone.
            environment.composerDrafts.remove(sent: text, files: files, for: sendingWorkID)
            guard isOnScreen, openWorkID == sendingWorkID else { return }
            let sentIDs = Set(files.map(\.id))
            if draft == text { draft = "" }
            pendingFiles.removeAll { sentIDs.contains($0.id) }
        }
    }

    private func clearDraft() {
        draft = ""
        pendingFiles = []
        environment.composerDrafts.clear(for: route.workID)
    }

    // MARK: - The banner and the hop

    private func showBanner(_ rows: [ThreadRow]) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { banner = rows }
        PlatformAccessibility.announce(NeedsYouBannerCopy.announcement(rows))
        bannerTask?.cancel()
        bannerTask = Task {
            do { try await Task.sleep(for: Self.bannerDuration) } catch { return }
            hideBanner()
        }
    }

    private func hideBanner() {
        bannerTask?.cancel()
        bannerTask = nil
        guard !banner.isEmpty else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { banner = [] }
    }

    /// "Open" goes to that thread. "Show" goes to the Albatrosses page on
    /// "Needs you".
    private func openFromBanner(_ row: ThreadRow?) {
        hideBanner()
        if let row {
            environment.navigation.openWork(id: row.workID, title: row.title)
        } else {
            environment.navigation.pendingWorkFilter = .needsYou
            environment.navigation.workRoute = nil
        }
    }

    /// "Mark done" and "Archive": the thread leaves the list, and the next
    /// Albatross that needs the user opens, else the next row, else the
    /// Albatrosses page (lead decision 4).
    private func leave(_ model: WorkThreadModel, state: String) async {
        let rows = MacThreadListLayout.rows(
            items: environment.store.allWork,
            live: environment.threads.rows,
            filter: MacRequests.shared.threadFilter,
            now: .now
        )
        guard await model.setWorkState(state) else { return }
        if let next = MacThreadListLayout.afterLeaving(route.workID, in: rows) {
            environment.navigation.openWork(id: next.id, title: next.title)
        } else {
            environment.navigation.workRoute = nil
        }
        await environment.threads.load(environment.backend)
    }

    private func undoHold(_ receipt: HoldCardModel, model: WorkThreadModel) {
        Task {
            guard let text = await model.chat.undoHold(receipt) else { return }
            draft = HoldUndo.restoredDraft(current: draft, held: text)
            model.chat.presetRoute(.ask)
            composerFocused = true
        }
    }

    // MARK: - Run actions

    private func actions(for model: WorkThreadModel) -> RunBlockActions {
        var actions = RunBlockActions()
        actions.stop = { view in Task { await model.stop(view) } }
        actions.resume = { view in Task { await model.resume(view) } }
        actions.dismiss = { view in Task { await model.dismiss(view) } }
        actions.tryAgain = { view in Task { await model.tryAgain(view) } }
        actions.primary = { view, behaviour in Task { await performNext(behaviour, view: view, model: model) } }
        // "Mark step done" (D2, D3): the user's word checks the step, and
        // Albatross continues.
        actions.markDone = { view in Task { await model.markStepDone(view) } }
        actions.artifact = { artifact in Task { await openArtifact(artifact, model: model) } }
        // A package row and a source capsule (docs/albatross-goal-runs.md, G2 to G4).
        actions.openItem = { view, item in
            Task {
                await ThreadItemOpening.open(item, in: view, environment: environment, openURL: openURL) { content, title in
                    openContent(content, title: title, model: model)
                }
            }
        }
        actions.openSource = { source in
            Task {
                await ThreadItemOpening.open(source, environment: environment, openURL: openURL) { content, title in
                    openContent(content, title: title, model: model)
                }
            }
        }
        actions.showPage = { view in showPage(view, model: model) }
        actions.hidePage = { view in if model.pageRun?.id == view.id { model.pageRun = nil } }
        actions.answer = { question, answer, _ in Task { await model.answer(question, form: answer) } }
        // An allow (V6): the model runs the identity check and the request;
        // the sheet is mounted on this screen.
        actions.allow = { view, request, scope in Task { await model.allow(view, request: request, scope: scope) } }
        actions.openWeb = { _ in if let url = model.webURL { openURL(url) } }
        actions.saveSignIn = { view, offer in signInOffer = SignInSaveOffer(run: view, site: offer.site) }
        // The run stops at once; the composer waits for the note (T8).
        actions.redirect = { view in
            Task {
                await model.armRedirect(view)
                composerFocused = true
            }
        }
        return actions
    }

    /// The primary button of a handoff, as the contract's next-action table
    /// says. The page and the step check live here; the rest is shared with
    /// the Brief list.
    private func performNext(_ behaviour: StepRunNextBehaviour, view: ThreadRunView, model: WorkThreadModel) async {
        switch behaviour {
        case .openBrowser:
            showPage(view, model: model)
        case .markStepDone:
            // The user's word checks the step, and Albatross continues (D3).
            await model.markStepDone(view)
        case .resume:
            await model.resume(view)
        case .showQuestion, .showArtifacts, .allowSecure, .none:
            break
        case .openDocument(let id, let url):
            // The document opens inside the thread, not in Files (D5). An id
            // with no link takes the link of the run's own file.
            if let target = DocumentTarget.resolve(url: url, id: id, artifacts: view.run.artifacts) {
                openContent(.document(target), title: nil, model: model)
            } else {
                _ = await StepRunActions.open(behaviour, environment: environment, openURL: openURL)
            }
        case .openDraft, .openApproval, .openURL:
            _ = await StepRunActions.open(behaviour, environment: environment, openURL: openURL)
        }
    }

    private func openArtifact(_ artifact: StepRunView.Artifact, model: WorkThreadModel) async {
        await ThreadItemOpening.open(artifact, environment: environment, openURL: openURL) { content, title in
            openContent(content, title: title, model: model)
        }
    }

    private func applyIntent(_ intent: WorkRoute.Intent?) {
        guard let model, let intent else { return }
        switch intent {
        case .openPage:
            if let candidate = model.store.runs.last(where: { WorkThreadModel.hasPage($0.run) }) {
                showPage(candidate, model: model)
            }
        case .focusComposer:
            composerFocused = true
        }
    }

    /// One announcement for each state change, never for each log line.
    private func announce(previous: ThreadState, next: ThreadState, model: WorkThreadModel) {
        guard previous != next else { return }
        let line: String?
        switch next {
        case .running: line = "Albatross started on \(model.currentStep?.title ?? (model.isGoalWork ? "the goal" : "the step"))."
        case .yourTurn: line = "Your turn: \(model.store.newestRun?.run.next?.detail ?? model.currentStep?.title ?? "the step")."
        case .needsAnswer:
            let allowTitle = model.pendingAllow?.run.next?.allow.map(SecureAllowCopy.title)
            line = "Albatross asks: \(model.pendingQuestion?.resolvedForm.title ?? allowTitle ?? "one question")."
        case .readyForYou: line = "Ready for you: \(model.store.newestRun?.run.summary ?? model.currentStep?.title ?? "the step")."
        case .done: line = "Done."
        case .planning, .ready, .putDown: line = nil
        }
        guard let line, line != announced else { return }
        announced = line
        PlatformAccessibility.announce(line)
    }
}

/// Hands the hosting window to the thread, so the pane rules can read the
/// window size. The column is the wrong measure: it shrinks when the pane
/// opens.
private struct MacWindowReader: NSViewRepresentable {
    let onWindow: @MainActor (NSWindow?) -> Void

    func makeNSView(context: Context) -> MacWindowProbe {
        let probe = MacWindowProbe()
        probe.onWindow = onWindow
        return probe
    }

    func updateNSView(_ nsView: MacWindowProbe, context: Context) {
        nsView.onWindow = onWindow
    }
}

final class MacWindowProbe: NSView {
    var onWindow: (@MainActor (NSWindow?) -> Void)?

    // A background view: it draws nothing and takes no clicks.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let onWindow else { return }
        let window = self.window
        // After the layout pass, so the state change lands on the next frame.
        Task { @MainActor in
            onWindow(window)
        }
    }
}
