import SwiftUI

// The live page under the painting (docs/research/today-live-2026-11-04.md):
// the Needs you list, the day's schedule, and at most two short
// facts. It reads the Needs you store and the calendar, so it is current, and
// the list acts in place: Done, Later, Reply with the prepared draft, Copy,
// Accept and Decline, Undo. The rules and the words live in `TodayPage`. A wide
// page puts the schedule beside the list; a narrow one stacks them.

/// The text sizes of the page. The Mac's text styles run smaller than the
/// phone's, so each platform names its own.
private enum TodayType {
    static var name: Font {
        #if os(macOS)
        .callout.weight(.medium)
        #else
        .footnote.weight(.medium)
        #endif
    }

    static var detail: Font {
        #if os(macOS)
        .callout
        #else
        .footnote
        #endif
    }

    static var line: Font {
        #if os(macOS)
        .body.weight(.medium)
        #else
        .subheadline.weight(.medium)
        #endif
    }
}

struct TodayLivePage: View {
    @Environment(AppEnvironment.self) private var environment
    @ScaledMetric(relativeTo: .body) private var scaledAsideWidth: CGFloat = TodayPage.asideWidth
    let now: Date
    let worthKnowing: [WorthKnowingFact]
    let onRetryCalendar: () async -> Void

    @State private var pageWidth: CGFloat = 0

    /// The room for the page on a wide window, as on the web.
    static let maxWidth: CGFloat = 1_096
    private static let margin: CGFloat = TodayLiveMasthead.pageMargin

    private var needsYou: NeedsYouStore { environment.needsYou }
    private var store: ProductStore { environment.store }
    private var nowMillis: ObligationMillis { NeedsYouClock.millis(now) }
    private var asideWidth: CGFloat { min(scaledAsideWidth, 380) }

    private var list: TodayRows {
        let extras = NeedsYouPresentation.extras(questions: store.pendingQuestions, approvals: store.approvals)
        return TodayPage.rows(groups: needsYou.groups(now: now, extras: extras), cap: .max)
    }

    private var events: [TodayScheduleEvent] {
        store.todaysEvents.map(TodayScheduleEvent.init(summary:))
    }

    var body: some View {
        let list = list
        let events = events
        let lines = TodayPage.scheduleLines(events, now: nowMillis)
        let columns = TodayPage.usesColumns(pageWidth: pageWidth)
        let layout = columns
            ? AnyLayout(HStackLayout(alignment: .top, spacing: TodayPage.columnGap))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 32))

        VStack(alignment: .leading, spacing: 24) {
            // One layout value, so a turn of the device keeps a reply in
            // progress and the row in its Undo window.
            layout {
                needsYouColumn(list: list, width: pageWidth)
                    .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 32) {
                    if TodayPage.showsSchedule(events, didLoad: store.calendarDidLoad) {
                        TodayScheduleSection(
                            events: events,
                            lines: lines,
                            onRetry: onRetryCalendar
                        )
                    }
                    TodayWorthKnowingSection(facts: worthKnowing)
                }
                .frame(
                    minWidth: columns ? asideWidth : 0,
                    maxWidth: columns ? asideWidth : .infinity,
                    alignment: .leading
                )
            }
            #if os(iOS)
            AddInboxWidgetView(theme: environment.theme)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Self.margin)
        .padding(.top, 20)
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.width
        } action: { newWidth in
            pageWidth = max(0, newWidth - 2 * Self.margin)
        }
    }

    @ViewBuilder private func needsYouColumn(list: TodayRows, width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if !needsYou.loaded, let error = needsYou.loadError {
                TodayProblemLine(message: "Needs you did not load.", detail: error) {
                    await needsYou.load(environment.backend, force: true)
                }
            } else if !needsYou.isReadable {
                BriefPlaceholderBars().padding(.vertical, 8)
            }
            TodayNeedsYouSection(
                list: list,
                now: now,
                listWidth: TodayPage.listWidth(pageWidth: width, asideWidth: asideWidth)
            )
            PreparedWorkSection(compact: true)
        }
        .id(environment.sessionStore.ownerID)
    }
}

// MARK: - A section head

/// The heading in the display face, one text action, and the rule under them.
private struct TodayLiveHead: View {
    @Environment(AppEnvironment.self) private var environment
    let title: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    heading
                    Spacer(minLength: 0)
                    actionButton
                }
                VStack(alignment: .leading, spacing: 4) {
                    heading
                    actionButton
                }
            }
            Divider()
        }
    }

    private var heading: some View {
        Text(title)
            .font(environment.theme.displayType.displayFont(size: 20, weight: .medium))
            .foregroundStyle(.primary)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var actionButton: some View {
        if let actionTitle, let action {
            Button(actionTitle, action: action)
                .buttonStyle(.plain)
                .font(TodayType.name)
                .foregroundStyle(environment.theme.accentColor)
        }
    }
}

// MARK: - Needs you

/// A failed action, under the row it belongs to.
private struct TodayRowFailure: Equatable {
    let rowID: String
    let text: String
}

/// The prepared reply of one row, while the card is open.
private struct TodayReplyDraft: Equatable {
    enum Status: Equatable {
        case loading
        case ready
        case failed
    }

