import QuickLook
import SwiftUI

// One message of an Albatross conversation: the user's words in the
// accent-soft turn, or an Albatross reply as plain text with its work line,
// its inserts, its questions, and its sources. The Chat tab and the
// Albatross thread share it. The host says which reply streams and which
// one is newest, so a token redraws one row and not the list (C7).
struct AssistantMessageRow: View {
    @Environment(AppEnvironment.self) private var environment
    // The thread this row renders inside, when it renders inside one: a note
    // to a run gets its receipt from it (docs/albatross-threads.md, T7).
    @Environment(\.workThread) private var workThread
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: AssistantChatModel
    let message: AssistantChatMessage
    /// The reply that streams now.
    var isStreamingReply = false
    /// The newest reply: the one with "Copy" and "Hold this" once it ends.
    var isLatestReply = false

    static let copyLabel = "Copy"
    static let copiedLabel = "Copied"
    static let holdLabel = "Hold this"
    static let keptLabel = "Kept"
    static let shareLabel = "Share"

    var body: some View {
        if model.isCurrentOwner {
            switch message.role {
            case .user:
                userTurn
            case .assistant:
                replyWithMenu
            }
        }
    }

    // MARK: - The user's turn

    private var userTurn: some View {
        VStack(alignment: .trailing, spacing: 4) {
            TrailingBubbleLayout(fraction: 0.8) {
                userBubble
            }
            if let thread = workThread, let receipt = thread.receipt(for: message) {
                noteReceipt(receipt, thread: thread)
            }
        }
    }

