import Kingfisher
import SwiftUI

// Open to mail. Keep the brief one switch away and retain the inbox state
// while reading it. A new Area gets a new page and a fresh selection.
struct AreaDetailView: View {
    let route: AreaRoute

    var body: some View {
        AreaDetailPage(route: route)
            .id(route.areaID)
    }
}

enum AreaSurface: String, CaseIterable, Identifiable {
    case inbox, brief
    static let initial: Self = .inbox
    var id: String { rawValue }
    var title: String { self == .inbox ? "Inbox" : "Brief" }
}

enum AreaInboxFilter: String, CaseIterable {
    case all = "All"
    case unread = "Unread"
    case needsReply = "Needs reply"
    case starred = "Starred"

    func matches(_ row: AreaDetail.MailRow, search: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query.isEmpty || [row.sender, row.subject, row.snippet].contains(where: {
            $0.localizedCaseInsensitiveContains(query)
        }) else { return false }
        switch self {
        case .all: return true
        case .unread: return row.unread
        case .needsReply: return row.needsReply == true
        case .starred: return row.starred == true
        }
    }
}

struct AreaDetailPage: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    let route: AreaRoute

    @State private var detail: AreaDetail?
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var isUnavailable = false
    @State private var surface = AreaSurface.initial
    @State private var search = ""
    @State private var filter = AreaInboxFilter.all
    @State private var moreRows: [AreaDetail.MailRow] = []
    @State private var nextCursor: String?
    @State private var reachedEnd = false
    @State private var paging = false
    @State private var pageError = false
    @State private var pageGeneration = 0
    @State private var hiddenMail: [String: Date] = [:]
    @Environment(\.scenePhase) private var scenePhase
    @State private var followUps: MailFollowUps?
    @State private var watchTarget: ReplyWatchTarget?
    @State private var followUpGeneration = 0
    @State private var changingWatch = false
    @State private var followUpError: String?
    @State private var outsideWatchID: String?
    @State private var showsImagePrompt = false
    @State private var imageURLDraft = ""
    @State private var showsManagement = false
    @State private var investigation: SelectedMailRequest?
    @State private var investigationAttempts = AgentWorkRequest()
    @State private var inboxSelection: Set<String> = []
    @State private var inboxEditMode: EditMode = .inactive
    @State private var artifactReview: ArtifactReviewRequest?
    @State private var hasLoadedAreaMasthead = false

    var body: some View {
        @Bindable var navigation = environment.navigation
        Group {
            if isUnavailable {
                unavailableState
            } else if let detail {
                loadedBody(detail)
            } else if let loadError {
                errorState(loadError)
            } else {
                ProgressView("Loading \(route.name ?? "area")…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationDestination(item: $navigation.workRoute) { route in
            #if os(macOS)
            MacWorkThreadView(route: route)
            #else
            WorkThreadView(route: route)
            #endif
        }
        .navigationDestination(item: $navigation.eventRoute) { route in
            EventDetailView(route: route)
        }
        .navigationDestination(item: $navigation.threadRoute) { route in
            ThreadView(
                route: route,
                summary: environment.store.threads.first {
                    $0.id == route.threadID && $0.accountID == route.accountID
                },
                areaID: self.route.areaID
            )
        }
        .navigationTitle(detail?.identity.name ?? route.name ?? "Area")
        .navigationBarTitleDisplayMode(.inline)
        // The area is a full-screen document: no navigation bar at all. The
        // shell's source list and the area's own controls float as glass over
        // the page; pushed destinations keep their normal bars.
        .toolbar(.hidden, for: .navigationBar)
        .overlay(alignment: .top) { floatingControls }
        .alert("Area picture", isPresented: $showsImagePrompt) {
            TextField("Image address (https://…)", text: $imageURLDraft)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Save") {
                let url = imageURLDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                Task {
                    if await environment.store.setAreaImage(areaID: route.areaID, imageURL: url) {
                        await load(initial: false)
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Shown as this area’s brief masthead here and its icon on desktop. Paste an image address; leave empty to remove.")
        }
        .task(id: route.id) { await load(initial: true) }
        .task(id: isBriefGenerating) { await pollBriefWhileGenerating() }
        .onChange(of: environment.store.areaRefreshStates[route.areaID]?.phase) { _, phase in
            if phase == .done { Task { await load(initial: false) } }
        }
        .sheet(item: $investigation) { request in
            SelectedMailInvestigation(request: request, attempt: $investigationAttempts)
        }
        .sheet(item: $watchTarget) { target in
            ReplyWatchSheet(target: target) { saved in
                outsideWatchID = saved.outsideArea ? saved.workID : nil
            }
        }
        .sheet(isPresented: $showsManagement) {
            if let detail {
                AreaManagementView(detail: detail) {
                    showsManagement = false
                    Task { await load(initial: false) }
                } onArchive: {
                    showsManagement = false
                    environment.navigation.areaRoute = nil
                }
            }
        }
        .sheet(item: $artifactReview) { request in
            ArtifactActionReviewSheet(request: request) {
                await load(initial: false)
            }
        }
    }

    private func refreshBrief() async {
        _ = await environment.store.queueAreaBriefRefresh(areaID: route.areaID)
    }

    private var isBriefGenerating: Bool {
        AreaBriefPolling.shouldPoll(status: detail?.livingBrief?.status)
    }

    /// A generating brief shows its placeholder bars until the page reads
    /// again (W3). While the server says "generating", read every few
    /// seconds; the task ends when the status changes or the page leaves.
    private func pollBriefWhileGenerating() async {
        guard isBriefGenerating else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: AreaBriefPolling.interval) } catch { return }
            await load(initial: false)
            if !isBriefGenerating { return }
        }
    }

    // MARK: - Loaded

    @ViewBuilder
    private func loadedBody(_ detail: AreaDetail) -> some View {
        #if os(macOS)
        HSplitView {
            VStack(spacing: 0) {
                areaInboxHeader(detail)
                Divider()
                inboxSurface(detail)
            }
            .frame(minWidth: 360, idealWidth: 620, maxWidth: .infinity)

            VStack(spacing: 0) {
                areaBriefHeader(detail)
                Divider()
                briefSurface(detail)
            }
            .frame(minWidth: 300, idealWidth: 380, maxWidth: 520)
        }
        .background(environment.theme.paperColor)
        .accessibilityElement(children: .contain)
        #else
        // iPhone keeps the compact Brief | Inbox switch and its existing
        // navigation behavior.
        Group {
            switch surface {
            case .brief:
                briefSurface(detail)
            case .inbox:
                inboxSurface(detail)
            }
        }
        .background(environment.theme.paperColor)
        #endif
    }

    #if os(macOS)
    private func areaBriefHeader(_ detail: AreaDetail) -> some View {
        HStack(spacing: 10) {
            Label("Brief", systemImage: "doc.text.image")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            if detail.livingBrief?.status == "generating" || isRefreshingBrief {
                ProgressView()
                    .controlSize(.small)
                    .accessibilityLabel(refreshLabel)
            }
            Spacer(minLength: 8)
            Button("Refresh", systemImage: "arrow.clockwise") {
                Task { await refreshBrief() }
            }
            .disabled(isRefreshingBrief)
            .help(refreshLabel)
            .accessibilityLabel("Refresh Area brief")
        }
        .padding(.leading, 14)
        .padding(.trailing, 62)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        .background(.bar)
    }

    private func areaInboxHeader(_ detail: AreaDetail) -> some View {
        HStack(spacing: 10) {
            Label("Inbox", systemImage: "tray")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            if detail.counts.mail > 0 {
                Text(detail.counts.mail, format: .number)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("\(detail.counts.mail) conversations")
            }
            Spacer(minLength: 8)
            Button(inboxEditMode.isEditing ? "Done" : "Select") {
                toggleInboxSelection()
            }
            .help(inboxEditMode.isEditing ? "Finish selecting conversations" : "Select conversations")
        }
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        .background(.bar)
    }
    #endif

    // Frosted controls floating over the document: source list on the left
    // (compact widths only — regular widths keep the visible sidebar), the
    // Brief|Inbox switch and the area menu on the right.
    private var floatingControls: some View {
        HStack(spacing: 10) {
            if horizontalSizeClass == .compact {
                Button {
                    environment.navigation.requestsSourceList = true
                } label: {
                    Image(systemName: "line.3.horizontal")
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Open navigation")
            }
            Spacer(minLength: 0)
            if detail != nil {
                #if !os(macOS)
                Picker("Area view", selection: $surface) {
                    ForEach(AreaSurface.allCases) { choice in
                        Text(choice.title).tag(choice)
                    }
                }
                // The native segmented picker receives the platform's default
                // Liquid Glass treatment and interaction behavior.
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 164)
                .accessibilityIdentifier("area-surface-picker")
                #endif
                Menu {
                    Button("Reload") {
                        Task { await load(initial: false) }
                    }
                    Button(refreshLabel, systemImage: "arrow.clockwise") {
                        Task { await refreshBrief() }
                    }
                    .disabled(isRefreshingBrief)
                    Button("Set picture") {
                        imageURLDraft = detail?.identity.imageURL ?? ""
                        showsImagePrompt = true
                    }
                    Button("Teach Albatross", systemImage: "bubble.left.and.text.bubble.right") {
                        environment.startAssistantChat(
                            scope: AssistantChatScope(
                                kind: .area,
                                contextID: route.areaID,
                                label: detail?.identity.name ?? route.name
                            )
                        )
                    }
                    Button("Manage Area", systemImage: "slider.horizontal.3") {
                        showsManagement = true
                    }
                    #if os(macOS)
                    Button(inboxEditMode.isEditing ? "Done selecting" : "Select conversations") {
                        toggleInboxSelection()
                    }
                    #else
                    if surface == .inbox {
                        Button(inboxEditMode.isEditing ? "Done selecting" : "Select conversations") {
                            toggleInboxSelection()
                        }
                    }
                    #endif
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .glassEffect(.regular.interactive(), in: .circle)
                .disabled(isLoading)
                .accessibilityLabel("Area actions")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 4)
    }

    private func toggleInboxSelection() {
        inboxEditMode = inboxEditMode.isEditing ? .inactive : .active
        if !inboxEditMode.isEditing { inboxSelection.removeAll() }
    }

    private var isRefreshingBrief: Bool {
        guard let phase = environment.store.areaRefreshStates[route.areaID]?.phase else {
            return false
        }
        return phase == .queued || phase == .running
    }

    private var refreshLabel: String {
        environment.store.areaRefreshStates[route.areaID]?.progress ?? "Refresh brief"
    }

    // The area's mail as a first-class inbox list — same rows the brief's Mail
    // section samples, but as the whole surface.
    private func askInbox(_ rows: [AreaDetail.MailRow]) {
        let links = rows.compactMap(\.linkID)
        guard links.count == rows.count, links.count <= 12 else { return }
        let name = detail?.identity.name ?? route.name ?? "Area"
        let label = links.isEmpty ? "\(name) inbox" : "\(name) · \(links.count) selected"
        environment.startAssistantChat(scope: .init(
            kind: .area, contextID: route.areaID, label: label, inboxLinkIDs: links
        ))
    }

    private func loadMoreMail() async {
        guard !paging else { return }
        let generation = pageGeneration
        paging = true
        pageError = false
        defer { if generation == pageGeneration { paging = false } }
        do {
            let page = try await environment.store.areaMailPage(route.areaID, cursor: nextCursor)
            guard generation == pageGeneration else { return }
            moreRows += page.rows
            nextCursor = page.next
            reachedEnd = page.next == nil
        } catch {
            if generation == pageGeneration && !error.isCancellation { pageError = true }
        }
    }

    private func refreshFollowUps() async {
        followUpGeneration += 1
        let generation = followUpGeneration
        do {
            let result = try await environment.store.mailFollowUps(areaID: route.areaID)
            guard generation == followUpGeneration, !Task.isCancelled else { return }
            followUps = result
            followUpError = nil
        } catch {
            guard generation == followUpGeneration, !error.isCancellation else { return }
            followUpError = "Couldn’t refresh follow-ups."
        }
    }

    private func changeFollowUp(_ action: () async throws -> Void) async {
        guard !changingWatch else { return }
        changingWatch = true
        followUpGeneration += 1
        defer { changingWatch = false }
        do {
            try await action()
            await refreshFollowUps()
        } catch {
            if !error.isCancellation { followUpError = error.localizedDescription }
        }
    }

    @ViewBuilder
    private var replyWatches: some View {
        if let followUpError {
            HStack {
                Text(followUpError).font(.footnote).foregroundStyle(.secondary)
                Spacer()
                Button("Refresh") { Task { await refreshFollowUps() } }
                    .buttonStyle(.borderless)
            }.selectionDisabled()
        }
        if let followUps, !followUps.items.isEmpty {
            DisclosureGroup {
                ForEach(followUps.items) { item in
                    HStack {
                        Button {
                            environment.navigation.openWork(id: item.id, title: item.title)
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title).font(.subheadline.weight(.medium)).lineLimit(1)
                                Text(item.requirement).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }.buttonStyle(.plain)
                        Spacer()
                        Button("Stop watching") {
                            Task {
                                await changeFollowUp {
                                    try await environment.store.stopMailFollowUp(workID: item.id, areaID: route.areaID)
                                }
                            }
                        }.buttonStyle(.borderless).disabled(changingWatch)
                    }
                }
            } label: {
                Text(followUps.paused ? "Follow-ups paused (\(followUps.items.count))" : "Waiting for replies (\(followUps.items.count))")
                    .font(.subheadline.weight(.medium))
            }
            .selectionDisabled()
        }
    }

    private func inboxSurface(_ detail: AreaDetail) -> some View {
        let rows = AreaDetail.uniqueMailRows(detail.mail + moreRows)
            .filter { hiddenMail[$0.id] != $0.date && filter.matches($0, search: search) }
            .sorted { $0.date > $1.date }
        let canLoad = detail.hasMoreMail == true && !reachedEnd
        return List(selection: $inboxSelection) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(detail.identity.name).font(.headline).lineLimit(1)
                    Spacer()
                    Button("Ask about mail", systemImage: "bubble.left") { askInbox([]) }
                        .buttonStyle(.bordered)
                }
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search loaded mail", text: $search)
                    if !search.isEmpty {
                        Button("Clear search", systemImage: "xmark.circle.fill") { search = "" }
                            .labelStyle(.iconOnly).buttonStyle(.borderless)
                    }
                    Menu {
                        Picker("Show", selection: $filter) {
                            ForEach(AreaInboxFilter.allCases, id: \.self) { item in
                                Text(item.rawValue).tag(item)
                            }
                        }
                    } label: {
                        Label(filter.rawValue, systemImage: "line.3.horizontal.decrease.circle")
                    }
                    .buttonStyle(.borderless)
                }
            }
            .listRowSeparator(.hidden)
            .selectionDisabled()
            if let loadError {
                Label("Showing the last saved mail. \(loadError)", systemImage: "wifi.slash")
                    .font(.footnote).foregroundStyle(.secondary).selectionDisabled()
            }
            if let outsideWatchID {
                HStack {
                    Text("Already watching for a reply outside this Area.").font(.footnote)
                    Spacer()
                    Button("Open") {
                        environment.navigation.openWork(id: outsideWatchID, title: "Waiting for a reply")
                        self.outsideWatchID = nil
                    }.buttonStyle(.borderless)
                }.selectionDisabled()
            }
            replyWatches
            if rows.isEmpty && (canLoad || !search.isEmpty || filter != .all) {
                Text("No matches in loaded conversations.").foregroundStyle(.secondary)
            } else if rows.isEmpty {
                ContentUnavailableView(
                    "No mail filed here yet",
                    systemImage: "tray",
                    description: Text("The classifier files this area’s conversations as it learns your context.")
                )
            } else {
                ForEach(rows) { row in
                    if inboxEditMode.isEditing {
                        AreaMailRowView(row: row)
                            .tag(row.id)
                    } else {
                        Button {
                            environment.navigation.openThread(
                                accountID: row.accountID,
                                threadID: row.threadID,
                                preservingCurrentRoot: true
                            )
                        } label: {
                            AreaMailRowView(row: row)
                        }
                        .buttonStyle(.plain)
                        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                            Button("Archive") {
                                Task { await performInboxAction("archive", rows: [row]) }
                            }
                            .tint(.blue)
                            Button("Trash", role: .destructive) {
                                Task { await performInboxAction("trash", rows: [row]) }
                            }
                        }
                        .swipeActions(edge: .leading, allowsFullSwipe: false) {
                            Button("Remove from Area") {
                                Task { await performInboxAction("remove_area", rows: [row]) }
                            }
                            .tint(.orange)
                        }
                        .contextMenu {
                            Button("Watch for reply", systemImage: "bell") {
                                watchTarget = ReplyWatchTarget(
                                    route: ThreadRoute(accountID: row.accountID, threadID: row.threadID),
                                    subject: row.subject, areaID: route.areaID
                                )
                            }
                            .disabled(changingWatch)
                            inboxMoveMenu(rows: [row])
                        }
                    }
                }
            }
            if canLoad {
                Button(pageError ? "Try loading more mail again" : paging ? "Loading…" : "Load more mail") {
                    Task { await loadMoreMail() }
                }
                .disabled(paging)
                .selectionDisabled()
            }
        }
        .onChange(of: search) { inboxSelection.removeAll() }
        .onChange(of: filter) { inboxSelection.removeAll() }
        .listStyle(.plain)
        .environment(\.editMode, $inboxEditMode)
        .scrollContentBackground(.hidden)
        #if os(macOS)
        // The desktop column has its own fixed header above the list.
        .contentMargins(.top, 0, for: .scrollContent)
        #else
        // Clearance for the floating controls the hidden bar used to provide.
        .contentMargins(.top, 52, for: .scrollContent)
        #endif
        .task(id: scenePhase) {
            if scenePhase == .active { await refreshFollowUps() }
        }
        .onChange(of: environment.store.followUpRevision) {
            if scenePhase == .active && !changingWatch { Task { await refreshFollowUps() } }
        }
        .refreshable {
            await load(initial: false)
            await refreshFollowUps()
        }
        .safeAreaInset(edge: .bottom) {
            let selected = rows.filter { inboxSelection.contains($0.id) }
            if inboxEditMode.isEditing, !selected.isEmpty {
                inboxBulkToolbar(selected)
            }
        }
    }

    private func inboxBulkToolbar(_ rows: [AreaDetail.MailRow]) -> some View {
        HStack {
            Menu {
                Button("Ask now", systemImage: "bubble.left") { askInbox(rows) }
                Button("Talk about selection", systemImage: "waveform") {
                    askInbox(rows)
                    environment.assistantChat?.presentsVoice = true
                }
                Button("Investigate in background", systemImage: "magnifyingglass") {
                    investigation = SelectedMailRequest(areaID: route.areaID, rows: rows)
                }
            } label: { Label("Ask", systemImage: "bubble.left") }
                .disabled(rows.isEmpty || rows.count > 12 || rows.contains { $0.linkID == nil })
            Spacer()
            Button("Archive", systemImage: "archivebox") {
                Task { await performInboxAction("archive", rows: rows) }
            }
            Spacer()
            Menu {
                inboxMoveMenu(rows: rows)
            } label: {
                Label("Move", systemImage: "folder")
            }
            Spacer()
            Button("Trash", systemImage: "trash", role: .destructive) {
                Task { await performInboxAction("trash", rows: rows) }
            }
        }
        .padding(12)
        .background(.regularMaterial)
    }

    @ViewBuilder
    private func inboxMoveMenu(rows: [AreaDetail.MailRow]) -> some View {
        Button("Remove from Area", systemImage: "rectangle.portrait.and.arrow.right") {
            Task { await performInboxAction("remove_area", rows: rows) }
        }
        Menu("Correct smart category") {
            ForEach(SmartCategoryChoice.allCases) { category in
                Button(category.label) {
                    Task { await performInboxAction("category", rows: rows, category: category.rawValue) }
                }
            }
        }
    }

    private func performInboxAction(
        _ action: String,
        rows: [AreaDetail.MailRow],
        category: String? = nil
    ) async {
        guard !rows.isEmpty else { return }
        if await environment.store.mutateAreaMail(rows, action: action, category: category) {
            if action == "archive" || action == "trash" || action == "remove_area" {
                for row in rows { hiddenMail[row.id] = row.date }
            }
            inboxSelection.removeAll()
            inboxEditMode = .inactive
            await load(initial: false)
        }
    }

    @ViewBuilder
    private func briefSurface(_ detail: AreaDetail) -> some View {
        if let document = detail.livingBrief?.document,
           detail.livingBrief?.artifactSource == "document-v2" {
            ScrollView {
                // The area pulse document: the lede, then the pulse lines,
                // then one prompt, then the live open work. The document
                // renders its own lede here; there is no masthead above it.
                BriefDocumentView(
                    document: document,
                    isComposing: detail.livingBrief?.status == "generating",
                    scopeAreaID: detail.identity.id,
                    rendersLede: true,
                    surface: .area,
                    hideInactive: true,
                    onReview: { artifactReview = $0 }
                )
                #if os(macOS)
                .padding(.top, 0)
                #else
                .padding(.top, 50)
                #endif
                .padding(.bottom, 24)
            }
            .refreshable { await load(initial: false) }
        } else {
            ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
            if let loadError {
                Label("Showing your last saved view. \(loadError)", systemImage: "wifi.slash")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            AreaBriefLead(detail: detail) { loaded in
                hasLoadedAreaMasthead = loaded
            }

            if !detail.hasAnyLinkedContent {
                AreaDocumentSection(title: "In this Area") {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Nothing here yet.").font(.body.weight(.medium))
                        Text("Albatross files Work, mail, events, and tasks here as it learns your context.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            } else {
                needsYouSection(detail)
                projectsSection(detail)
                workSection(detail)
                eventsSection(detail)
                mailSection(detail)
                tasksSection(detail)
                placesSection(detail)
                contextSection(detail)
            }
            }
            .padding(.bottom, 32)
            }
            #if !os(macOS)
            // Only successfully loaded art slides under the status bar. Invalid
            // or exhausted candidates keep the text-first fallback below it.
            .ignoresSafeArea(edges: hasLoadedAreaMasthead ? .top : [])
            #endif
            .refreshable { await load(initial: false) }
        }
    }

    @ViewBuilder private func needsYouSection(_ detail: AreaDetail) -> some View {
        let overdue = detail.tasks.filter { !$0.completed && ($0.due.map { $0 < .now } ?? false) }
        if !detail.candidateFacts.isEmpty || !overdue.isEmpty {
            AreaDocumentSection(title: "Needs you") {
                VStack(spacing: 0) {
                    ForEach(overdue) { task in
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(task.title)
                                if let due = task.due {
                                    Text("Overdue since \(due.formatted(date: .abbreviated, time: .omitted))")
                                        .font(.caption)
                                        .foregroundStyle(.red)
                                }
                            }
                        } icon: {
                            Circle().fill(.red).frame(width: 8, height: 8)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                        Divider()
                    }
                    if !detail.candidateFacts.isEmpty {
                        Text("\(detail.candidateFacts.count) suggested context fact\(detail.candidateFacts.count == 1 ? "" : "s") to review in Context below.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 10)
                    }
                }
            }
        }
    }

    @ViewBuilder private func projectsSection(_ detail: AreaDetail) -> some View {
        if !detail.projects.isEmpty {
            AreaDocumentSection(title: "Projects") {
                VStack(spacing: 0) {
                    ForEach(detail.projects) { project in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(project.title).font(.headline)
                            if let outcome = project.outcome {
                                Text(outcome).font(.subheadline).foregroundStyle(.secondary)
                            }
                            if project.taskCount > 0 {
                                HStack(spacing: 8) {
                                    ProgressView(
                                        value: Double(project.completedTaskCount),
                                        total: Double(project.taskCount)
                                    )
                                    Text("\(project.completedTaskCount)/\(project.taskCount)")
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .padding(.vertical, 11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                        Divider()
                    }
                }
            }
        }
    }

    @ViewBuilder private func workSection(_ detail: AreaDetail) -> some View {
        let work = detail.work ?? []
        if !work.isEmpty || !detail.plans.isEmpty {
            AreaDocumentSection(title: "Work") {
                VStack(spacing: 0) {
                    if !work.isEmpty {
                        ForEach(work) { item in
                            Button {
                                environment.navigation.openWork(id: item.id, title: item.title)
                            } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 12) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(item.title)
                                            .font(.headline)
                                            .foregroundStyle(.primary)
                                        Text(item.stateLabel)
                                            .font(.subheadline)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 4)
                                    Image(systemName: "chevron.forward")
                                        .font(.caption)
                                        .foregroundStyle(.tertiary)
                                }
                                .padding(.vertical, 12)
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(item.title), \(item.stateLabel)")
                            Divider()
                        }
                    } else {
                        ForEach(detail.plans) { plan in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(plan.title).font(.headline)
                                Text(planStatus(plan))
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 11)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityElement(children: .combine)
                            Divider()
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func eventsSection(_ detail: AreaDetail) -> some View {
        if !detail.events.isEmpty {
            AreaDocumentSection(title: "Events") {
                VStack(spacing: 0) {
                    ForEach(detail.events) { event in
                        Button {
                            environment.navigation.openEvent(event.summary, preservingCurrentRoot: true)
                        } label: {
                            EventRow(event: event.summary)
                                .padding(.vertical, 11)
                        }
                        .buttonStyle(.plain)
                        Divider()
                    }
                }
            }
        }
    }

    @ViewBuilder private func mailSection(_ detail: AreaDetail) -> some View {
        if !detail.mail.isEmpty {
            AreaDocumentSection(title: "Mail") {
                VStack(spacing: 0) {
                    ForEach(detail.mail) { row in
                        Button {
                            environment.navigation.openThread(
                                accountID: row.accountID,
                                threadID: row.threadID,
                                preservingCurrentRoot: true
                            )
                        } label: {
                            AreaMailRowView(row: row)
                                .padding(.vertical, 11)
                        }
                        .buttonStyle(.plain)
                        Divider()
                    }
                }
            }
        }
    }

    @ViewBuilder private func tasksSection(_ detail: AreaDetail) -> some View {
        if !detail.tasks.isEmpty {
            AreaDocumentSection(title: "Tasks") {
                VStack(spacing: 0) {
                    ForEach(detail.tasks) { task in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Image(systemName: task.completed ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(task.completed ? .secondary : .primary)
                            Text(task.title).strikethrough(task.completed)
                            Spacer(minLength: 4)
                            if task.linkStatus == "candidate" { SuggestedTag() }
                            if let due = task.due {
                                Text(due, format: .dateTime.month().day())
                                    .font(.caption)
                                    .foregroundStyle(task.due.map { $0 < .now } == true && !task.completed ? .red : .secondary)
                            }
                        }
                        .padding(.vertical, 11)
                        .accessibilityElement(children: .combine)
                        Divider()
                    }
                }
            }
        }
    }

    @ViewBuilder private func placesSection(_ detail: AreaDetail) -> some View {
        if !detail.places.isEmpty {
            AreaDocumentSection(title: "Places") {
                VStack(spacing: 0) {
                    ForEach(detail.places) { place in
                        placeRow(place)
                            .padding(.vertical, 11)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Divider()
                    }
                }
            }
        }
    }

    @ViewBuilder private func placeRow(_ place: AreaDetail.PlaceRow) -> some View {
        if let mapsURL = place.mapsURL, let url = URL(string: mapsURL) {
            Link(destination: url) {
                placeLabel(place)
            }
        } else {
            placeLabel(place)
        }
    }

    private func placeLabel(_ place: AreaDetail.PlaceRow) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(place.name).font(.subheadline)
            if let detail = place.detail {
                Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            if let address = place.address {
                Text(address).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func contextSection(_ detail: AreaDetail) -> some View {
        if !detail.verifiedFacts.isEmpty || !detail.candidateFacts.isEmpty {
            AreaDocumentSection(title: "Context") {
                VStack(spacing: 0) {
                    ForEach(detail.candidateFacts) { fact in
                        VStack(alignment: .leading, spacing: 8) {
                            FactRow(fact: fact, suggested: true)
                            HStack(spacing: 10) {
                                Button("Verify") {
                                    Task { await reviewFact(fact, status: "verified") }
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                Button("Not right") {
                                    Task { await reviewFact(fact, status: "rejected") }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            }
                        }
                        .padding(.vertical, 10)
                        Divider()
                    }
                    ForEach(detail.verifiedFacts) { fact in
                        FactRow(fact: fact, suggested: false).padding(.vertical, 10)
                        Divider()
                    }
                }
            }
        }
    }

    // MARK: - Non-loaded states

    private var unavailableState: some View {
        ContentUnavailableView {
            Label("This area is unavailable", systemImage: "square.stack.3d.up.slash")
        } description: {
            Text("It may have been archived or removed.")
        } actions: {
            Button("Back to areas") { environment.navigation.areaRoute = nil }
                .buttonStyle(.borderedProminent)
        }
    }

    private func errorState(_ message: String) -> some View {
        ContentUnavailableView {
            Label("Couldn’t load this area", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("Try again") { Task { await load(initial: false) } }
                .buttonStyle(.borderedProminent)
        }
    }

    // MARK: - Load

    private func reviewFact(_ fact: AreaDetail.Fact, status: String) async {
        await environment.store.setAreaFactStatus(areaID: route.areaID, factID: fact.id, status: status)
        detail = environment.store.cachedAreaDetail(route.areaID) ?? detail
    }

    private func load(initial: Bool) async {
        if initial, detail == nil, let cached = environment.store.cachedAreaDetail(route.areaID) {
            detail = cached
        }
        if detail == nil { isLoading = true }
        defer { isLoading = false }
        do {
            let fresh = try await environment.store.loadAreaDetail(route.areaID)
            if detail?.mail != fresh.mail || detail?.hasMoreMail != fresh.hasMoreMail {
                pageGeneration += 1
                paging = false
                pageError = false
                moreRows = []
                nextCursor = nil
                reachedEnd = false
                inboxSelection.formIntersection(fresh.mail.map(\.id))
            }
            detail = fresh
            loadError = nil
            isUnavailable = false
        } catch {
            // A read the page gave up on (it left, or a poll ended) is not a
            // failure to show.
            guard !error.isCancellation else { return }
            let message = error.localizedDescription
            if detail == nil {
                if isAreaMissing(message) { isUnavailable = true } else { loadError = message }
            } else {
                // Keep the cached/last-good detail readable; note the failure.
                loadError = message
            }
        }
    }

    private func isAreaMissing(_ message: String) -> Bool {
        let lowered = message.lowercased()
        return lowered.contains("not found") || lowered.contains("unavailable") || lowered.contains("archived")
    }

    private func planStatus(_ plan: AreaDetail.PlanRow) -> String {
        if let outcome = plan.outcome { return outcome }
        if let summary = plan.summary { return summary }
        return plan.status.replacingOccurrences(of: "_", with: " ").capitalized
    }
}

private struct AreaBriefLead: View {
    @Environment(AppEnvironment.self) private var environment
    let detail: AreaDetail
    let onMastheadAvailabilityChanged: (Bool) -> Void

    // Ordered image → favicon fallback, matching AreaIdentityMark's chain, so
    // the masthead never regresses to blank when only a favicon is on file.
    @State private var mastheadWalk = ImageSourceWalk()

    private var mastheadSources: [URL] {
        AreaImageSource.ordered(imageURL: detail.identity.imageURL, faviconURL: detail.identity.faviconURL)
            .compactMap(URL.init(string:))
    }

    private var mastheadURL: URL? { mastheadWalk.current(in: mastheadSources) }

    // The generated area brief presented as the document it is on desktop:
    // masthead (custom picture when set), display-face headline, the lede as
    // a standfirst, and the full summary as flowing body copy. Legacy editions
    // that stored complete HTML render verbatim, themed.
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let url = mastheadURL {
                // Full-bleed masthead sliding under the glass toolbar.
                KFImage(url)
                    .onSuccess { _ in
                        mastheadWalk.markCurrentResolved(in: mastheadSources)
                        onMastheadAvailabilityChanged(mastheadWalk.hasResolvedSource)
                    }
                    .onFailure { _ in
                        mastheadWalk.advance(in: mastheadSources)
                        onMastheadAvailabilityChanged(false)
                    }
                    .placeholder { environment.theme.accent2Color.opacity(0.14) }
                    .fade(duration: 0.2)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                .frame(height: 280)
                .frame(maxWidth: .infinity)
                .clipped()
                .overlay(alignment: .bottom) {
                    LinearGradient(
                        colors: [.clear, environment.theme.paperColor.opacity(0.85)],
                        startPoint: .center,
                        endPoint: .bottom
                    )
                }
                .padding(.horizontal, -20)
                .padding(.top, -20)
                .accessibilityHidden(true)
            }

            HStack(alignment: .center, spacing: 10) {
                Text(detail.identity.name)
                    .font(environment.theme.displayType.displayFont(size: 34))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                if mastheadURL == nil {
                    AreaDetailMonogram(name: detail.identity.name, seed: detail.identity.id)
                }
            }

            if let html = detail.livingBrief?.artifactHtml {
                AreaBriefArtifact(html: html)
            } else {
                Text(leadText)
                    .font(environment.theme.displayType.displayFont(size: 19))
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }

            if detail.livingBrief?.artifactHtml == nil,
               let brief = detail.livingBrief, brief.isReady, !brief.summary.isEmpty {
                ForEach(Array(paragraphs(brief.summary).enumerated()), id: \.offset) { _, paragraph in
                    Text(paragraph)
                        .font(.body)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            } else if detail.livingBrief?.artifactHtml == nil,
                      let description = detail.identity.description {
                Text(description)
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !propertyLine.isEmpty {
                Text(propertyLine)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 20)
        #if os(macOS)
        // The desktop column header already clears the controls. Keep only
        // the image inset that balances the masthead's full-bleed offset.
        .padding(.top, mastheadURL == nil ? 0 : 20)
        #else
        // Text-first briefs clear the floating glass controls; a masthead
        // picture slides beneath them instead.
        .padding(.top, mastheadURL == nil ? 60 : 20)
        #endif
        .padding(.bottom, 24)
        .onAppear {
            onMastheadAvailabilityChanged(mastheadWalk.hasResolvedSource)
        }
        .onChange(of: mastheadSources) { old, new in
            mastheadWalk.resetIfSourcesChanged(from: old, to: new)
            onMastheadAvailabilityChanged(false)
        }
        .accessibilityElement(children: .contain)
    }

    private func paragraphs(_ text: String) -> [String] {
        text.components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    private var leadText: String {
        if let brief = detail.livingBrief, brief.isReady, !brief.lede.isEmpty { return brief.lede }
        let needs = detail.candidateFacts.count
            + detail.tasks.filter { !$0.completed && ($0.due.map { $0 < .now } ?? false) }.count
        let upcoming = detail.events.filter { $0.end >= .now }.count
        if needs > 0 {
            return "\(detail.identity.name) has \(needs) thing\(needs == 1 ? "" : "s") that need you."
        }
        let workCount = detail.work?.filter { $0.workState != "done" && $0.workState != "archived" }.count ?? 0
        if upcoming > 0 || workCount > 0 || detail.counts.plans > 0 {
            let inMotion = workCount > 0 ? workCount : detail.counts.plans
            return "\(upcoming) upcoming, \(inMotion) in motion."
        }
        return "\(detail.identity.name) is quiet right now."
    }

    private var propertyLine: String {
        let upcoming = detail.events.filter { $0.end >= .now }.count
        let workCount = detail.work?.filter { $0.workState != "done" && $0.workState != "archived" }.count ?? 0
        let parts: [String] = [
            detail.counts.mail > 0 ? "\(detail.counts.mail) mail" : nil,
            upcoming > 0 ? "\(upcoming) upcoming" : nil,
            workCount > 0 ? "\(workCount) work" : nil,
            workCount == 0 && detail.counts.plans > 0 ? "\(detail.counts.plans) plans" : nil,
            detail.counts.projects > 0 ? "\(detail.counts.projects) projects" : nil,
            detail.counts.tasks > 0 ? "\(detail.counts.tasks) tasks" : nil,
        ].compactMap { $0 }
        return parts.joined(separator: ", ")
    }
}

private struct AreaDocumentSection<Content: View>: View {
    let title: String
    let content: Content

    init(title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // The one section header of the app: a short rule and the
            // display-face heading, in sentence case.
            RuledSectionHeader(title: title)
            content
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Divider() }
    }
}

// Legacy stored-HTML area briefs render in the same sandboxed, themed
// artifact webview the daily brief uses.
private struct AreaBriefArtifact: View {
    @Environment(AppEnvironment.self) private var environment
    let html: String

    @State private var height: CGFloat = 260
    @State private var nonce = UUID().uuidString

    var body: some View {
        BriefArtifactWebView(
            html: BriefArtifactDocument.make(
                from: html,
                nonce: nonce,
                themeCSS: environment.theme.briefThemeCSS
            ),
            contentHeight: $height,
            onAction: { _, _ in },
            onOpenURL: { _ in }
        )
        .frame(maxWidth: .infinity)
        .frame(height: height)
    }
}

private struct AreaMailRowView: View {
    @Environment(AppEnvironment.self) private var environment
    let row: AreaDetail.MailRow

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(row.unread ? environment.theme.accentColor : .clear)
                .frame(width: 7, height: 7)
                .padding(.top, 12)
                .accessibilityHidden(true)
            InitialsAvatar(name: row.sender, size: 32)
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(row.sender)
                        .font(environment.theme.displayType.displayFont(
                            size: 15,
                            weight: row.unread ? .semibold : .regular
                        ))
                        .lineLimit(1)
                    if row.needsReply == true {
                        Text("Needs reply").font(.caption2.weight(.medium)).foregroundStyle(.tint)
                    } else if row.linkStatus == "candidate" { SuggestedTag() }
                    Spacer(minLength: 4)
                    Text(row.date, format: .dateTime.month().day())
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(row.subject).font(.subheadline).lineLimit(1)
                if !row.snippet.isEmpty {
                    Text(row.snippet).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Image(systemName: "chevron.forward")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

private struct FactRow: View {
    let fact: AreaDetail.Fact
    let suggested: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(fact.kind.capitalized)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .frame(width: 68, alignment: .leading)
            Text(fact.value)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if suggested { SuggestedTag() }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct SuggestedTag: View {
    var body: some View {
        Text("Suggested")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .overlay(Capsule().stroke(.quaternary))
            .accessibilityLabel("Suggested")
    }
}

private struct AreaDetailMonogram: View {
    let name: String
    let seed: String

    var body: some View {
        InitialsAvatar(name: name, seed: seed, size: 36)
    }
}


private struct SelectedMailRequest: Identifiable {
    let id = UUID()
    let areaID: String
    let rows: [AreaDetail.MailRow]
}

private struct SelectedMailInvestigation: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let request: SelectedMailRequest
    @State private var model = MailAgentModel()
    @Binding var attempt: AgentWorkRequest
    @State private var text = ""
    @State private var limit = 0
    @State private var related = false
    @State private var prepare = false
    @State private var budget = 1
    @State private var visible = false
    @State private var voice = ConversationVoice()

    var body: some View {
        NavigationStack {
            Form {
                Section("Selected conversations") {
                    ForEach(request.rows, id: \.id) { row in
                        Text(row.subject.nilIfBlank ?? "No subject").lineLimit(2)
                    }
                }
                Section("What decision are you trying to make?") {
                    HStack {
                        TextField("Compare the offers and flag missing terms", text: $text, axis: .vertical)
                            .lineLimit(3...8).disabled(voice.input.isCapturing || model.busy)
                        DictationButton(voice: voice, draft: $text).disabled(model.busy)
                    }
                    if voice.input.isCapturing { Text(voice.input.status) }
                    if let error = voice.input.errorMessage { Text(error) }
                    Toggle("Also check related mail, calendar, tasks and files", isOn: $related).disabled(model.busy)
                    Toggle("Allow new private files on the first pass", isOn: $prepare).disabled(model.busy)
                    Picker("Estimated budget per check", selection: $budget) {
                        Text("$1").tag(1)
                        Text("$3").tag(3)
                        Text("$5").tag(5)
                    }.disabled(model.busy)
                    Picker("When mail changes", selection: $limit) {
                        Text("Run once").tag(0)
                        Text("One more check in 7 days").tag(1)
                        Text("Up to 3 more checks in 7 days").tag(3)
                        Text("Up to 5 more checks in 7 days").tag(5)
                    }.disabled(model.busy)
                }
                Section {
                    if let error = model.actionError { Text(error).foregroundStyle(.red) }
                    Button(limit == 0 ? "Start investigation" : "Start and watch for changes", action: start)
                        .disabled(text.nilIfBlank == nil || text.utf16.count > 2000 || model.busy || voice.input.isCapturing)
                } footer: {
                    Text("Includes supported attachments. Nothing is sent or shared. The current model call may finish over budget.")
                }
            }
            .navigationTitle("Investigate")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { visible = false; dismiss() }
                }
            }
        }
        .onAppear { visible = true }
        .onDisappear { visible = false; voice.reset() }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 480)
        #endif
    }

    private func start() {
        let instruction = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let links = request.rows.compactMap(\.linkID)
        guard links.count == request.rows.count, !links.isEmpty else { return }
        let body = attempt.command(text: instruction, item: nil, selection: .object([
            "related": .bool(related), "prepare": .bool(prepare), "budget": .number(Double(budget)),
            "areaId": .string(request.areaID), "linkIds": .array(links.map(JSONValue.string)), "limit": .number(Double(limit))
        ]))
        Task {
            guard await model.submit(body, environment: environment), let id = model.startedWorkID else { return }
            attempt.acknowledge(body)
            guard visible else { return }
            dismiss()
            environment.navigation.openWork(id: id, title: String(instruction.prefix(140)))
        }
    }
}