    var status: Status
    var body: String
}

struct TodayNeedsYouSection: View {
    @Environment(\.scenePhase) private var phase
    @State private var expanded = false
    @State private var handoffs = ReadyForYouStore()
    @State private var busyStep: String?
    @State private var selected: MailAgentDesk.Item?
    @State private var proposal: ApprovalSummary?
    @State private var decidingID: String?
    #if os(iOS)
    private var model: MailAgentModel { environment.homeDecisions }
    #else
    @State private var model = MailAgentModel(attentionOnly: true)
    #endif
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let list: TodayRows
    let now: Date
    let listWidth: CGFloat

    @State private var leaving: TodayLeavingRow?
    @State private var closing: Task<Void, Never>?
    @State private var failure: TodayRowFailure?
    @State private var replyID: String?
    @State private var drafts: [String: TodayReplyDraft] = [:]
    @State private var sendingID: String?
    @State private var copiedID: String?
    @State private var answering: TodayInvitationAnswer?
    @State private var handingOff: TodayRow?

    private var store: NeedsYouStore { environment.needsYou }

    /// The row keeps its place while the Undo offer names it.
    private var activeLeaving: TodayLeavingRow? {
        guard let leaving, leaving.isClosing || store.undo?.obligationID == leaving.row.id else { return nil }
        return leaving
    }

    private var actionsBeside: Bool {
        TodayPage.actionsBeside(listWidth: listWidth, isAccessibilitySize: dynamicTypeSize.isAccessibilitySize)
    }

    var body: some View {
        let desk = model.desk(for: environment.sessionStore.ownerID)
        let actions = TodayPage.actions(
            rows: list.rows, decisions: desk?.items ?? [], steps: handoffs.items,
            replyAgentIDs: Set(desk?.agents.filter { $0.action == "reply" }.map(\.id) ?? [])
        )
        let visible = TodayPage.visibleActions(actions, expanded: expanded, replyID: replyID, leaving: activeLeaving)
        let working = handoffs.items.filter { $0.run.state.isOpen }
        VStack(alignment: .leading, spacing: 0) {
            if !visible.isEmpty {
                actionList(visible, count: actions.count, desk: desk)
            }
            if let failure = model.failure {
                Button(failure) { Task { await model.refresh(environment) } }
                    .font(.footnote)
            }
            if handoffs.error != nil {
                Button("Couldn’t load work. Retry") { Task { await handoffs.load(environment.backend) } }
                    .font(.footnote)
            }
            if let first = working.first {
                DisclosureGroup {
                    ForEach(working) { item in
                        HandoffActionRow(item: item, store: handoffs, busyID: $busyStep)
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(working.count) in progress")
                            .font(TodayType.line)
                            .foregroundStyle(.primary)
                        Text(first.workTitle)
                            .font(TodayType.detail)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                .font(.subheadline)
                .padding(.vertical, 12)
            }
        }
        .sheet(item: $selected) { item in AgentReview(model: model, item: item) }
        .alert(
            proposal?.title ?? "Review action",
            isPresented: Binding(get: { proposal != nil }, set: { if !$0 { proposal = nil } }),
            presenting: proposal
        ) { approval in
            Button("Approve") { decide(approval, approve: true) }
            Button("Decline", role: .destructive) { decide(approval, approve: false) }
            Button("Cancel", role: .cancel) {}
        } message: { approval in
            Text(approval.line)
        }
        .modifier(TodayRowQuestions(
            answering: $answering,
            handingOff: $handingOff,
            timezone: store.timezone,
            onAnswer: confirm,
            onStart: start,
            onAsk: askInChat
        ))
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await handoffs.load(environment.backend)
                do { try await Task.sleep(for: ReadyForYouStore.pollInterval) } catch { return }
            }
        }
        #if !os(iOS)
        .task(id: phase) {
            if phase == .active { await model.follow(environment) }
        }
        #endif
    }

    private func actionList(_ visible: [TodayAction], count: Int, desk: MailAgentDesk?) -> some View {
        let more = desk?.more == true
        let canExpand = count > TodayPage.needsYouCap
        return VStack(alignment: .leading, spacing: 0) {
            TodayLiveHead(
                title: "Needs you",
                actionTitle: canExpand ? (expanded ? "Show fewer" : "View all") : nil,
                action: { expanded.toggle() }
            )
            ForEach(Array(visible.enumerated()), id: \.element.id) { index, item in
                switch item {
                case .row(let row):
                    rowBlock(row, index: index)
                case .decision(let decision):
                    decisionRow(decision, agent: desk?.agents.first { $0.id == decision.agentId })
                case .handoff(let step):
                    HandoffActionRow(item: step, store: handoffs, busyID: $busyStep)
                }
                Divider()
            }
            if more && (expanded || !canExpand) {
                Button("More decisions in Agents") { environment.navigation.selectPrimary(.agents) }
                    .font(.footnote)
                    .padding(.vertical, 12)
            }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: visible.map(\.id))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Needs you")
    }

