import SwiftUI
import UniformTypeIdentifiers

/// The one measure of the chat: the desk, the transcript, and the composer
/// stay inside it and center on a wide screen.
enum ChatLayout {
    static let measure: CGFloat = 680
    static let composerMeasure: CGFloat = 704
}

// A full-page conversation with Albatross. Before the first message, the
// desk: the bird and three offers from the user's own day. After it, the
// transcript: user turns in the accent-soft tint, replies as plain text with
// their work line and their inserts, the bird at the foot of the newest one,
// and one glass composer. The message row and the composer are shared with
// the Albatross thread.
struct AssistantChatView: View {
    @Environment(AppEnvironment.self) private var environment
    @Bindable var model: AssistantChatModel
    @State private var attachRequest: ComposerAttachSource?
    @State private var showsHistory = false
    @FocusState private var composerFocused: Bool
    @Environment(\.showsPlaceSwitch) private var showsPlaceSwitch

    static let newChatLabel = "New chat"
    static let historyLabel = "History"

    var body: some View {
        page
            .navigationTitle(model.conversationTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbarItems }
            .onAppear {
                // The offers show first. The keyboard comes only when the
                // person asked to write (the Ask bar of Home, Command-K).
                takeRequest()
                #if os(macOS)
                // A Mac has its keyboard already: the cursor waits in the bar.
                if !model.hasStarted, !model.presentsVoice { composerFocused = true }
                #endif
            }
            // Another conversation took the page, or the person asked to write
            // while Ask was open.
            .onChange(of: model.sessionID) { _, _ in takeRequest() }
            .onChange(of: model.composerFiles.count) { _, _ in model.clearHoldError() }
            .onChange(of: environment.navigation.wantsComposerFocus) { _, wants in
                if wants { takeRequest() }
            }
            .sheet(isPresented: $model.presentsVoice) {
                VoiceConversationView(model: model)
                    .id(model.sessionID)
            }
            .sheet(isPresented: $showsHistory) {
                AssistantHistorySheet(model: model) { session in
                    environment.keepDraft()
                    await model.restore(sessionID: session.id)
                    environment.returnDraft(to: model)
                    showsHistory = false
                }
            }
            .composerAttachmentSources(request: $attachRequest, files: $model.composerFiles)
    }

    private func takeRequest() {
        // Words that wait for this conversation stay above the new ones.
        if let words = environment.navigation.consumeComposerWords() {
            model.composerText = HoldUndo.restoredDraft(current: model.composerText, held: words)
        }
        if environment.navigation.consumeComposerFocus(), !model.presentsVoice { composerFocused = true }
    }