    /// The user's words, and under a hairline the files that went with them.
    private var userBubble: some View {
        VStack(alignment: .leading, spacing: 8) {
            if hasText {
                Text(message.text)
                    .font(.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            if !message.files.isEmpty {
                if hasText {
                    Rectangle()
                        .fill(environment.theme.hairlineColor)
                        .frame(height: 1)
                }
                ForEach(message.files) { file in
                    UserFileRow(file: file)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(
            environment.theme.accentSoftColor,
            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
    }

    /// The receipt under a note to a run, with "Send again" once.
    private func noteReceipt(_ receipt: NoteReceipt, thread: WorkThreadModel) -> some View {
        let message = message
        let sendAgain: (() -> Void)? = thread.canSendAgain(message)
            ? { Task { await thread.sendAgain(message) } }
            : nil
        return NoteReceiptView(receipt: receipt, onSendAgain: sendAgain)
    }

    // MARK: - The reply

    @ViewBuilder private var replyWithMenu: some View {
        if hasText {
            reply.contextMenu { replyMenu }
        } else {
            reply
        }
    }

    /// A link in the reply that leads into the app opens in the app.
    private var linkAction: OpenURLAction {
        AppLinks.action(navigation: environment.navigation)
    }

    private var reply: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(AssistantWorkLog.group(parts: message.parts)) { block in
                blockView(block)
            }
            if !message.sources.isEmpty {
                AssistantSourcesLine(sources: message.sources)
            }
            if isLatestReply { foot }
        }
        .environment(\.openURL, linkAction)
    }

    /// The bird stands at the foot of the newest reply. It flies while the
    /// reply comes, lands when the reply ends, and then the two actions show.
    private var foot: some View {
        HStack(alignment: .center, spacing: 12) {
            ConversationCompanion(working: isStreamingReply, size: 34)
            if isStreamingReply {
                if message.parts.isEmpty {
                    Text(AssistantWorkLine.workingText)
                        .font(environment.theme.displayType.displayItalicFont(size: 15))
                        .foregroundStyle(.secondary)
                }
            } else if showsActions {
                ReplyActions(
                    isHeld: isHeld,
                    isHolding: model.holdingMessageID == message.id,
                    onCopy: copy,
                    onHold: hold
                )
                .transition(.opacity)
            }
        }
        .frame(minHeight: 44)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: isStreamingReply)
    }

    @ViewBuilder private func blockView(_ block: AssistantTranscriptBlock) -> some View {
        switch block {
        case .text(let id, let text):
            RevealedMarkdownView(
                text: text,
                isLive: isStreamingReply && !message.endedTextIDs.contains(id)
            )
        case .reasoning(let reasoning):
            AssistantReasoningLine(reasoning: reasoning)
        case .workLog(_, let rows):
            AssistantWorkLogView(rows: rows, turnFinished: !isStreamingReply, sessionID: model.sessionID)
        case .card(_, let card, _):
            AssistantToolCardView(card: card, sessionID: model.sessionID)
        case .approval(let approval):
            AssistantApprovalCard(approval: approval) { approved in
                model.answerApproval(approval.id, approved: approved)
            }
            .disabled(model.isStreaming)
        case .question(let question):
            AssistantQuestionCard(question: question) { output in
                model.answerQuestion(question.id, output: output)
            }
            .disabled(model.isStreaming)
        }
    }

    @ViewBuilder private var replyMenu: some View {
        Button(Self.copyLabel, action: copy)
        Button(isHeld ? Self.keptLabel : Self.holdLabel, action: hold)
            .disabled(isHeld || model.holdingMessageID != nil || isStreamingReply)
        ShareLink(item: message.text) {
            Text(Self.shareLabel)
        }
    }

    private var hasText: Bool {
        !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var isHeld: Bool {
        model.heldMessageIDs.contains(message.id)
    }

    /// The actions show under the newest finished reply that carries text.
    private var showsActions: Bool {
        isLatestReply && !isStreamingReply && hasText
    }

    private func copy() {
        PlatformPasteboard.copy(message.text)
    }

    private func hold() {
        guard !isHeld else { return }
        Task {
            await model.holdReply(messageID: message.id, userText: userTextBefore, replyText: message.text)
        }
    }

    /// The person's message that produced this reply. It gives the capture the
    /// request as well as the answer.
    private var userTextBefore: String {
        guard let index = model.messages.firstIndex(where: { $0.id == message.id }) else { return "" }
        for candidate in model.messages[..<index].reversed() where candidate.role == .user {
            return candidate.text
        }
        return ""
    }
}

extension AssistantChatModel {
    /// The newest reply in the conversation. The host passes it to the rows.
    var latestReplyID: String? {
        messages.last(where: { $0.role == .assistant })?.id
    }
}

/// "Copy" and "Hold this" beside the bird, as text. Copy
/// reads "Copied" for a moment; Hold this becomes "Kept".
struct ReplyActions: View {
    let isHeld: Bool
    var isHolding = false
    let onCopy: () -> Void
    let onHold: () -> Void
    @State private var copied = false
    @State private var copiedReset: Task<Void, Never>?

    var body: some View {
        HStack(spacing: 18) {
            Button(copied ? AssistantMessageRow.copiedLabel : AssistantMessageRow.copyLabel) {
                onCopy()
                copied = true
                copiedReset?.cancel()
                copiedReset = Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    guard !Task.isCancelled else { return }
                    copied = false
                }
            }
            .accessibilityHint("Copies the reply")
            if isHolding {
                ProgressView().controlSize(.mini)
            }
            Button(isHeld ? AssistantMessageRow.keptLabel : AssistantMessageRow.holdLabel) {
                guard !isHeld else { return }
                onHold()
            }
            .disabled(isHeld || isHolding)
            .accessibilityHint("Keeps this reply as Work")
        }
        .buttonStyle(WordButtonStyle(alignment: .leading))
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
}

/// One file in the user's turn: the name and its size, as text. A tap opens
/// the file in the viewer, from this device's copy or a download.
struct UserFileRow: View {
    @Environment(AppEnvironment.self) private var environment
    let file: AssistantFilePart
    @State private var previewURL: URL?
    @State private var isLoading = false
    @State private var failed = false

    static let openHint = "Opens the file"
    static let unavailableText = "Could not open the file."

    var body: some View {
        Button {
            open()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(file.filename)
                    .font(.footnote.weight(.medium))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let size = file.size {
                    Text(ChatAttachmentRules.sizeText(size))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if isLoading {
                    ProgressView().controlSize(.mini)
                } else if failed {
                    Text(Self.unavailableText)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canOpen || isLoading)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityHint(canOpen ? Self.openHint : "")
        .quickLookPreview($previewURL)
    }

    private var canOpen: Bool { file.uploadID != nil }

    private var accessibilityLabel: String {
        file.size.map { "\(file.filename), \(ChatAttachmentRules.sizeText($0))" } ?? file.filename
    }

    private func open() {
        guard canOpen, !isLoading else { return }
        isLoading = true
        failed = false
        let backend = environment.backend
        Task {
            defer { isLoading = false }
            do {
                previewURL = try await ChatAttachmentCache.shared.localURL(for: file) { path in
                    try await backend.download(path: path)
                }
                failed = previewURL == nil
            } catch {
                guard !error.isCancellation else { return }
                failed = true
            }
        }
    }
}

/// Places its one subview at the trailing edge, no wider than a fraction of
/// the row. The user's turn uses it so a long message wraps at 80 percent
/// of the column on every screen.
struct TrailingBubbleLayout: Layout {
    var fraction: CGFloat = 0.8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
        let width = Self.width(proposal)
        let size = subview.sizeThatFits(ProposedViewSize(width: width * fraction, height: nil))
        return CGSize(width: width, height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
        let size = subview.sizeThatFits(ProposedViewSize(width: bounds.width * fraction, height: nil))
        subview.place(
            at: CGPoint(x: bounds.maxX - size.width, y: bounds.minY),
            anchor: .topLeading,
            proposal: ProposedViewSize(width: size.width, height: size.height)
        )
    }

    private static func width(_ proposal: ProposedViewSize) -> CGFloat {
        guard let width = proposal.width, width.isFinite else { return 320 }
        return width
    }
}

struct AssistantApprovalCard: View {
    @Environment(AppEnvironment.self) private var environment
    let approval: AssistantInlineApproval
    let onDecision: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(approval.title)
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
            if let description = approval.description {
                Text(description)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(approval.metadata) { row in
                LabeledContent(row.label, value: row.value)
                    .font(.caption)
            }
            if let message = approval.message {
                // All the words, never cut: a yes sends exactly this text.
                Divider()
                Text(message)
                    .font(.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                Divider()
            }
            if approval.hidesOutgoingWords, approval.decision == nil {
                Text(AssistantInlineApproval.hiddenWordsNote)
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let decision = approval.decision {
                Text(decision ? "Approved" : "Declined")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(decision ? .primary : .secondary)
                if let outcome = approval.outcome {
                    Text(outcome)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                // At a large text size the two answers stand one above the other.
                ViewThatFits(in: .horizontal) {
                    HStack { answers }
                    VStack(alignment: .leading) { answers }
                }
                #if os(iOS)
                .controlSize(.large)
                #endif
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .insetPanel(cornerRadius: 12)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var answers: some View {
        Button(approval.denyLabel) { onDecision(false) }
            .buttonStyle(.bordered)
            .actionShape()
        Button { onDecision(true) } label: {
            Text(approval.confirmLabel)
                .foregroundStyle(approval.destructive ? .white : ThemeStore.onAccentColor)
        }
        .buttonStyle(.borderedProminent)
        .actionShape()
        .tint(approval.destructive ? .red : environment.theme.accentColor)
        .disabled(approval.hidesOutgoingWords)
    }
}