    private func decisionRow(_ item: MailAgentDesk.Item, agent: MailAgentDesk.Agent?) -> some View {
        Button { selected = item } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "envelope")
                    .font(.footnote)
                    .foregroundStyle(environment.theme.accentColor)
                    .frame(width: 28, height: 28)
                    .background(environment.theme.accentColor.opacity(0.1), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.subject.nilIfBlank ?? item.sender)
                        .font(TodayType.line)
                        .lineLimit(2)
                    Text(item.summary?.nilIfBlank ?? agent?.name ?? item.sender)
                        .font(TodayType.detail)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                    Text(item.reviewLabel(action: agent?.action))
                        .font(TodayType.name)
                        .foregroundStyle(environment.theme.accentColor)
                        .padding(.top, 3)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(model.busy)
    }

    @ViewBuilder private func rowBlock(_ row: TodayRow, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            TodayNeedsYouRow(
                row: row,
                words: TodayPage.words(for: row, now: NeedsYouClock.millis(now), timezone: store.timezone),
                buttons: TodayPage.buttons(for: row.entry, copied: copiedID == row.id, bundled: !row.others.isEmpty),
                isLead: index == 0,
                isQuiet: index > 0 && !row.urgent,
                isBusy: isBusy(row) || (row.reviewID != nil && model.busy),
                beside: actionsBeside,
                leavingWord: activeLeaving?.row.id == row.id ? activeLeaving?.word : nil,
                remindOptions: RemindTimes.options(
                    now: now, timezone: store.timezone,
                    dueAt: row.entry.obligation?.eventStart ?? row.entry.obligation?.dueAt
                ),
                canUndo: activeLeaving?.canUndo ?? true,
                showReview: row.reviewID != nil && replyID != row.id,
                onReview: {
                    selected = model.desk(for: environment.sessionStore.ownerID)?.items.first { $0.id == row.reviewID }
                },
                onOpen: { open(row) },
                onAction: { action in run(action, on: row, index: index) },
                onLater: { until in
                    close(row, index: index, action: .later(until: until), word: "Put off")
                },
                onNotMine: {
                    close(row, index: index, action: .notMine, word: "Not mine")
                },
                onUndo: { undo(row) }
            )
            if let failure, failure.rowID == row.id {
                Text(failure.text)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, TodayNeedsYouRow.textInset)
                    .padding(.bottom, 8)
            }
            if replyID == row.id, let obligation = row.entry.obligation {
                TodayReplyCard(
                    obligation: obligation,
                    draft: drafts[row.id],
                    isSending: sendingID == row.id,
                    text: draftBinding(row.id),
                    onSend: { send(obligation, row: row, index: index) },
                    onCancel: { replyID = nil }
                )
                .padding(.leading, TodayNeedsYouRow.textInset)
                .padding(.bottom, 12)
            }
        }
    }

    private func decide(_ approval: ApprovalSummary, approve: Bool) {
        guard decidingID == nil, let owner = environment.sessionStore.ownerID else { return }
        let rowID = "approval:\(approval.id)"
        decidingID = rowID
        failure = nil
        Task {
            defer { decidingID = nil }
            guard owner == environment.sessionStore.ownerID else { return }
            guard TodayPage.pendingApproval(for: rowID, in: environment.store.approvals) == approval else {
                failure = TodayRowFailure(rowID: rowID, text: "This action changed. Review it again.")
                return
            }
            if approve {
                await environment.store.approve(approval)
            } else {
                await environment.store.reject(approval)
            }
            guard owner == environment.sessionStore.ownerID else { return }
            if environment.store.approvals.contains(approval) {
                failure = TodayRowFailure(rowID: rowID, text: "Couldn’t confirm the result. Refresh before retrying.")
            }
        }
    }

    private func isBusy(_ row: TodayRow) -> Bool {
        if case .albatross(let extra) = row.entry, extra.kind == .approval { return decidingID != nil }
        guard let busyID = store.busyID else { return sendingID == row.id }
        return busyID == row.id || row.otherIDs.contains(busyID) || sendingID == row.id
    }

    // MARK: - Actions

    /// Open the exact source when present. Keep the detail route for other items.
    private func open(_ row: TodayRow) {
        switch row.entry {
        case .obligation(let obligation):
            if obligation.source == .mail, let accountID = obligation.accountID, let threadID = obligation.threadID {
                environment.navigation.openThread(accountID: accountID, threadID: threadID)
            } else {
                environment.navigation.openNeedsYou(.id(obligation.id))
            }
        case .albatross(let extra):
            if extra.kind == .approval, let pending = TodayPage.pendingApproval(for: extra.id, in: environment.store.approvals) {
                guard decidingID == nil else { return }
                proposal = pending
            } else if let workID = extra.workID {
                environment.navigation.openWork(id: workID, title: extra.title)
            } else {
                environment.navigation.sheet = .activity
            }
        }
    }

    private func run(_ action: TodayRowAction, on row: TodayRow, index: Int) {
        switch action {
        case .open, .answer:
            open(row)
        case .done:
            close(row, index: index, action: .done, word: "Done")
        case .accept:
            answering = TodayInvitationAnswer(row: row, index: index, response: .yes)
        case .decline:
            answering = TodayInvitationAnswer(row: row, index: index, response: .no)
        case .copy:
            copy(row)
        case .reply:
            toggleReply(row)
        case .startInAlbatross:
            start(row)
        case .handOff:
            handingOff = row
        case .askInChat:
            askInChat(row)
        }
    }

    private func confirm(_ answer: TodayInvitationAnswer) {
        guard answer.isCurrent(store.items.first { $0.id == answer.row.id }) else {
            failure = TodayRowFailure(rowID: answer.row.id, text: "This invitation changed. Look at it again.")
            return
        }
        close(answer.row, index: answer.index, action: .rsvp(answer.response), word: answer.word)
    }

    /// The item goes to the conversation, with an instruction that the person
    /// can change. Only a mail has a conversation of its own.
    private func askInChat(_ row: TodayRow) {
        guard let item = row.entry.obligation, let accountID = item.accountID, let threadID = item.threadID else { return }
        environment.handOff(
            ItemRequest.needsYou(kind: item.kind, asker: item.asker),
            about: .mail(ThreadRoute(accountID: accountID, threadID: threadID, messageID: item.messageID), subject: item.title)
        )
    }

    /// A bundled row acts on all of its notices. It leaves only when the lead
    /// closes, so a failed notice stays on the list under its own row.
    ///
    /// The row says its word at once, and it comes back if the server refuses.
    /// An answer to an invitation waits for the server: "Accepted" must be
    /// true. The store does one action at a time, so a second tap waits for
    /// the first one and is not lost.
    private func close(_ row: TodayRow, index: Int, action: ObligationAction, word: String) {
        guard let obligation = row.entry.obligation else { return }
        failure = nil
        var isAnswer = false
        if case .rsvp = action { isAnswer = true }
        let previous = closing
        closing = Task {
            await previous?.value
            // A second tap on the same row can wait here too.
            guard store.items.contains(where: { $0.id == obligation.id && !$0.isClosed }) else { return }
            if !isAnswer {
                leaving = TodayLeavingRow(row: row, index: index, word: word, isClosing: true)
            }
            let closed = await store.act(
                action,
                on: obligation.id,
                others: row.otherIDs,
                transport: environment.backend
            )
            takeFailure(for: row.id)
            guard closed else {
                if leaving?.isClosing == true { leaving = nil }
                if failure == nil {
                    failure = TodayRowFailure(rowID: row.id, text: "Another change is not finished. Try again.")
                }
                return
            }
            if replyID == row.id { replyID = nil }
            leaving = TodayLeavingRow(row: row, index: index, word: word, canUndo: !isAnswer)
        }
    }

    private func undo(_ row: TodayRow) {
        failure = nil
        Task {
            await store.undoLast(transport: environment.backend)
            takeFailure(for: row.id)
        }
    }

    private func copy(_ row: TodayRow) {
        guard let value = row.entry.obligation?.code?.value else { return }
        PlatformPasteboard.copy(value.filter { !$0.isWhitespace })
        PlatformAccessibility.announce("Copied")
        copiedID = row.id
        Task {
            try? await Task.sleep(for: .seconds(2))
            if copiedID == row.id { copiedID = nil }
        }
    }

    private func start(_ row: TodayRow) {
        guard let obligation = row.entry.obligation, let owner = environment.sessionStore.ownerID else { return }
        if let workID = obligation.workID {
            environment.navigation.openWork(id: workID, title: obligation.workTitle)
            return
        }
        failure = nil
        Task {
            guard owner == environment.sessionStore.ownerID else { return }
            let result = await store.startAlbatross(id: obligation.id, transport: environment.backend, homeVersion: obligation.updatedAt)
            guard owner == environment.sessionStore.ownerID, !Task.isCancelled else { return }
            takeFailure(for: row.id)
            guard let result, !result.created else { return }
            environment.navigation.openWork(id: result.workID, title: obligation.workTitle)
        }
    }

    private func toggleReply(_ row: TodayRow) {
        guard let obligation = row.entry.obligation else { return }
        guard replyID != row.id else {
            replyID = nil
            return
        }
        replyID = row.id
        guard drafts[row.id] == nil else { return }
        drafts[row.id] = TodayReplyDraft(status: .loading, body: "")
        Task {
            let prepared = await store.prepareDraft(id: obligation.id, transport: environment.backend)
            // The card says it in place: the person can still write the reply.
            store.clearActionError()
            guard drafts[row.id]?.status == .loading else { return }
            if let prepared {
                drafts[row.id] = TodayReplyDraft(status: .ready, body: prepared.body)
            } else {
                drafts[row.id] = TodayReplyDraft(status: .failed, body: "")
            }
        }
    }

    private func send(_ obligation: ObligationView, row: TodayRow, index: Int) {
        guard let body = drafts[row.id]?.body else { return }
        failure = nil
        sendingID = row.id
        Task {
            let sent = await store.sendReply(id: obligation.id, body: body, transport: environment.backend)
            sendingID = nil
            takeFailure(for: row.id)
            guard sent else { return }
            replyID = nil
            drafts[row.id] = nil
            leaving = TodayLeavingRow(row: row, index: index, word: "Replied")
        }
    }

    /// The store's line moves to the row, so the Needs you page does not show
    /// an old failure as an alert later.
    private func takeFailure(for rowID: String) {
        guard let text = store.actionError else { return }
        failure = TodayRowFailure(rowID: rowID, text: text)
        store.clearActionError()
    }

    private func draftBinding(_ rowID: String) -> Binding<String> {
        Binding(
            get: { drafts[rowID]?.body ?? "" },
            set: { drafts[rowID] = TodayReplyDraft(status: .ready, body: $0) }
        )
    }
}