    private var page: some View {
        Group {
            if model.hasStarted {
                transcript
            } else {
                desk
            }
        }
        .background(environment.theme.paperColor)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.holdCards.isEmpty {
                VStack(spacing: 0) {
                    // The transcript shows these lines itself. A first Hold has
                    // no transcript, so they stand over the bar of the desk.
                    if !model.hasStarted { deskReceipts }
                    composer
                }
            } else {
                holdLanding
            }
        }
    }

    @ToolbarContentBuilder private var toolbarItems: some ToolbarContent {
        // On the phone the place switch stands here; the title is in History.
        if !showsPlaceSwitch {
            ToolbarItem(placement: .principal) {
                Text(model.conversationTitle)
                    .font(.headline)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 240)
            }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            // A chat about one mail has a way back to the open desk.
            if model.hasStarted || model.scope != .global {
                Button {
                    environment.startAssistantChat()
                } label: {
                    Label(Self.newChatLabel, systemImage: "square.and.pencil")
                }
            }
            Button {
                showsHistory = true
            } label: {
                Label(Self.historyLabel, systemImage: "clock")
            }
        }
    }

    // MARK: - The desk

    private var desk: some View {
        // The minutes to the next event move while the page is open.
        TimelineView(.periodic(from: .now, by: 30)) { context in
            ChatDeskView(
                desk: ChatDesk.forInbox(model.scope) ?? ChatDesk.make(
                    input: ChatDesk.Input(store: environment.store), now: context.date, calendar: deskCalendar
                ),
                listening: !model.composerText.isEmpty,
                progress: Double(model.composerText.count) / 60,
                onStart: start
            )
        }
    }

    /// The zone that Home uses for its times.
    private var deskCalendar: Calendar {
        var calendar = Calendar.autoupdatingCurrent
        if let zone = NeedsYouClock.safeTimeZone(environment.needsYou.timezone) { calendar.timeZone = zone }
        return calendar
    }

    /// An offer starts with the item that it names, and not only with the
    /// words: two mails can have one sender and one subject.
    private func start(_ offer: ChatDesk.Offer) {
        composerFocused = false
        switch offer.target {
        case .chat:
            environment.startNow(offer.ask, about: model.scope)
        case .mail(let route):
            environment.startNow(offer.ask, about: .mail(route, subject: offer.subject ?? offer.title))
        case .area(let id, let name):
            environment.startNow(offer.ask, about: AssistantChatScope(kind: .area, contextID: id, label: name))
        case .work(let id, let title):
            environment.navigation.openWork(id: id, title: title)
        }
    }

    // MARK: - The transcript

    private var transcript: some View {
        // Computed once for the list (C7): a token redraws the streaming row.
        let streaming = model.isStreaming
        let lastID = model.messages.last?.id
        let latestReplyID = model.latestReplyID
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                ForEach(model.messages) { message in
                    AssistantMessageRow(
                        model: model,
                        message: message,
                        isStreamingReply: streaming && message.id == lastID,
                        isLatestReply: message.id == latestReplyID
                    )
                }
                receipts
                footer
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            .frame(maxWidth: ChatLayout.measure, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder private var deskReceipts: some View {
        if !model.receipts.isEmpty || model.holdError != nil {
            VStack(alignment: .leading, spacing: 0) { receipts }
                .padding(.horizontal, 24)
                .padding(.vertical, 6)
                .frame(maxWidth: ChatLayout.measure, alignment: .leading)
                .frame(maxWidth: .infinity)
                .background(environment.theme.paperColor)
        }
    }

    @ViewBuilder private var receipts: some View {
        ForEach(model.receipts) { receipt in
            HoldReceiptRow(
                model: receipt,
                isUndoing: model.isUndoingHold,
                onOpen: { environment.navigation.openWork(id: receipt.id, title: receipt.title) },
                onUndo: undoAction(for: receipt)
            )
        }
        if let holdError = model.holdError {
            Text(holdError)
                .font(.footnote)
                .foregroundStyle(.red)
        }
    }

    @ViewBuilder private var footer: some View {
        if model.errorMessage != nil || model.canContinue {
            VStack(alignment: .leading, spacing: 8) {
                if let error = model.errorMessage {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                HStack {
                    if model.canRetry {
                        Button("Retry", action: model.retryLastTurn)
                            .buttonStyle(.bordered)
                            .actionShape()
                    }
                    if model.canContinue {
                        Button("Continue", action: model.continueResponse)
                            .buttonStyle(.bordered)
                            .actionShape()
                    }
                }
            }
        }
    }

    // MARK: - The composer

    private var composer: some View {
        AssistantComposer(
            model: model,
            draft: $model.composerText,
            pendingFiles: $model.composerFiles,
            focus: $composerFocused,
            onTalk: {
                composerFocused = false
                model.presentsVoice = true
            },
            onSubmit: submitDraft,
            onAttach: { attachRequest = $0 }
        )
    }

    /// The cards stand where the composer was, then travel to the Work rail.
    private var holdLanding: some View {
        VStack(spacing: 6) {
            ForEach(Array(model.holdCards.enumerated()), id: \.element.id) { index, card in
                HoldCard(model: card, phase: model.holdPhase, isWorking: model.isHolding)
                    .animation(
                        .easeIn(duration: HoldPhase.travelDuration).delay(Double(index) * 0.06),
                        value: model.holdPhase
                    )
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private var canSend: Bool {
        (!model.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.composerFiles.isEmpty)
            && !model.isUploading
    }

    /// Return follows the route. Ask sends to the chat. Hold makes Work and
    /// produces no reply.
    private func submitDraft() {
        guard canSend, !model.isStreaming, !model.isHolding else { return }
        if model.route == .hold {
            guard model.composerFiles.isEmpty else {
                model.refuseHoldWithFiles()
                return
            }
            let text = model.composerText
            model.composerText = ""
            Task {
                guard await !model.hold(text) else { return }
                // The words come back, under newer ones, with the same choice.
                model.composerText = HoldUndo.restoredDraft(current: model.composerText, held: text)
                model.presetRoute(.hold)
            }
            return
        }
        sendDraft()
    }

    /// Undo is only for a Hold from the bar. A kept reply has no bar text.
    private func undoAction(for receipt: HoldCardModel) -> (() -> Void)? {
        guard model.canUndoHold(receipt) else { return nil }
        return { undoHold(receipt) }
    }

    /// Undo archives the held Work. Then the text comes back to the bar on
    /// Ask, under a newer draft when there is one.
    private func undoHold(_ receipt: HoldCardModel) {
        Task {
            guard let text = await model.undoHold(receipt) else { return }
            model.composerText = HoldUndo.restoredDraft(current: model.composerText, held: text)
            model.presetRoute(.ask)
            composerFocused = true
        }
    }

    /// The draft and the files leave the bar once the turn has started. A
    /// failed upload keeps both, so the send control is the retry (C10).
    private func sendDraft() {
        guard canSend, !model.isStreaming else { return }
        model.clearHoldError()
        let text = model.composerText
        let files = model.composerFiles
        guard !files.isEmpty else {
            model.send(text)
            model.composerText = ""
            // The pin belonged to that message; the next one starts on Ask.
            model.clearRoute()
            return
        }
        Task {
            guard await model.sendDraft(text, attachments: files) else { return }
            if model.composerText == text { model.composerText = "" }
            model.composerFiles = []
            model.clearRoute()
        }
    }
}