/// The two questions that a row can ask before something leaves: the answer to
/// an invitation, and the start of work by Albatross.
private struct TodayRowQuestions: ViewModifier {
    @Binding var answering: TodayInvitationAnswer?
    @Binding var handingOff: TodayRow?
    let timezone: String?
    let onAnswer: (TodayInvitationAnswer) -> Void
    let onStart: (TodayRow) -> Void
    let onAsk: (TodayRow) -> Void

    func body(content: Content) -> some View {
        content
            .alert(
                answering?.row.entry.obligation?.title ?? "",
                isPresented: Binding(get: { answering != nil }, set: { if !$0 { answering = nil } }),
                presenting: answering
            ) { answer in
                Button(answer.verb) { onAnswer(answer) }
                Button("Cancel", role: .cancel) {}
            } message: { answer in
                Text(answer.message(timezone: timezone))
            }
            .alert(
                ItemWords.handOffQuestion,
                isPresented: Binding(get: { handingOff != nil }, set: { if !$0 { handingOff = nil } }),
                presenting: handingOff
            ) { row in
                Button(ItemWords.startWork) { onStart(row) }
                if row.entry.obligation?.hasMailThread == true {
                    Button(ItemWords.askInChat) { onAsk(row) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { row in
                Text("\(row.entry.obligation?.title ?? "")\n\n\(ItemWords.promise)")
            }
    }
}

/// One row. The text opens the item. A wide list has the actions at the
/// trailing edge, in one column. A narrow list has them under the text as
/// words, so Done is one tap and no row is a stack of boxes. Only the first
/// row's first action is solid.
private struct TodayNeedsYouRow: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .subheadline) private var primaryWidth: CGFloat = 92
    let row: TodayRow
    let words: TodayRowWords
    let buttons: [TodayRowButton]
    let isLead: Bool
    /// A row that is not due today: its first action stays neutral.
    let isQuiet: Bool
    let isBusy: Bool
    let beside: Bool
    let leavingWord: String?
    let remindOptions: [RemindTimes.Option]
    let canUndo: Bool
    let showReview: Bool
    let onReview: () -> Void
    let onOpen: () -> Void
    let onAction: (TodayRowAction) -> Void
    let onLater: (ObligationMillis) -> Void
    let onNotMine: () -> Void
    let onUndo: () -> Void

    /// The avatar and the room after it. The actions on a narrow list and the
    /// reply card start at the text.
    static let textInset: CGFloat = 44

    var body: some View {
        Group {
            if beside {
                HStack(alignment: .center, spacing: 16) {
                    textButton
                    actions
                }
                .padding(.vertical, 12)
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    textButton
                    wordActions
                        .padding(.leading, Self.textInset)
                }
                .padding(.top, 14)
                .padding(.bottom, 4)
            }
        }
        .transition(.opacity)
    }

    private var reason: String? {
        guard isLead, let item = row.entry.obligation, item.kind != .code,
              let why = item.why?.nilIfBlank, why != item.title, why != words.line else { return nil }
        return why
    }

    private var textButton: some View {
        Button(action: onOpen) {
            HStack(alignment: .top, spacing: 12) {
                lead
                VStack(alignment: .leading, spacing: 2) {
                    nameLine
                    if let code = words.code {
                        codeLine(code)
                    } else {
                        Text(words.line)
                            .font(TodayType.line)
                            .foregroundStyle(.primary)
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 6 : 2)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                        if let reason {
                            Text(reason)
                                .font(TodayType.detail)
                                .foregroundStyle(.secondary)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                                .multilineTextAlignment(.leading)
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .opacity(leavingWord == nil ? 1 : 0.6)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(TodayPage.accessibilityLabel(words) + (reason.map { ". " + $0 } ?? ""))
        .accessibilityHint("Opens the item")
        .accessibilityAddTraits(.isButton)
        .contextMenu { menu(hidesWords: false) }
    }

    /// The rest of the actions, in one order. The menu beside the words of a
    /// narrow row leaves out what already shows there.
    @ViewBuilder private func menu(hidesWords: Bool) -> some View {
        if let obligation = row.entry.obligation, !obligation.isClosed, leavingWord == nil {
            ForEach(buttons) { button in
                if button.isPrimary ? showReview : !hidesWords {
                    Button(button.title) { onAction(button.action) }
                }
            }
            if TodayPage.showsLater(row.entry) {
                ForEach(remindOptions) { option in
                    Button(option.label) { onLater(option.until) }
                }
            }
            if obligation.hasMailThread, let accountID = obligation.accountID, let threadID = obligation.threadID {
                Button(ItemWords.openMail) {
                    environment.navigation.openThread(accountID: accountID, threadID: threadID)
                }
            }
            // A sign-in code never goes to Albatross.
            if obligation.kind != .code {
                let startsWork = row.others.isEmpty && !buttons.contains { $0.action == .startInAlbatross }
                if startsWork {
                    if obligation.workID == nil {
                        Button(ItemWords.handOff) { onAction(.handOff) }
                    } else {
                        Button("Open work") { onAction(.startInAlbatross) }
                    }
                }
                // The hand-off question has this choice too.
                if obligation.hasMailThread, !startsWork || obligation.workID != nil {
                    Button(ItemWords.askInChat) { onAction(.askInChat) }
                }
            }
            Button(ItemWords.notMine, action: onNotMine)
        }
    }

    private var lead: some View {
        NeedsYouLeadView(lead: TodayPage.lead(for: row.entry))
            .overlay(alignment: .bottomTrailing) {
                if let badge = TodayPage.sourceBadge(for: row.entry) {
                    Image(systemName: badge)
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .background(Circle().fill(environment.theme.paperColor))
                        .overlay(Circle().strokeBorder(environment.theme.hairlineColor, lineWidth: 1))
                        // Past the avatar's edge, so the mark never covers the initials.
                        .offset(x: 9, y: 8)
                        .accessibilityHidden(true)
                }
            }
    }

    // One line while it fits. A long place puts the status on a line of its own.
    private var nameLine: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                nameAndPlace
                status
            }
            VStack(alignment: .leading, spacing: 2) {
                nameAndPlace
                status
                    .multilineTextAlignment(.leading)
            }
        }
    }

    private var nameAndPlace: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(words.name)
                .font(TodayType.name)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .layoutPriority(1)
            // The mark on the avatar names the source already.
            if !words.place.isEmpty, !row.others.isEmpty || TodayPage.sourceBadge(for: row.entry) == nil {
                Text(words.place)
                    .font(TodayType.detail)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder private var status: some View {
        if !words.status.isEmpty {
            switch words.statusTone {
            case .tag:
                Text(words.status)
                    .font(TodayType.name)
                    .foregroundStyle(environment.theme.accent2Color)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(
                        environment.theme.accent2Color.opacity(0.14),
                        in: RoundedRectangle(cornerRadius: 5, style: .continuous)
                    )
                    .fixedSize(horizontal: false, vertical: true)
            case .hot:
                Text(words.status)
                    .font(TodayType.name)
                    .foregroundStyle(environment.theme.accent2Color)
                    .fixedSize(horizontal: false, vertical: true)
            case .plain:
                Text(words.status)
                    .font(TodayType.detail)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func codeLine(_ code: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(code)
                .font(.title2.weight(.medium).monospacedDigit())
                .kerning(1.5)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text("Verification code")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    // MARK: - The actions

    @ViewBuilder private var actions: some View {
        if let leavingWord {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(leavingWord)
                    .font(TodayType.detail)
                    .foregroundStyle(.secondary)
                if canUndo {
                    Button("Undo", action: onUndo)
                        .buttonStyle(.bordered)
                        .actionShape()
                        .tint(environment.theme.accentColor)
                        .disabled(isBusy)
                }
            }
        } else {
            // Keep the primary action available at larger text sizes.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) { actionButtons }
                VStack(alignment: .leading, spacing: 8) { actionButtons }
            }
            .disabled(isBusy)
        }
    }

    // MARK: - The actions of a narrow list

    @ViewBuilder private var wordActions: some View {
        if leavingWord != nil {
            actions
                .frame(minHeight: 44)
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 20) {
                    firstWord
                    otherWords
                    Spacer(minLength: 0)
                    moreMenu
                }
                VStack(alignment: .leading, spacing: 0) {
                    firstWord
                    HStack(spacing: 20) {
                        otherWords
                        moreMenu
                    }
                }
            }
            .disabled(isBusy)
        }
    }

    @ViewBuilder private var firstWord: some View {
        if let first = buttons.first {
            let title = showReview ? "Review reply" : first.title
            let perform = { if showReview { onReview() } else { onAction(first.action) } }
            if isLead {
                Button(title, action: perform)
                    .buttonStyle(LeadWordStyle())
            } else {
                word(title, weight: .semibold, tint: environment.theme.accentColor, action: perform)
            }
        }
    }

    @ViewBuilder private var otherWords: some View {
        ForEach(buttons.dropFirst()) { button in
            word(button.title, action: { onAction(button.action) })
        }
    }

    private func word(
        _ title: String,
        weight: Font.Weight = .medium,
        tint: Color = Color.primary.opacity(0.72),
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(weight))
                .foregroundStyle(tint)
                .multilineTextAlignment(.leading)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                // At the largest sizes a long word pair wraps inside the page.
                .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    // MARK: - The actions of a wide list

    @ViewBuilder private var actionButtons: some View {
        if let primary = buttons.first {
            primaryButton(primary)
        }
        moreMenu
    }

    @ViewBuilder private var moreMenu: some View {
        if buttons.count > 1 || TodayPage.showsLater(row.entry) {
            Menu {
                menu(hidesWords: !beside)
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(beside ? Color.primary : Color.secondary)
                    .frame(width: 44, height: 44, alignment: beside ? .center : .trailing)
                    .contentShape(.rect)
            }
            .accessibilityLabel(ItemWords.more(words.line))
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .fixedSize()
        }
    }

    @ViewBuilder private func primaryButton(_ button: TodayRowButton) -> some View {
        let label = Text(showReview ? "Review reply" : button.title)
            .font(TodayType.name)
            .multilineTextAlignment(.center)
            .frame(minWidth: dynamicTypeSize.isAccessibilitySize ? nil : primaryWidth, minHeight: 28)
        let perform = { if showReview { onReview() } else { onAction(button.action) } }
        if isLead {
            Button(action: perform) { label }
                .buttonStyle(.borderedProminent)
                .actionShape()
                .tint(environment.theme.accentColor)
                .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
        } else {
            Button(action: perform) { label }
                .buttonStyle(.bordered)
                .actionShape()
                .tint(isQuiet ? Color.primary : environment.theme.accentColor)
                .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
        }
    }

}

/// The one solid action of a narrow list. The colour stays small beside the
/// text, and the touch is 44 points high.
private struct LeadWordStyle: ButtonStyle {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.white)
            .multilineTextAlignment(.leading)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(environment.theme.accentColor, in: Capsule())
            .opacity(configuration.isPressed ? 0.75 : isEnabled ? 1 : 0.5)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(.rect)
    }
}

/// The prepared draft under the row: a plain field, Send reply, Cancel.
private struct TodayReplyCard: View {
    @Environment(AppEnvironment.self) private var environment
    let obligation: ObligationView
    let draft: TodayReplyDraft?
    let isSending: Bool
    @Binding var text: String
    let onSend: () -> Void
    let onCancel: () -> Void

    private var isLoading: Bool { draft == nil || draft?.status == .loading }
    private var isBlank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("Draft reply")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(environment.theme.accentColor)
                Text("To \(obligation.asker)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            Divider()
            VStack(alignment: .leading, spacing: 10) {
                if isLoading {
                    Text("Preparing a draft…")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    if draft?.status == .failed {
                        Text("Could not prepare a draft. Write the reply here.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    TextEditor(text: $text)
                        .font(.body)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 96)
                        .accessibilityLabel("Draft reply")
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) {
                        controls
                        Spacer(minLength: 0)
                        footnote
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 10) { controls }
                        footnote
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
        }
        .background(environment.theme.elevatedColor, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(environment.theme.hairlineColor, lineWidth: 1)
        }
    }

    @ViewBuilder private var controls: some View {
        Button("Send reply", action: onSend)
            .buttonStyle(.borderedProminent)
            .actionShape()
            .tint(environment.theme.accentColor)
            .disabled(isSending || isLoading || isBlank)
        Button("Cancel", action: onCancel)
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .disabled(isSending)
    }

    private var footnote: some View {
        Text("Sends in the thread. Undo for 10 seconds.")
            .font(.caption)
            .foregroundStyle(.secondary)
    }
}

// MARK: - The schedule

/// The day as a short list: what passed, what runs, what is next, and the open
/// room between. Only what runs now has a fill.
private struct TodayScheduleSection: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openURL) private var openURL
    @ScaledMetric(relativeTo: .footnote) private var timeWidth: CGFloat = 66
    let events: [TodayScheduleEvent]
    let lines: [TodayScheduleLine]
    let onRetry: () async -> Void

    private var store: ProductStore { environment.store }
    private var timezone: String? { environment.needsYou.timezone }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TodayLiveHead(title: "Schedule", actionTitle: "Open calendar") {
                environment.navigation.openPrimaryView("calendar")
            }
            content
                .padding(.top, 8)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Schedule")
    }

    // Three states, never a spinner over an empty line: loading rows until the
    // first calendar read ends, the failure with a retry, else the day.
    @ViewBuilder private var content: some View {
        if let error = store.calendarError, !store.calendarDidLoad {
            TodayProblemLine(message: "Your calendar did not load.", detail: error, retry: onRetry)
        } else if !store.calendarDidLoad {
            BriefPlaceholderBars()
                .padding(.vertical, 8)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(TodayPage.allDayEvents(events)) { event in
                    Button { open(event) } label: {
                        Text(event.title)
                            .font(TodayType.detail)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("All day. Opens the event")
                }
                ForEach(lines) { line in
                    switch line {
                    case .open(_, let until):
                        openLine(until: until)
                    case .event(let event, let state):
                        eventLine(event, state: state)
                    }
                }
            }
        }
    }

    private func openLine(until: ObligationMillis) -> some View {
        HStack(spacing: 8) {
            Text("Free until \(TodayPage.clockLabel(until, timezone: timezone))")
                .font(TodayType.detail)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .layoutPriority(1)
            Rectangle()
                .fill(environment.theme.hairlineColor)
                .frame(height: 1)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 8)
    }

    private func eventLine(_ event: TodayScheduleEvent, state: TodayScheduleState) -> some View {
        let action = TodayPage.scheduleAction(
            state: state, callURL: event.summary?.conferenceURL,
            startsIn: event.startAt - NeedsYouClock.millis(.now)
        )
        // At the largest sizes the action stands under the event.
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        return layout {
            Button { open(event) } label: {
                eventLabel(event, state: state)
                    .padding(.vertical, state == .past ? 3 : 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityLabel(event, state: state))
            .accessibilityAddTraits(.isButton)
            if let action {
                Button(action.title) { run(action, on: event) }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(environment.theme.accentColor)
                    .buttonStyle(.plain)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(.rect)
                    .accessibilityLabel("\(action.title), \(event.title)")
            }
        }
        .padding(.horizontal, state == .now ? 8 : 0)
        .background {
            if state == .now {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(environment.theme.accentSoftColor)
            }
        }
        // The text stays on the column edge; the fill hangs outside it.
        .padding(.horizontal, state == .now ? -8 : 0)
        .contextMenu {
            if state != .past {
                Button(ItemWords.prepare) { run(.prepare, on: event) }
            }
            if event.summary?.conferenceURL?.scheme == "https", state != .past {
                Button(ItemWords.join) { run(.join, on: event) }
            }
            if event.summary != nil {
                Button(ItemWords.openEvent) { open(event) }
            }
        }
    }

    private func open(_ event: TodayScheduleEvent) {
        if let summary = event.summary { environment.navigation.openEvent(summary) }
    }

    private func run(_ action: TodayScheduleAction, on event: TodayScheduleEvent) {
        switch action {
        case .prepare:
            environment.startNow(ItemRequest.event(
                event.title, at: NeedsYouClock.date(event.startAt), timezone: timezone
            ))
        case .join:
            if let url = event.summary?.conferenceURL, url.scheme == "https" { openURL(url) }
        }
    }

    // At accessibility sizes the time sits over the title.
    @ViewBuilder private func eventLabel(_ event: TodayScheduleEvent, state: TodayScheduleState) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 2) {
                timeColumn(event, state: state)
                titleColumn(event, state: state)
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                timeColumn(event, state: state)
                    .frame(minWidth: timeWidth, alignment: .leading)
                titleColumn(event, state: state)
                Spacer(minLength: 0)
            }
        }
    }

    @ViewBuilder private func timeColumn(_ event: TodayScheduleEvent, state: TodayScheduleState) -> some View {
        let clock = TodayPage.clockLabel(event.startAt, timezone: timezone)
        switch state {
        case .now:
            Text("Now")
                .font(TodayType.name)
                .foregroundStyle(environment.theme.accentColor)
                .fixedSize()
        case .next:
            Text(clock)
                .font(TodayType.name.monospacedDigit())
                .foregroundStyle(.primary)
                .fixedSize()
        case .past, .later:
            Text(clock)
                .font(TodayType.detail.monospacedDigit())
                .foregroundStyle(.secondary)
                .fixedSize()
        }
    }

    private func titleColumn(_ event: TodayScheduleEvent, state: TodayScheduleState) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(event.title)
                .font(state == .past ? TodayType.detail : TodayType.line)
                .foregroundStyle(state == .past ? Color.secondary : Color.primary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            if let detail = detailLine(event, state: state) {
                Text(detail)
                    .font(TodayType.detail)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }

    private func detailLine(_ event: TodayScheduleEvent, state: TodayScheduleState) -> String? {
        switch state {
        case .now:
            return "Ends \(TodayPage.clockLabel(event.endAt, timezone: timezone))"
        case .next:
            return event.location ?? "Ends \(TodayPage.clockLabel(event.endAt, timezone: timezone))"
        case .past, .later:
            return nil
        }
    }

    private func accessibilityLabel(_ event: TodayScheduleEvent, state: TodayScheduleState) -> String {
        let clock = TodayPage.clockLabel(event.startAt, timezone: timezone)
        var parts = [event.title, clock]
        switch state {
        case .now: parts.insert("Now", at: 0)
        case .next: parts.insert("Next", at: 0)
        case .past, .later: break
        }
        if let detail = detailLine(event, state: state) { parts.append(detail) }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Worth knowing

/// At most two short facts from the morning. Most days can have none, and then
/// this takes no space.
private struct TodayWorthKnowingSection: View {
    @Environment(AppEnvironment.self) private var environment
    let facts: [WorthKnowingFact]

    var body: some View {
        let shown = Array(facts.prefix(TodayPage.worthKnowingLimit))
        if !shown.isEmpty {
            DisclosureGroup("Worth knowing") {
                ForEach(shown) { fact in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text("\(Text(fact.title).fontWeight(.medium).foregroundStyle(.primary)) \(fact.line)")
                            .font(TodayType.detail)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button(PrimaryTab.chat.title) {
                            environment.handOff(ItemRequest.fact(fact.title, line: fact.line), about: .global)
                        }
                        .font(TodayType.name)
                        .foregroundStyle(environment.theme.accentColor)
                        .buttonStyle(.plain)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                        .accessibilityLabel("Ask about \(fact.title)")
                    }
                }
            }
            .font(TodayType.name)
            .accessibilityElement(children: .contain)
        }
    }
}
