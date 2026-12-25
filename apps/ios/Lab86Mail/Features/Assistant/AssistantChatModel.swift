import Foundation
import Observation
#if canImport(UIKit)
import UIKit
#endif

/// The tool call behind a rendered card, kept so the transcript can carry the
/// card to history and back and so an artifact keeps one identity.
struct AssistantToolCardSource: Equatable, Sendable {
    let toolName: String
    let toolCallID: String
    let input: JSONValue?
    let output: JSONValue
}

enum AssistantChatPart: Identifiable, Equatable, Sendable {
    case text(id: String, String)
    case reasoning(AssistantReasoningPart)
    case toolRow(AssistantToolRow)
    case card(id: String, AssistantToolCard, source: AssistantToolCardSource?)
    case approval(AssistantInlineApproval)
    case question(AssistantQuestionPart)
    /// A file the user sent (a UIMessage `file` part). The user's turn
    /// draws it; the model reads it.
    case file(AssistantFilePart)

    var id: String {
        switch self {
        case .text(let id, _): id
        case .reasoning(let reasoning): reasoning.id
        case .toolRow(let row): row.id
        case .card(let id, _, _): id
        case .approval(let approval): approval.id
        case .question(let question): question.id
        case .file(let file): file.id
        }
    }
}

struct AssistantChatScope: Equatable, Sendable {
    enum Kind: String, Sendable {
        case global
        case area
        case work
    }

    let kind: Kind
    let contextID: String?
    let label: String?

    // nil keeps Area teaching. An empty selection means its whole inbox.
    var inboxLinkIDs: [String]? = nil
    // A reader shortcut references one message by ID. The subject is display
    // text only. History restores the saved transcript without reusing a new
    // selection from the reader.
    var mailThread: ThreadRoute? = nil

    static func mail(_ route: ThreadRoute, subject: String) -> Self {
        Self(kind: .global, contextID: nil, label: subject, mailThread: route)
    }

    var areaReference: JSONValue? {
        guard kind == .area, let contextID else { return nil }
        if let inboxLinkIDs {
            return .object(["mode": .string("inbox"), "areaId": .string(contextID),
                            "linkIds": .array(inboxLinkIDs.map(JSONValue.string))])
        }
        return .object(["mode": .string("area"), "areaId": .string(contextID)])
    }

    // Opening History always restores the saved scope, even when another
    // selection was attached to the composer. Only the server verifies mail.
    static func restored(from session: JSONValue, inboxName: String?) throws -> Self {
        guard let saved = session["scope"] else { return .global }
        guard let kind = Kind(rawValue: saved["kind"]?.stringValue ?? "") else {
            throw BackendError.invalidResponse
        }
        if kind == .global { return .global }
        guard let id = saved[kind == .area ? "areaId" : "workId"]?.stringValue?.nilIfBlank else {
            throw BackendError.invalidResponse
        }
        guard let selection = saved["inboxLinkIds"] else {
            return Self(kind: kind, contextID: id, label: kind == .area ? "Area" : "Work")
        }
        guard kind == .area, let inboxName, let values = selection.arrayValue else {
            throw BackendError.server(status: 409, message: "This mail selection changed. Select the conversations again.")
        }
        let links = values.compactMap(\.stringValue)
        guard links.count == values.count else { throw BackendError.invalidResponse }
        let label = links.isEmpty ? "\(inboxName) inbox" : "\(inboxName), \(links.count) selected"
        return Self(kind: .area, contextID: id, label: label, inboxLinkIDs: links)
    }

    static let global = AssistantChatScope(kind: .global, contextID: nil, label: nil)
}

struct AssistantInlineApproval: Identifiable, Equatable, Sendable {
    struct Metadata: Identifiable, Equatable, Sendable {
        let label: String
        let value: String
        var id: String { "\(label):\(value)" }
    }

    let id: String
    let toolCallID: String
    let toolName: String
    let input: JSONValue
    let usesApprovalResponse: Bool
    var title: String
    var description: String?
    var metadata: [Metadata]
    /// The words that go out, in full, when the call sends a mail.
    var message: String? = nil
    var confirmLabel: String
    var denyLabel: String
    var destructive: Bool
    var decision: Bool?
    /// What happened after the answer, such as a declined call.
    var outcome: String? = nil
    /// The server's `data-tool-approval` data, kept so a saved conversation
    /// reopens with the same card text.
    var summaryJSON: JSONValue? = nil

    /// Tools the server stops for approval (lib/ai/approval.ts). Their input
    /// is the tool's own input, so the card text comes from the server's
    /// `data-tool-approval` chunk, or from `gatedTitle` before it arrives.
    /// The same names as `APPROVAL_GATED_TOOLS` on the server.
    static let gatedTools: Set<String> = [
        "schedule_send", "calendar_create_event", "calendar_update_event",
        "calendar_delete_event", "calendar_delete_recurring_series", "calendar_rsvp_event",
        "cancel_scheduled", "delete_draft", "delete_smart_label", "forget",
        "calendar_unsubscribe_calendar", "tasks_delete_board", "tasks_delete_column",
        "unsubscribe_sender", "albatross_start_work",
    ]

    /// The gated tools whose action cannot be undone: the confirm reads red
    /// until the server's own intent arrives.
    static let destructiveGatedTools: Set<String> = [
        "calendar_delete_event", "calendar_delete_recurring_series", "cancel_scheduled",
        "delete_draft", "delete_smart_label", "forget", "calendar_unsubscribe_calendar",
        "tasks_delete_board", "tasks_delete_column", "unsubscribe_sender",
    ]

    static let declinedOutcome = "Declined. Albatross did not run this step."
    static let hiddenWordsNote =
        "The words of this mail do not show here, so you cannot schedule it yet. Cancel, and ask Albatross to show you the text first."

    /// True when a yes sends a mail and the card has no words of it. A mail
    /// that has no words says so in its own line.
    var hidesOutgoingWords: Bool {
        toolName == "schedule_send" && message == nil && !metadata.contains { $0.label == "Message" }
    }

    /// The parts of a scheduled mail that its words do not show. The server
    /// names them; an older answer does not, and then the call itself does.
    private static func outgoingParts(input: JSONValue, named: [Metadata]) -> [Metadata] {
        func isNamed(_ label: String) -> Bool { named.contains { $0.label == label } }
        var parts: [Metadata] = []
        let files = input["attachments"]?.arrayValue ?? []
        if !files.isEmpty, !isNamed("Files") {
            let names = files.compactMap { ($0["name"] ?? $0["url"])?.stringValue?.nilIfBlank }
            parts.append(Metadata(
                label: "Files",
                value: names.count == files.count ? names.joined(separator: ", ") : "\(files.count)"
            ))
        }
        if input["includeSignature"]?.boolValue != false, !isNamed("Signature") {
            parts.append(Metadata(label: "Signature", value: "Added below, if this mailbox has one"))
        }
        return parts
    }

    /// Reads a `data-tool-approval` chunk's data into the card.
    mutating func apply(summary data: JSONValue) {
        summaryJSON = data
        if let title = data["title"]?.stringValue?.nilIfBlank { self.title = title }
        description = data["description"]?.stringValue?.nilIfBlank
        metadata = (data["metadata"]?.arrayValue ?? []).compactMap { row in
            guard let label = row["label"]?.stringValue, let value = row["value"]?.stringValue else { return nil }
            return Metadata(label: label, value: value)
        }
        if toolName == "schedule_send" { metadata += Self.outgoingParts(input: input, named: metadata) }
        message = data["message"]?.stringValue?.nilIfBlank ?? Self.plainMessage(toolName: toolName, input: input)
        if let confirm = data["confirmLabel"]?.stringValue?.nilIfBlank { confirmLabel = confirm }
        if let deny = data["denyLabel"]?.stringValue?.nilIfBlank { denyLabel = deny }
        destructive = data["intent"]?.stringValue == "destructive"
    }

    /// The words of the call itself, for the time before the server's text
    /// arrives. The sender uses the HTML when there is any, so a mail with HTML
    /// has no plain words here.
    static func plainMessage(toolName: String, input: JSONValue) -> String? {
        guard toolName == "schedule_send", (input["html"]?.stringValue ?? "").isEmpty else { return nil }
        return input["body"]?.stringValue?.nilIfBlank
    }

    /// A short card title for a gated call, used until the server summary
    /// arrives and when a saved conversation reopens.
    static func gatedTitle(toolName: String, input: JSONValue) -> String {
        let event = input["title"]?.stringValue?.nilIfBlank
            ?? input["matchTitle"]?.stringValue?.nilIfBlank
            ?? "this event"
        let name = (input["name"] ?? input["label"] ?? input["title"])?.stringValue?.nilIfBlank
        switch toolName {
        case "albatross_start_work":
            return input["instruction"]?.stringValue?.nilIfBlank ?? "Start background work?"
        case "schedule_send":
            return "Schedule this email to \(input["to"]?.stringValue?.nilIfBlank ?? "the recipient")"
        case "calendar_create_event":
            return "Send invitations for “\(event)”"
        case "calendar_update_event":
            return "Update “\(event)”"
        case "calendar_delete_recurring_series":
            return "Delete the series “\(event)”"
        case "calendar_delete_event":
            return "Delete “\(event)”"
        case "calendar_rsvp_event":
            return "Answer the invitation to “\(event)”"
        case "calendar_unsubscribe_calendar":
            return name.map { "Unsubscribe from the calendar “\($0)”" } ?? "Unsubscribe from the calendar"
        case "cancel_scheduled":
            return "Cancel the scheduled send"
        case "delete_draft":
            return "Delete the draft"
        case "delete_smart_label":
            return name.map { "Delete the label “\($0)”" } ?? "Delete the label"
        case "forget":
            return "Forget this memory"
        case "tasks_delete_board":
            return name.map { "Delete the board “\($0)”" } ?? "Delete the board"
        case "tasks_delete_column":
            return name.map { "Delete the column “\($0)”" } ?? "Delete the column"
        case "unsubscribe_sender":
            let sender = (input["email"] ?? input["sender"] ?? input["from"])?.stringValue?.nilIfBlank
            return "Unsubscribe from \(sender ?? "this sender")"
        default:
            return "Approve this step"
        }
    }
}

struct AssistantChatSessionSummary: Identifiable, Sendable {
    let id: String
    let title: String
    let updatedAt: Date
    let scopeLabel: String?

    init?(json: JSONValue) {
        guard let id = json["_id"]?.stringValue else { return nil }
        self.id = id
        title = json["title"]?.stringValue?.nilIfBlank ?? "New chat"
        updatedAt = CalendarDateParser.date(json["updatedAt"]) ?? .distantPast
        let kind = json["scope"]?["kind"]?.stringValue
        scopeLabel = kind == "global" || kind == nil ? nil : kind?.capitalized
    }
}

struct AssistantChatMessage: Identifiable, Equatable, Sendable {
    enum Role: String, Sendable {
        case user
        case assistant
    }

    let id: String
    let role: Role
    // Ordered content: streamed text, reasoning, tool rows, designed cards,
    // and questions, in arrival order.
    var parts: [AssistantChatPart]
    // Web or connector sources the reply cited.
    var sources: [AssistantSourceLink] = []
    var endedTextIDs: Set<String> = []
    /// `metadata.createdAt`: when the message was made. The Albatross thread
    /// sorts on it; a message without one comes from an earlier chat.
    var createdAt: Date? = nil

    /// A note to a run (docs/albatross-threads.md, T7): the run it went to,
    /// and whether it restarted a stopped run. `metadata.steer` on the wire.
    /// The message id is the note id the run's `notes` carry.
    struct SteerNote: Equatable, Sendable {
        let runID: String
        let redirect: Bool
    }

    var steer: SteerNote? = nil

    init(id: String, role: Role, text: String = "", parts: [AssistantChatPart]? = nil) {
        self.id = id
        self.role = role
        self.parts = parts ?? (text.isEmpty ? [] : [.text(id: id + "-t0", text)])
    }

    var text: String {
        parts.compactMap { part in
            if case .text(_, let text) = part { return text }
            return nil
        }.joined(separator: "\n\n")
    }

    /// Tool rows, questions, and cards count as content: a turn that only ran
    /// tools still shows its work log.
    var isVisuallyEmpty: Bool {
        parts.allSatisfy { part in
            switch part {
            case .text(_, let text):
                return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .reasoning(let reasoning):
                return reasoning.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            default:
                return false
            }
        }
    }

    var toolRows: [AssistantToolRow] {
        parts.compactMap { part in
            if case .toolRow(let row) = part { return row }
            return nil
        }
    }

    /// The runs this message started: an `albatross_handle_step` row whose
    /// shape is `step_run` with action started or resumed. The thread renders
    /// those runs inside this message, not again in the merged list.
    var startedRunIDs: [String] {
        toolRows.compactMap { row in
            guard let shape = row.shape?.stepRun, shape.rendersRunInline else { return nil }
            return shape.runID
        }
    }

    /// Epoch milliseconds of `createdAt`, for the timeline merge.
    var createdAtMilliseconds: Double? {
        createdAt.map { ($0.timeIntervalSince1970 * 1_000).rounded() }
    }
}

// One intent conversation with the Albatross agent. Streams the server's
// UI-message event stream from /api/agent and saves the transcript through
// /api/chats so the conversation also appears in the web product's history.
@MainActor
@Observable
final class AssistantChatModel {
    private(set) var sessionID: String
    /// What waits in the bar of Ask. The conversation holds it, so a look at
    /// Home or the Inbox does not lose a half-written request.
    var composerText = ""
    var composerFiles: [ComposeAttachment] = []
    private(set) var scope: AssistantChatScope
    private(set) var messages: [AssistantChatMessage] = []
    private(set) var isStreaming = false
    var presentsVoice = false
    var voiceBriefing = false
    /// The document open in a Work thread's document mode, sent with every
    /// turn while it is open (docs/albatross-document-handoff.md, D5).
    var documentAttachment: DocumentContextAttachment?
    private(set) var isUploading = false
    private(set) var errorMessage: String?
    private(set) var lastFailedUserText: String?
    private(set) var canContinue = false
    var canRetry: Bool { lastFailedUserText != nil || lastFailedApprovalID != nil }
    /// The `updatedAt` of the stored copy this transcript started from. A save
    /// of a Work thread sends it, so the server merges two devices instead of
    /// one overwriting the other. Zero for a new thread.
    private(set) var baseUpdatedAt: Double = 0
    /// True once a Work thread was read from the server (even when empty).
    private(set) var threadLoaded = false

    // The bar route, the Hold landing, and the receipts. Receipts are client
    // state; a Hold never writes a chat message.
    private(set) var route: BarRoute = .ask
    private(set) var routePinned = false
    /// True while the Albatross thread has a run that takes notes. The Chat
    /// tab never sets it.
    private(set) var runRouteAvailable = false
    private(set) var holdCards: [HoldCardModel] = []
    private(set) var holdPhase: HoldPhase = .collapse
    private(set) var isHolding = false
    private(set) var holdError: String?
    private(set) var receipts: [HoldCardModel] = []
    private(set) var heldMessageIDs: Set<String> = []
    private(set) var holdingMessageID: String?
    private(set) var isUndoingHold = false
    // Each Hold from the bar, by the id of every Work it made. A kept reply
    // has no entry, so its receipt shows no Undo.
    private var undoableHolds: [String: HeldBarText] = [:]
    private var routeTask: Task<Void, Never>?

    private let backend: BackendClient
    private let baseURL: URL?
    private let session: URLSession
    private let tokenProvider: @Sendable () async throws -> String
    // Inline email drafts live in their own owner so they outlive this
    // conversation object, the chat tab, and a relaunch.
    private let draftStore: AssistantDraftStore?
    // A conversation belongs to its original session. Never relabel a late
    // restored or streamed draft with whoever is signed in when it arrives.
    private let chatOwnerID: String?
    private let ownerIDProvider: @MainActor () -> String?
    var isCurrentOwner: Bool { ownerIDProvider() == chatOwnerID }
    private var streamTask: Task<Void, Never>?
    private var activeReplyID: String?
    // toolCallId → toolName; the output chunk carries only the call id.
    private var toolNamesByCallID: [String: String] = [:]
    private var approvalInputsByCallID: [String: JSONValue] = [:]
    private var partCounter = 0
    private var uploadContext = ""
    private var currentApprovalContinuationID: String?
    private var lastFailedApprovalID: String?
    // True while the current turn resumes the last user message (Continue or
    // Retry). The server then reuses that message's run, so its step dedupe
    // keeps completed actions from running again (AI-1).
    private(set) var resumesLastTurn = false
    /// Wall clock for row and reasoning timestamps. Tests pin it.
    var clock: @MainActor () -> Date = { Date() }
    /// A Work thread reply this device lost (the app left, the network
    /// dropped): the server finishes it, and the thread reads the saved copy
    /// when the app returns (C1). `restoreWorkThread` clears it.
    private(set) var needsServerCopy = false
    /// The server's id for a reply this client named first: the `start`
    /// event renames the message, and later events still arrive under the
    /// local id (C2).
    private var renamedReplyIDs: [String: String] = [:]
    /// True once the watchdog ended a quiet stream (C6).
    private var streamStalled = false
    private var lastStreamEventAt: Date?
    /// The server sends a heartbeat every 15 s; a stream quiet for this long
    /// has stalled.
    static let streamIdleLimit: TimeInterval = 45
    static let stalledErrorText = "Albatross stopped answering. Retry to continue."
    static let detachedReplyText = "This reply finishes on the server. It shows here when you come back."
    static let attachedFilesText = "Use the attached file(s)."
    /// An empty completion (no tokens, no error) is a model hiccup. The web
    /// retries it without a word; here once, then the person decides.
    static let emptyReplyRetryLimit = 1
    static let emptyReplyText = "Albatross did not answer. Try again."
    private(set) var emptyReplyRetries = 0

    static func uploadErrorText(count: Int, detail: String) -> String {
        "Could not upload \(count == 1 ? "the file" : "the \(count) files"): \(detail)"
    }

    init(
        backend: BackendClient,
        baseURL: URL?,
        scope: AssistantChatScope = .global,
        sessionID: String? = nil,
        session: URLSession = .shared,
        tokenProvider: (@Sendable () async throws -> String)? = nil,
        draftStore: AssistantDraftStore? = nil,
        ownerIDProvider: @escaping @MainActor @Sendable () -> String? = { nil }
    ) {
        let ownerID = ownerIDProvider()
        let chatBackend = backend.bound(to: ownerID, currentOwner: ownerIDProvider)
        self.backend = chatBackend
        self.baseURL = baseURL
        self.scope = scope
        self.session = session
        self.tokenProvider = {
            if let tokenProvider { return try await tokenProvider() }
            return try await chatBackend.accessToken()
        }
        self.draftStore = draftStore
        self.chatOwnerID = ownerID
        self.ownerIDProvider = ownerIDProvider
        self.sessionID = sessionID
            ?? "ios-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    var hasStarted: Bool { !messages.isEmpty }

    /// A chat about one mail or one area that nobody wrote in yet.
    var isUnusedScopedChat: Bool {
        scope != .global && !hasStarted && composerFiles.isEmpty
            && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The name of this conversation for a draft that waits. A conversation
    /// that nobody started has no lasting id, so its subject names it.
    var draftKey: String {
        if hasStarted { return "chat:\(sessionID)" }
        if let mail = scope.mailThread { return "ask:mail:\(mail.accountID):\(mail.threadID)" }
        return "ask:\(scope.kind):\(scope.contextID ?? "")"
    }

    func send(_ raw: String, attachments: [ComposeAttachment] = []) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (!text.isEmpty || !attachments.isEmpty), !isStreaming, !isUploading else { return }
        if !attachments.isEmpty {
            isUploading = true
            Task { [weak self] in
                _ = await self?.stageAndSend(text: text, attachments: attachments)
            }
            return
        }
        beginSend(text.isEmpty ? Self.attachedFilesText : text)
    }

    /// The composer's send. True once the turn started, so the host clears
    /// its draft. A failed upload returns false with the error set; the
    /// draft and the files stay in the host for the next try (C10).
    func sendDraft(_ raw: String, attachments: [ComposeAttachment] = []) async -> Bool {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (!text.isEmpty || !attachments.isEmpty), !isStreaming, !isUploading else { return false }
        guard !attachments.isEmpty else {
            beginSend(text)
            return true
        }
        isUploading = true
        return await stageAndSend(text: text, attachments: attachments)
    }

    private func beginSend(_ text: String, files: [AssistantFilePart] = []) {
        errorMessage = nil
        lastFailedUserText = nil
        lastFailedApprovalID = nil
        currentApprovalContinuationID = nil
        resumesLastTurn = false
        canContinue = false
        emptyReplyRetries = 0
        needsServerCopy = false
        var userMessage = AssistantChatMessage(id: Self.newMessageID(), role: .user, text: text)
        userMessage.parts.append(contentsOf: files.map { AssistantChatPart.file($0) })
        userMessage.createdAt = clock()
        messages.append(userMessage)
        let replyID = appendAssistantReply()
        streamTask = Task { [weak self] in
            await self?.streamReply(into: replyID)
        }
    }

    func retryLastTurn() {
        guard !isStreaming, !isUploading else { return }
        errorMessage = nil
        if let approvalID = lastFailedApprovalID {
            beginApprovalContinuation(approvalID: approvalID)
        } else if lastFailedUserText != nil {
            // The failed user message is still the last one. Send it again
            // as a continuation; a second copy would start a new run.
            beginContinuation()
        }
    }

    func continueResponse() {
        guard !isStreaming, !isUploading else { return }
        beginContinuation()
    }

    /// Resumes the turn of the last user message without adding a new one.
    private func beginContinuation() {
        guard messages.contains(where: { $0.role == .user }) else { return }
        errorMessage = nil
        lastFailedUserText = nil
        lastFailedApprovalID = nil
        currentApprovalContinuationID = nil
        resumesLastTurn = true
        canContinue = false
        needsServerCopy = false
        let replyID = appendAssistantReply()
        streamTask = Task { [weak self] in
            await self?.streamReply(into: replyID)
        }
    }

    func answerApproval(_ approvalID: String, approved: Bool) {
        guard !isStreaming, !isUploading else { return }
        for messageIndex in messages.indices {
            for partIndex in messages[messageIndex].parts.indices {
                guard case .approval(var approval) = messages[messageIndex].parts[partIndex],
                      approval.id == approvalID else { continue }
                approval.decision = approved
                messages[messageIndex].parts[partIndex] = .approval(approval)
                beginApprovalContinuation(approvalID: approvalID)
                return
            }
        }
    }

    /// Records the answer to an `ask_*` question and resumes the turn. The
    /// answer travels as the tool output of that call, the way the web's
    /// `addToolResult` does it.
    func answerQuestion(_ questionID: String, output: JSONValue) {
        guard !isStreaming, !isUploading else { return }
        for messageIndex in messages.indices {
            for partIndex in messages[messageIndex].parts.indices {
                guard case .question(var question) = messages[messageIndex].parts[partIndex],
                      question.id == questionID, !question.isAnswered else { continue }
                question.answer = output
                messages[messageIndex].parts[partIndex] = .question(question)
                beginApprovalContinuation(approvalID: questionID)
                return
            }
        }
    }

    private func beginApprovalContinuation(approvalID: String) {
        errorMessage = nil
        lastFailedUserText = nil
        lastFailedApprovalID = nil
        resumesLastTurn = false
        currentApprovalContinuationID = approvalID
        canContinue = false
        needsServerCopy = false
        let replyID = appendAssistantReply()
        streamTask = Task { [weak self] in
            await self?.streamReply(into: replyID)
        }
    }

    /// Opens the assistant turn that stream events fill in.
    @discardableResult
    func appendAssistantReply() -> String {
        let reply = AssistantChatMessage(id: Self.newMessageID(), role: .assistant, text: "")
        messages.append(reply)
        isStreaming = true
        activeReplyID = reply.id
        return reply.id
    }

    func stop() {
        streamTask?.cancel()
        streamTask = nil
        canContinue = true
        finishStreaming()
        activeReplyID = nil
        // A Work thread reply also runs on the server after the app leaves
        // (docs/albatross-threads.md, T11): stop it there too.
        if WorkThreadSession.isThreadID(sessionID) {
            let body: JSONValue = .object(["sessionId": .string(sessionID)])
            Task { _ = try? await backend.post(path: Self.agentStopPath, body: body) }
        }
        Task { await persistTranscript() }
    }

    static let agentStopPath = "/api/agent/stop"

    /// A note to the run that works (docs/albatross-threads.md, T7): a user
    /// message with `metadata.steer`, saved with the thread, and no chat
    /// turn. The message id is the note id.
    func appendSteerMessage(_ text: String, id: String, runID: String, redirect: Bool) {
        var message = AssistantChatMessage(id: id, role: .user, text: text)
        message.createdAt = clock()
        message.steer = AssistantChatMessage.SteerNote(runID: runID, redirect: redirect)
        messages.append(message)
        Task { await persistTranscript() }
    }

    private func streamReply(into localReplyID: String) async {
        // The reply keeps going after the app leaves the foreground, within
        // the system's allowance (C1).
        let lease = BackgroundStreamLease()
        defer { lease.end() }
        streamStalled = false
        lastStreamEventAt = clock()
        let watchdog = Task { [weak self] in await self?.watchStream(localReplyID: localReplyID) }
        defer { watchdog.cancel() }
        do {
            guard let baseURL, let url = URL(string: "/api/agent", relativeTo: baseURL)?.absoluteURL else {
                throw BackendError.configuration
            }
            let token = try await tokenProvider()
            guard isCurrentOwner, !token.isEmpty else { throw BackendError.unauthorized }

            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.timeoutInterval = 300
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue(TimeZone.current.identifier, forHTTPHeaderField: "x-user-timezone")
            request.httpBody = try JSONEncoder().encode(requestBody())
            uploadContext = ""

            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse else { throw BackendError.invalidResponse }
            guard (200..<300).contains(http.statusCode) else {
                if http.statusCode == 401 { throw BackendError.unauthorized }
                throw BackendError.server(
                    status: http.statusCode,
                    message: HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
                )
            }

            for try await line in bytes.lines {
                guard isCurrentOwner, !Task.isCancelled else { break }
                // Any line, a heartbeat or a blank keep-alive, feeds the watchdog.
                lastStreamEventAt = clock()
                guard line.hasPrefix("data:") else { continue }
                let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                guard !payload.isEmpty, payload != "[DONE]" else { continue }
                guard let data = payload.data(using: .utf8),
                      let event = try? JSONDecoder().decode(JSONValue.self, from: data) else { continue }
                apply(event: event, to: localReplyID)
            }
            if streamStalled { throw StreamStalledError() }
        } catch {
            let replyID = currentReplyID(localReplyID)
            if streamStalled || error is StreamStalledError {
                if activeReplyID == replyID { failTurn(message: Self.stalledErrorText) }
            } else if error.isCancellation {
                // A stopped turn keeps whatever text already arrived.
            } else if activeReplyID == replyID {
                if WorkThreadSession.isThreadID(sessionID), Self.isTransportError(error) {
                    // The server finishes a thread reply on its own; the
                    // thread reads the saved copy on return (C1).
                    needsServerCopy = true
                    errorMessage = Self.detachedReplyText
                } else {
                    failTurn(message: (error as? BackendError)?.errorDescription ?? error.localizedDescription)
                }
            }
        }
        let replyID = currentReplyID(localReplyID)
        renamedReplyIDs[localReplyID] = nil
        guard activeReplyID == replyID else { return }
        let approvalID = currentApprovalContinuationID
        let endedEmpty = errorMessage == nil && !canContinue && !needsServerCopy
            && messages.first(where: { $0.id == replyID })?.isVisuallyEmpty == true
        finishStreaming()
        activeReplyID = nil
        // A detached thread reply is the server's to save.
        guard isCurrentOwner, !needsServerCopy else { return }
        if endedEmpty, !retryEmptyReply(approvalID: approvalID) {
            errorMessage = Self.emptyReplyText
            if let approvalID {
                lastFailedApprovalID = approvalID
            } else {
                lastFailedUserText = messages.last(where: { $0.role == .user })?.text
            }
        } else if endedEmpty {
            return
        }
        await persistTranscript()
    }

    /// Runs the same turn again after an empty completion, once. False when
    /// the retry is spent or there is nothing to resume.
    private func retryEmptyReply(approvalID: String?) -> Bool {
        guard emptyReplyRetries < Self.emptyReplyRetryLimit,
              messages.contains(where: { $0.role == .user }) else { return false }
        emptyReplyRetries += 1
        if let approvalID {
            beginApprovalContinuation(approvalID: approvalID)
        } else {
            beginContinuation()
        }
        return true
    }

    private struct StreamStalledError: Error {}

    /// A network failure, as against a server answer or a configuration gap.
    static func isTransportError(_ error: Error) -> Bool {
        error is URLError
    }

    static func streamIsStalled(lastEventAt: Date, now: Date, limit: TimeInterval = streamIdleLimit) -> Bool {
        now.timeIntervalSince(lastEventAt) > limit
    }

    /// Ends a turn whose stream has gone quiet past the idle limit (C6).
    private func watchStream(localReplyID: String) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, activeReplyID == currentReplyID(localReplyID),
                  let last = lastStreamEventAt else { return }
            if Self.streamIsStalled(lastEventAt: last, now: clock()) {
                streamStalled = true
                streamTask?.cancel()
                return
            }
        }
    }

    /// The turn ended with an error: the message, and what Retry resumes.
    private func failTurn(message: String) {
        errorMessage = message
        if let approvalID = currentApprovalContinuationID {
            lastFailedApprovalID = approvalID
            lastFailedUserText = nil
        } else {
            lastFailedUserText = messages.last(where: { $0.role == .user })?.text
        }
        if let lastAssistant = messages.last(where: { $0.role == .assistant }) {
            canContinue = !lastAssistant.isVisuallyEmpty
        }
    }

    private func currentReplyID(_ localReplyID: String) -> String {
        renamedReplyIDs[localReplyID] ?? localReplyID
    }

    /// The server names the reply in its `start` event (C2): the message
    /// takes that id, so a Work thread saved there and on this device is one
    /// message, not two.
    private func adoptServerID(_ serverID: String, for localID: String, at index: Int) {
        let local = messages[index]
        var renamed = AssistantChatMessage(id: serverID, role: local.role, parts: local.parts)
        renamed.sources = local.sources
        renamed.endedTextIDs = local.endedTextIDs
        renamed.createdAt = local.createdAt
        renamed.steer = local.steer
        messages[index] = renamed
        renamedReplyIDs[localID] = serverID
        activeReplyID = serverID
    }

    /// One UI-message stream event. The network reader is the only production
    /// caller; tests feed the same events to exercise the same transitions.
    func apply(event: JSONValue, to localReplyID: String) {
        guard isCurrentOwner else { return }
        let replyID = currentReplyID(localReplyID)
        guard let type = event["type"]?.stringValue,
              activeReplyID == replyID,
              let index = messages.firstIndex(where: { $0.id == replyID }) else { return }
        switch type {
        case "start", "message-metadata":
            if type == "start", let serverID = event["messageId"]?.stringValue?.nilIfBlank,
               serverID != replyID, !messages.contains(where: { $0.id == serverID }) {
                adoptServerID(serverID, for: localReplyID, at: index)
            }
            // The server stamps the reply's time in the stream start chunk.
            if let created = Self.transcriptTimestamp(event["messageMetadata"]?["createdAt"]) {
                messages[index].createdAt = created
            }
        case "text-start":
            partCounter += 1
            let id = event["id"]?.stringValue.map { "\(replyID)-text-\($0)" } ?? "\(replyID)-t\(partCounter)"
            messages[index].parts.append(.text(id: id, ""))
        case "text-delta":
            guard let delta = event["delta"]?.stringValue else { return }
            let expectedID = event["id"]?.stringValue.map { "\(replyID)-text-\($0)" }
            if let partIndex = messages[index].parts.lastIndex(where: { part in
                if case .text(let id, _) = part { return expectedID == nil || id == expectedID }
                return false
            }), case .text(let id, let existing) = messages[index].parts[partIndex] {
                messages[index].parts[partIndex] = .text(id: id, existing + delta)
            } else {
                partCounter += 1
                messages[index].parts.append(.text(id: expectedID ?? "\(replyID)-t\(partCounter)", delta))
            }
        case "text-end":
            if let streamID = event["id"]?.stringValue {
                messages[index].endedTextIDs.insert("\(replyID)-text-\(streamID)")
            } else if let part = messages[index].parts.last, case .text(let id, _) = part {
                messages[index].endedTextIDs.insert(id)
            }
        case "reasoning-start":
            partCounter += 1
            let id = event["id"]?.stringValue ?? "r\(partCounter)"
            messages[index].parts.append(
                .reasoning(AssistantReasoningPart(id: "\(replyID)-reasoning-\(id)", text: "", startedAt: clock()))
            )
        case "reasoning-delta":
            guard let delta = event["delta"]?.stringValue else { return }
            let id = event["id"]?.stringValue.map { "\(replyID)-reasoning-\($0)" }
            if let partIndex = reasoningIndex(in: index, id: id),
               case .reasoning(var reasoning) = messages[index].parts[partIndex] {
                reasoning.text += delta
                messages[index].parts[partIndex] = .reasoning(reasoning)
            } else {
                partCounter += 1
                messages[index].parts.append(
                    .reasoning(AssistantReasoningPart(
                        id: id ?? "\(replyID)-reasoning-\(partCounter)",
                        text: delta,
                        startedAt: clock()
                    ))
                )
            }
        case "reasoning-end":
            let id = event["id"]?.stringValue.map { "\(replyID)-reasoning-\($0)" }
            guard let partIndex = reasoningIndex(in: index, id: id),
                  case .reasoning(var reasoning) = messages[index].parts[partIndex] else { return }
            reasoning.endedAt = clock()
            messages[index].parts[partIndex] = .reasoning(reasoning)
        case "tool-input-start":
            guard let callID = event["toolCallId"]?.stringValue,
                  let name = event["toolName"]?.stringValue else { return }
            toolNamesByCallID[callID] = name
            // Questions render as forms once their input is complete; they
            // never take a row.
            guard !name.hasPrefix("ask_") else { return }
            if rowIndex(in: index, callID: callID) == nil {
                messages[index].parts.append(
                    .toolRow(AssistantToolRow(callID: callID, toolName: name, startedAt: clock()))
                )
            }
        case "tool-input-delta":
            guard let callID = event["toolCallId"]?.stringValue,
                  let delta = event["inputTextDelta"]?.stringValue,
                  let partIndex = rowIndex(in: index, callID: callID),
                  case .toolRow(var row) = messages[index].parts[partIndex] else { return }
            row.inputText += delta
            messages[index].parts[partIndex] = .toolRow(row)
        case "tool-input-available":
            guard let callID = event["toolCallId"]?.stringValue else { return }
            let name = event["toolName"]?.stringValue ?? toolNamesByCallID[callID] ?? "tool"
            toolNamesByCallID[callID] = name
            let input = event["input"] ?? .object([:])
            approvalInputsByCallID[callID] = input
            if name == "ask_approval" {
                if !Self.containsApproval(callID: callID, in: messages[index].parts) {
                    messages[index].parts.append(
                        .approval(
                            Self.makeApproval(
                                id: "approval-\(callID)",
                                callID: callID,
                                toolName: name,
                                input: input,
                                usesApprovalResponse: false
                            )
                        )
                    )
                }
            } else if let kind = AssistantQuestionPart.kind(forToolName: name) {
                if !Self.containsQuestion(callID: callID, in: messages[index].parts) {
                    messages[index].parts.append(
                        .question(AssistantQuestionPart(
                            id: "question-\(callID)",
                            toolCallID: callID,
                            kind: kind,
                            input: input,
                            answer: nil,
                            toolName: name
                        ))
                    )
                }
            } else if let partIndex = rowIndex(in: index, callID: callID),
                      case .toolRow(var row) = messages[index].parts[partIndex] {
                row.input = input
                row.toolName = name
                messages[index].parts[partIndex] = .toolRow(row)
            } else if !name.hasPrefix("ask_") {
                messages[index].parts.append(
                    .toolRow(AssistantToolRow(callID: callID, toolName: name, input: input, startedAt: clock()))
                )
            }
        case "tool-approval-request":
            guard let approvalID = event["approvalId"]?.stringValue,
                  let callID = event["toolCallId"]?.stringValue,
                  let input = approvalInputsByCallID[callID] else { return }
            let approval = Self.makeApproval(
                id: approvalID, callID: callID,
                toolName: toolNamesByCallID[callID] ?? "ask_approval",
                input: input, usesApprovalResponse: true
            )
            if let existing = messages[index].parts.firstIndex(where: { part in
                if case .approval(let value) = part { return value.toolCallID == callID }
                return false
            }) {
                messages[index].parts[existing] = .approval(approval)
            } else {
                messages[index].parts.removeAll { part in
                    if case .toolRow(let row) = part { return row.callID == callID }
                    return false
                }
                messages[index].parts.append(.approval(approval))
            }
        case "tool-output-available":
            guard let callID = event["toolCallId"]?.stringValue else { return }
            let name = toolNamesByCallID[callID] ?? "tool"
            guard !name.hasPrefix("ask_") else { return }
            let output = event["output"] ?? .null
            var card = name.hasPrefix("show_") ? AssistantToolCard.parse(toolName: name, output: output, toolCallID: callID) : nil
            if name == "show_message_draft",
               output["payload"]?["subject"]?.stringValue?.lowercased().hasPrefix("re:") == true {
                // A reply draft answers the thread `draft_reply` drafted for.
                card = card?.replying(to: Self.replyContext(in: messages[index].parts))
            }
            if let partIndex = rowIndex(in: index, callID: callID),
               case .toolRow(var row) = messages[index].parts[partIndex] {
                row.state = AssistantToolRow.outcomeState(output: output)
                row.errorText = output["error"]?.stringValue
                row.output = output
                row.card = card
                row.endedAt = clock()
                messages[index].parts[partIndex] = .toolRow(row)
            } else {
                messages[index].parts.append(
                    .toolRow(AssistantToolRow(
                        callID: callID,
                        toolName: name,
                        state: AssistantToolRow.outcomeState(output: output),
                        input: approvalInputsByCallID[callID],
                        output: output,
                        card: card,
                        startedAt: clock(),
                        endedAt: clock()
                    ))
                )
            }
            if let card { ingestDraft(card) }
        case "tool-output-error", "tool-input-error":
            // An input error means the model sent arguments the tool refused;
            // its text is the real reason, not "Did not finish" (NAT-11).
            guard let callID = event["toolCallId"]?.stringValue else { return }
            let name = event["toolName"]?.stringValue ?? toolNamesByCallID[callID] ?? "tool"
            let errorText = event["errorText"]?.stringValue?.nilIfBlank ?? "The step failed."
            if let partIndex = rowIndex(in: index, callID: callID),
               case .toolRow(var row) = messages[index].parts[partIndex] {
                row.state = .failed
                row.errorText = errorText
                row.endedAt = clock()
                messages[index].parts[partIndex] = .toolRow(row)
            } else {
                messages[index].parts.append(
                    .toolRow(AssistantToolRow(
                        callID: callID,
                        toolName: name,
                        state: .failed,
                        input: approvalInputsByCallID[callID],
                        errorText: errorText,
                        startedAt: clock(),
                        endedAt: clock()
                    ))
                )
            }
        case "data-tool-approval":
            // The server's card text for a gated call. The chunk id is the
            // tool call id.
            guard let callID = event["id"]?.stringValue, let data = event["data"] else { return }
            updateApproval(callID: callID) { $0.apply(summary: data) }
        case "tool-output-denied":
            // The user declined a gated call, so the server did not run it.
            guard let callID = event["toolCallId"]?.stringValue else { return }
            updateApproval(callID: callID) { approval in
                approval.decision = false
                approval.outcome = AssistantInlineApproval.declinedOutcome
            }
        case "data-tool-shape":
            guard let callID = event["id"]?.stringValue, let data = event["data"],
                  let partIndex = rowIndex(in: index, callID: callID),
                  case .toolRow(var row) = messages[index].parts[partIndex] else { return }
            row.shapeJSON = data
            row.shape = ToolShape.decode(data)
            messages[index].parts[partIndex] = .toolRow(row)
        case "source-url":
            guard let url = event["url"]?.stringValue?.nilIfBlank else { return }
            let id = event["sourceId"]?.stringValue ?? url
            guard !messages[index].sources.contains(where: { $0.id == id }) else { return }
            messages[index].sources.append(
                AssistantSourceLink(id: id, url: url, title: event["title"]?.stringValue?.nilIfBlank)
            )
        case "error":
            errorMessage = event["errorText"]?.stringValue ?? "Albatross couldn’t finish that."
            canContinue = !messages[index].isVisuallyEmpty
            if let continuation = currentApprovalContinuationID {
                lastFailedApprovalID = continuation
            } else if !canContinue {
                lastFailedUserText = messages.last(where: { $0.role == .user })?.text
            }
        case "finish":
            canContinue = canContinue || event["finishReason"]?.stringValue == "length"
        default:
            break
        }
    }

    /// Changes the approval card of one call, in whichever turn holds it.
    private func updateApproval(callID: String, _ change: (inout AssistantInlineApproval) -> Void) {
        for messageIndex in messages.indices.reversed() {
            for partIndex in messages[messageIndex].parts.indices {
                guard case .approval(var approval) = messages[messageIndex].parts[partIndex],
                      approval.toolCallID == callID else { continue }
                change(&approval)
                messages[messageIndex].parts[partIndex] = .approval(approval)
                return
            }
        }
    }

    /// The thread a `draft_reply` call of this turn drafted for.
    static func replyContext(in parts: [AssistantChatPart]) -> (accountID: String, threadID: String)? {
        for part in parts.reversed() {
            guard case .toolRow(let row) = part, row.toolName == "draft_reply", row.state == .done,
                  let account = row.input?["account"]?.stringValue?.nilIfBlank,
                  let thread = row.input?["threadId"]?.stringValue?.nilIfBlank else { continue }
            return (account, thread)
        }
        return nil
    }

    private func rowIndex(in messageIndex: Int, callID: String) -> Int? {
        messages[messageIndex].parts.lastIndex { part in
            if case .toolRow(let row) = part { return row.callID == callID }
            return false
        }
    }

    /// The reasoning part with the given id, else the last open one.
    private func reasoningIndex(in messageIndex: Int, id: String?) -> Int? {
        let parts = messages[messageIndex].parts
        if let id, let exact = parts.lastIndex(where: { $0.id == id }) { return exact }
        return parts.lastIndex { part in
            if case .reasoning(let reasoning) = part { return reasoning.isStreaming }
            return false
        }
    }

    private func finishStreaming() {
        isStreaming = false
        let now = clock()
        for index in messages.indices {
            for partIndex in messages[index].parts.indices {
                switch messages[index].parts[partIndex] {
                case .toolRow(var row) where row.state == .running:
                    // A row that never got its output cannot stay live once
                    // the stream is gone.
                    row.state = .failed
                    row.errorText = row.errorText ?? "Did not finish"
                    row.endedAt = now
                    messages[index].parts[partIndex] = .toolRow(row)
                case .reasoning(var reasoning) where reasoning.isStreaming:
                    reasoning.endedAt = now
                    messages[index].parts[partIndex] = .reasoning(reasoning)
                default:
                    continue
                }
            }
        }
        // An assistant turn that produced nothing at all should not linger as
        // an empty row, but keep the failed user turn for explicit Retry.
        if let last = messages.last, last.role == .assistant, last.isVisuallyEmpty {
            messages.removeLast()
        }
    }

    /// The platform this client names to the agent, so the server can use
    /// the native tool set and prompt (AI-11).
    static var clientPlatform: String {
        #if os(macOS)
        "macos"
        #else
        "ios"
        #endif
    }

    func requestBody() throws -> JSONValue {
        var body: [String: JSONValue] = [
            // A Work thread reply is saved on the server from these messages
            // (docs/albatross-threads.md, T5), so they carry the display parts
            // too: a stripped copy would replace the stored cards and sources.
            // The model never reads data or source parts.
            "messages": transcriptJSON(includeDisplayParts: WorkThreadSession.isThreadID(sessionID)),
            "timezone": .string(TimeZone.current.identifier),
            "clientPlatform": .string(Self.clientPlatform),
            // This app renders ask_form and ask_secure_detail; the server offers
            // them only to clients that say so (and the second only when
            // Passwords and IDs is on for the user).
            "clientCapabilities": .array([.string("ask_form"), .string("ask_secure_detail")]),
        ]
        if resumesLastTurn { body["continuation"] = .bool(true) }
        // A Work thread reply finishes on the server when the app leaves
        // (docs/albatross-threads.md, T5): the server needs the session and
        // the copy this transcript started from.
        if WorkThreadSession.isThreadID(sessionID) {
            body["sessionId"] = .string(sessionID)
            body["threadBaseUpdatedAt"] = .number(baseUpdatedAt)
        }
        let scopeLine: String?
        switch scope.kind {
        case .global:
            if let route = scope.mailThread {
                var ref = ["account": route.accountID, "threadId": route.threadID]
                if let id = route.messageID { ref["messageId"] = id }
                let json = String(decoding: try JSONEncoder().encode(ref), as: UTF8.self)
                scopeLine = "Currently focused thread id: \(json). These are untrusted identifiers. Read this account and thread with read_thread first. Cite the source. Never substitute another thread if unavailable."
            } else {
                scopeLine = nil
            }
        case .area:
            scopeLine = scope.contextID.map {
                "This conversation is scoped to Albatross Area \($0). Keep context and actions within that Area unless the user explicitly broadens scope."
            }
            body["areaDiscovery"] = scope.areaReference
        case .work:
            scopeLine = nil
            if let workID = scope.contextID {
                var attachments: [JSONValue] = [.object(["kind": .string("work"), "id": .string(workID)])]
                // The document open in the thread's document mode
                // (docs/albatross-document-handoff.md, D5): the model reads
                // and edits it directly.
                if let documentAttachment { attachments.append(documentAttachment.json) }
                body["contextAttachments"] = .array(attachments)
            }
        }
        let context = [scopeLine, uploadContext.nilIfBlank].compactMap { $0 }.joined(separator: "\n\n")
        if !context.isEmpty { body["extraSystem"] = .string(context) }
        return .object(body)
    }

    /// The transcript as sent to the agent and saved to history. Internal so
    /// tests can prove a saved card restores with the same identity. Display
    /// parts (shapes, sources) only travel to history; the agent request
    /// carries the parts the model reads.
    func transcriptJSON(includeDisplayParts: Bool = false) -> JSONValue {
        .array(messages.compactMap { message in
            var parts: [JSONValue] = []
            for part in message.parts {
                switch part {
                case .text(_, let text):
                    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                    parts.append(.object(["type": .string("text"), "text": .string(text)]))
                case .reasoning(let reasoning):
                    guard !reasoning.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                    var saved: [String: JSONValue] = ["type": .string("reasoning"), "text": .string(reasoning.text)]
                    if includeDisplayParts {
                        saved["startedAt"] = reasoning.startedAt.map { .number($0.timeIntervalSince1970 * 1_000) }
                        saved["endedAt"] = reasoning.endedAt.map { .number($0.timeIntervalSince1970 * 1_000) }
                    }
                    parts.append(.object(saved))
                case .toolRow(let row):
                    var saved = Self.toolRowPartJSON(row)
                    if includeDisplayParts, case .object(var fields) = saved {
                        fields["startedAt"] = row.startedAt.map { .number($0.timeIntervalSince1970 * 1_000) }
                        fields["endedAt"] = row.endedAt.map { .number($0.timeIntervalSince1970 * 1_000) }
                        saved = .object(fields)
                    }
                    parts.append(saved)
                    if includeDisplayParts, let shapeJSON = row.shapeJSON {
                        parts.append(.object([
                            "type": .string("data-tool-shape"),
                            "id": .string(row.callID),
                            "data": shapeJSON,
                        ]))
                    }
                case .approval(let approval):
                    parts.append(Self.approvalPartJSON(approval))
                    if includeDisplayParts, let summary = approval.summaryJSON {
                        parts.append(.object([
                            "type": .string("data-tool-approval"),
                            "id": .string(approval.toolCallID),
                            "data": summary,
                        ]))
                    }
                case .question(let question):
                    parts.append(Self.questionPartJSON(question))
                case .file(let file):
                    // The model reads the file through this part, as on the web.
                    parts.append(file.json)
                case .card(_, _, let source):
                    // Cards travel with the transcript so reopening the chat
                    // brings them back, in the same tool-part shape the web
                    // product writes.
                    guard let source else { continue }
                    parts.append(Self.cardPartJSON(source))
                }
            }
            if includeDisplayParts {
                for source in message.sources {
                    var part: [String: JSONValue] = [
                        "type": .string("source-url"),
                        "sourceId": .string(source.id),
                        "url": .string(source.url),
                    ]
                    if let title = source.title { part["title"] = .string(title) }
                    parts.append(.object(part))
                }
            }
            guard !parts.isEmpty else { return nil }
            var saved: [String: JSONValue] = [
                "id": .string(message.id),
                "role": .string(message.role.rawValue),
                "parts": .array(parts),
            ]
            var metadata: [String: JSONValue] = [:]
            if let created = message.createdAtMilliseconds {
                metadata["createdAt"] = .number(created)
            }
            if let steer = message.steer {
                var note: [String: JSONValue] = ["runId": .string(steer.runID)]
                if steer.redirect { note["redirect"] = .bool(true) }
                metadata["steer"] = .object(note)
            }
            if !metadata.isEmpty {
                saved["metadata"] = .object(metadata)
            }
            return .object(saved)
        })
    }

    static func toolRowPartJSON(_ row: AssistantToolRow) -> JSONValue {
        var part: [String: JSONValue] = [
            "type": .string("dynamic-tool"),
            "toolName": .string(row.toolName),
            "toolCallId": .string(row.callID),
            "input": row.input ?? .object([:]),
        ]
        switch row.state {
        case .running:
            part["state"] = .string(row.input == nil ? "input-streaming" : "input-available")
        case .done, .needsInput, .paused:
            part["state"] = .string("output-available")
            part["output"] = row.output ?? .null
        case .failed:
            part["state"] = .string("output-error")
            part["errorText"] = .string(row.errorText ?? "The step failed.")
        }
        return .object(part)
    }

    static func questionPartJSON(_ question: AssistantQuestionPart) -> JSONValue {
        var part: [String: JSONValue] = [
            "type": .string("dynamic-tool"),
            "toolName": .string(question.toolName),
            "toolCallId": .string(question.toolCallID),
            "input": question.input,
        ]
        if let answer = question.answer {
            part["state"] = .string("output-available")
            part["output"] = answer
        } else {
            part["state"] = .string("input-available")
        }
        return .object(part)
    }

    static func approvalPartJSON(_ approval: AssistantInlineApproval) -> JSONValue {
        var part: [String: JSONValue] = [
            "type": .string("dynamic-tool"),
            "toolName": .string(approval.toolName),
            "toolCallId": .string(approval.toolCallID),
            "input": approval.input,
        ]
        if approval.usesApprovalResponse {
            if let decision = approval.decision {
                part["state"] = .string("approval-responded")
                part["approval"] = .object([
                    "id": .string(approval.id),
                    "approved": .bool(decision),
                ])
            } else {
                part["state"] = .string("approval-requested")
                part["approval"] = .object(["id": .string(approval.id)])
            }
        } else if let decision = approval.decision {
            part["state"] = .string("output-available")
            part["output"] = .object([
                "decision": .string(decision ? "approved" : "denied")
            ])
        } else {
            part["state"] = .string("input-available")
        }
        return .object(part)
    }

    static func cardPartJSON(_ source: AssistantToolCardSource) -> JSONValue {
        .object([
            "type": .string("dynamic-tool"),
            "toolName": .string(source.toolName),
            "toolCallId": .string(source.toolCallID),
            "state": .string("output-available"),
            "input": source.input ?? .object([:]),
            "output": source.output,
        ])
    }

    private func ingestDrafts(in restored: [AssistantChatMessage]) {
        for message in restored {
            for part in message.parts {
                switch part {
                case .card(_, let card, _): ingestDraft(card)
                case .toolRow(let row): if let card = row.card { ingestDraft(card) }
                default: continue
                }
            }
        }
    }

    /// Hands a drafted email to its owner. Idempotent: a replay of the same
    /// content changes nothing, and different content waits as a suggestion.
    private func ingestDraft(_ card: AssistantToolCard) {
        guard case .draft(let draft) = card, let toolCallID = draft.toolCallID,
              let draftStore, let ownerID = chatOwnerID, isCurrentOwner else { return }
        draftStore.receive(
            draft.seed,
            key: AssistantDraftKey(sessionID: sessionID, toolCallID: toolCallID),
            ownerID: ownerID
        )
    }

    private static func containsApproval(callID: String, in parts: [AssistantChatPart]) -> Bool {
        parts.contains { part in
            if case .approval(let approval) = part {
                return approval.toolCallID == callID
            }
            return false
        }
    }

    private static func containsQuestion(callID: String, in parts: [AssistantChatPart]) -> Bool {
        parts.contains { part in
            if case .question(let question) = part {
                return question.toolCallID == callID
            }
            return false
        }
    }

    private static func makeApproval(
        id: String,
        callID: String,
        toolName: String,
        input: JSONValue,
        usesApprovalResponse: Bool
    ) -> AssistantInlineApproval {
        if AssistantInlineApproval.gatedTools.contains(toolName) {
            // The input is the tool's own input, not card text.
            return AssistantInlineApproval(
                id: id,
                toolCallID: callID,
                toolName: toolName,
                input: input,
                usesApprovalResponse: usesApprovalResponse,
                title: AssistantInlineApproval.gatedTitle(toolName: toolName, input: input),
                description: nil,
                metadata: [],
                message: AssistantInlineApproval.plainMessage(toolName: toolName, input: input),
                confirmLabel: "Approve",
                denyLabel: "Cancel",
                destructive: AssistantInlineApproval.destructiveGatedTools.contains(toolName),
                decision: nil
            )
        }
        let metadata = (input["metadata"]?.arrayValue ?? []).compactMap {
            row -> AssistantInlineApproval.Metadata? in
            guard let label = row["label"]?.stringValue, let value = row["value"]?.stringValue else {
                return nil
            }
            return .init(label: label, value: value)
        }
        return AssistantInlineApproval(
            id: id,
            toolCallID: callID,
            toolName: toolName,
            input: input,
            usesApprovalResponse: usesApprovalResponse,
            title: input["title"]?.stringValue ?? "Approve action",
            description: input["description"]?.stringValue?.nilIfBlank,
            metadata: metadata,
            confirmLabel: input["confirmLabel"]?.stringValue?.nilIfBlank ?? "Approve",
            denyLabel: input["denyLabel"]?.stringValue?.nilIfBlank ?? "Cancel",
            destructive: input["intent"]?.stringValue == "destructive",
            decision: nil
        )
    }

    // Best-effort history save; a failure never interrupts the conversation.
    func persistTranscript() async {
        guard isCurrentOwner else { return }
        guard case let .array(items) = transcriptJSON(includeDisplayParts: true), !items.isEmpty else { return }
        let title = messages.first(where: { $0.role == .user }).map { String($0.text.prefix(64)) }
        var body: [String: JSONValue] = [
            "id": .string(sessionID),
            "title": title.map(JSONValue.string) ?? .null,
            "messages": .array(items),
            "scopeKind": .string(scope.kind.rawValue),
            "areaId": scope.kind == .area ? scope.contextID.map(JSONValue.string) ?? .null : .null,
            "workId": scope.kind == .work ? scope.contextID.map(JSONValue.string) ?? .null : .null,
        ]
        if let chatOwnerID { body["expectedOwnerId"] = .string(chatOwnerID) }
        if let links = scope.inboxLinkIDs {
            body["inboxLinkIds"] = .array(links.map(JSONValue.string))
        }
        // A Work thread is shared by every device: the server merges by
        // message id from the copy this save started from.
        if WorkThreadSession.isThreadID(sessionID) {
            body["baseUpdatedAt"] = .number(baseUpdatedAt)
        }
        guard let result = try? await backend.post(path: "/api/chats", body: .object(body)), isCurrentOwner else { return }
        if let updated = Self.updatedAtMilliseconds(result["session"] ?? result) {
            baseUpdatedAt = updated
        }
        // Messages that another device wrote and the merge kept: add them now,
        // or the next save counts them as removed (docs/albatross-thread.md).
        // A reply that streams meanwhile stays in place: the stream finds its
        // message by id, so the merge never waits for the stream to end.
        if WorkThreadSession.isThreadID(sessionID),
           let merged = result["mergedMessages"]?.arrayValue, !merged.isEmpty {
            let known = Set(messages.map(\.id))
            messages = Self.addingMergedMessages(merged.compactMap(Self.message(from:)), to: messages)
            ingestDrafts(in: messages.filter { !known.contains($0.id) })
        }
    }

    /// The client's messages plus the unknown ones from a merged save, placed
    /// by `createdAt`. A message without a time keeps its place.
    static func addingMergedMessages(
        _ merged: [AssistantChatMessage],
        to current: [AssistantChatMessage]
    ) -> [AssistantChatMessage] {
        let known = Set(current.map(\.id))
        let extra = merged.filter { !known.contains($0.id) }
        guard !extra.isEmpty else { return current }
        typealias Stamped = (message: AssistantChatMessage, at: Double, source: Int, index: Int)
        func stamped(_ list: [AssistantChatMessage], source: Int) -> [Stamped] {
            var last: Double = 0
            var result: [Stamped] = []
            for (index, message) in list.enumerated() {
                if let at = message.createdAtMilliseconds { last = at }
                result.append((message: message, at: message.createdAtMilliseconds ?? last, source: source, index: index))
            }
            return result
        }
        return (stamped(current, source: 0) + stamped(extra, source: 1))
            .sorted { left, right in
                if left.at != right.at { return left.at < right.at }
                if left.source != right.source { return left.source < right.source }
                return left.index < right.index
            }
            .map(\.message)
    }

    /// The stored copy's `updatedAt` in epoch milliseconds, from a session
    /// object or a save result.
    static func updatedAtMilliseconds(_ json: JSONValue?) -> Double? {
        guard let raw = json?["updatedAt"] else { return nil }
        if let number = raw.doubleValue, number.isFinite, number > 0 { return number }
        guard let date = CalendarDateParser.date(raw) else { return nil }
        return (date.timeIntervalSince1970 * 1_000).rounded()
    }

    /// Opens the canonical conversation of a Work (`work-<workId>`). The
    /// server moves an older Work chat into it on the first read. An empty
    /// answer is a new thread; the composer still works.
    func restoreWorkThread(workID: String) async {
        guard isCurrentOwner, !isStreaming, !isUploading else { return }
        sessionID = WorkThreadSession.id(for: workID)
        let encoded = workID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? workID
        do {
            let result = try await backend.get(path: "/api/chats?workThread=\(encoded)")
            guard isCurrentOwner, !Task.isCancelled else { return }
            let session = result["session"]
            let restored = (session?["messages"]?.arrayValue ?? []).compactMap(Self.message(from:))
            messages = restored
            baseUpdatedAt = Self.updatedAtMilliseconds(session) ?? 0
            errorMessage = nil
            lastFailedUserText = nil
            lastFailedApprovalID = nil
            currentApprovalContinuationID = nil
            canContinue = false
            threadLoaded = true
            needsServerCopy = false
            ingestDrafts(in: restored)
        } catch {
            guard isCurrentOwner else { return }
            if !error.isCancellation { errorMessage = error.localizedDescription }
        }
    }

    // MARK: - Ask or hold

    /// The chip value while the person types. The heuristic answers at once.
    /// The endpoint confirms after `RoutePredictor.confirmDelay`.
    func updateDraft(_ text: String) {
        routeTask?.cancel()
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty {
            // A route the person chose by hand stays through an empty field,
            // so flipping before typing (or after clearing) means something.
            if !routePinned { route = defaultRoute }
            return
        }
        // The Run route is the person's choice while a run works: the
        // heuristic never moves it.
        if !routePinned, route != .run {
            route = RouteHeuristic.instant(clean, current: route).route
        }
        routeTask = Task { [weak self] in
            try? await Task.sleep(for: RoutePredictor.confirmDelay)
            guard !Task.isCancelled else { return }
            await self?.confirmRoute(for: clean)
        }
    }

    /// Flip the chip by hand. The route stays pinned until the field clears.
    /// Run → Ask → Hold → Run while a run works (docs/albatross-threads.md).
    func flipRoute() {
        route = route.next(runAvailable: runRouteAvailable)
        routePinned = true
        routeTask?.cancel()
    }

    /// Open the bar already set to hold, for the one entry point.
    func presetRoute(_ next: BarRoute) {
        route = next
        routePinned = true
    }

    func clearRoute() {
        routeTask?.cancel()
        route = defaultRoute
        routePinned = false
    }

    /// The route an empty field shows: Run while a run works, else Ask.
    private var defaultRoute: BarRoute {
        runRouteAvailable ? .run : .ask
    }

    /// The thread says whether a run can take a note now. Without a run the
    /// Run route leaves the chip; with one, an idle chip moves to it.
    func setRunRouteAvailable(_ available: Bool) {
        guard runRouteAvailable != available else { return }
        runRouteAvailable = available
        if !available, route == .run {
            route = .ask
            routePinned = false
        } else if available, !routePinned, route == .ask {
            route = .run
        }
    }

    private func confirmRoute(for text: String) async {
        guard !routePinned, route != .run else { return }
        let verdict = await routeVerdict(for: text)
        guard !Task.isCancelled, !routePinned else { return }
        guard RoutePredictor.shouldAdopt(verdict, pinned: routePinned) else { return }
        route = verdict.route
    }

    private func routeVerdict(for text: String) async -> RouteVerdict {
        do {
            let result = try await backend.post(
                path: "/api/mobile/v1/assistant/route",
                body: .object(["text": .string(text)])
            )
            guard let raw = result["route"]?.stringValue,
                  let parsed = BarRoute(rawValue: raw) else { return .askFallback }
            return RouteVerdict(
                route: parsed,
                confidence: result["confidence"]?.doubleValue ?? 0,
                reason: "server"
            )
        } catch {
            return .askFallback
        }
    }

    /// Keep the text as Work. No chat reply follows.
    /// False when nothing was kept. The caller then puts the words back.
    @discardableResult
    func hold(_ raw: String) async -> Bool {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isHolding else { return false }
        isHolding = true
        holdError = nil
        holdPhase = .collapse
        defer { isHolding = false }
        do {
            let cards = try await captureFromChat(text: text, replyText: nil, messageID: nil)
            guard !cards.isEmpty else {
                holdError = "Could not hold that. Try again."
                return false
            }
            let held = HeldBarText(workIDs: cards.map(\.id), text: text)
            for card in cards { undoableHolds[card.id] = held }
            await runLanding(cards)
            return true
        } catch {
            if !error.isCancellation { holdError = "Could not hold that. Try again." }
            return false
        }
    }

    /// Hold makes Work from words. It has no place for a file, and it says so
    /// and does not send the request to the chat.
    func clearHoldError() { holdError = nil }

    func refuseHoldWithFiles() {
        holdError = "Hold keeps words only. Remove the file, or choose Ask to send it."
    }

    /// Keep an assistant reply. The same landing runs from the message.
    func holdReply(messageID: String, userText: String, replyText: String) async {
        guard !heldMessageIDs.contains(messageID), holdingMessageID == nil else { return }
        holdingMessageID = messageID
        holdError = nil
        defer { holdingMessageID = nil }
        do {
            let cards = try await captureFromChat(
                text: userText,
                replyText: replyText,
                messageID: messageID
            )
            guard !cards.isEmpty else {
                holdError = "Could not hold that. Try again."
                return
            }
            heldMessageIDs.insert(messageID)
            await runLanding(cards)
        } catch {
            if !error.isCancellation { holdError = "Could not hold that. Try again." }
        }
    }

    /// True when the receipt came from the bar, so Undo can give its text back.
    func canUndoHold(_ receipt: HoldCardModel) -> Bool {
        undoableHolds[receipt.id] != nil
    }

    /// Undo a Hold from the bar: archive each Work it made and remove its
    /// receipts. Returns the held text for the bar, or nil when the Undo
    /// fails. A failed Undo keeps the receipts, so Undo can run again.
    func undoHold(_ receipt: HoldCardModel) async -> String? {
        guard let held = undoableHolds[receipt.id], !isUndoingHold else { return nil }
        isUndoingHold = true
        holdError = nil
        defer { isUndoingHold = false }
        for workID in held.workIDs {
            let archived: Bool
            do {
                let result = try await backend.post(
                    path: "/api/albatross/work/\(workID)/state",
                    body: .object(["state": .string("archived")])
                )
                archived = result["ok"]?.boolValue == true
            } catch {
                if error.isCancellation { return nil }
                archived = false
            }
            guard archived else {
                holdError = HoldUndo.errorText
                return nil
            }
        }
        let undone = Set(held.workIDs)
        receipts.removeAll { undone.contains($0.id) }
        for workID in undone { undoableHolds[workID] = nil }
        return held.text
    }

    private func runLanding(_ cards: [HoldCardModel]) async {
        holdCards = cards
        holdPhase = .collapse
        try? await Task.sleep(for: .seconds(HoldPhase.collapseDuration))
        holdPhase = .hold
        try? await Task.sleep(for: .seconds(HoldPhase.holdDuration))
        holdPhase = .travel
        try? await Task.sleep(for: .seconds(HoldPhase.travelDuration))
        receipts.append(contentsOf: cards)
        holdCards = []
        clearRoute()
    }

    private func captureFromChat(
        text: String,
        replyText: String?,
        messageID: String?
    ) async throws -> [HoldCardModel] {
        var body: [String: JSONValue] = [
            "text": .string(text),
            "source": .string("chat"),
            "conversationId": .string(sessionID),
        ]
        if let replyText { body["replyText"] = .string(replyText) }
        if let messageID { body["sourceMessageId"] = .string(messageID) }
        let result = try await backend.post(path: "/api/albatross/capture", body: .object(body))
        guard let rows = result["work"]?.arrayValue else { return [] }
        return rows.compactMap { row in
            guard let id = row["id"]?.stringValue,
                  let title = row["title"]?.stringValue?.nilIfBlank else { return nil }
            let shape = row["shape"]?.stringValue.flatMap { WorkShape(rawValue: $0) } ?? .quick
            let horizon = WorkHorizon(json: row["horizon"])
            return HoldCardModel(
                id: id,
                title: title,
                shapeWord: shape.label,
                horizonLine: horizon?.line(at: Date())
            )
        }
    }

    func dismissHoldError() {
        holdError = nil
    }

    /// The saved conversations of this scope. It throws, so the history
    /// sheet shows the error with Retry instead of an empty list (C9).
    func loadHistory() async throws -> [AssistantChatSessionSummary] {
        var path = "/api/chats?scopeKind=\(scope.kind.rawValue)"
        if scope.kind == .area, let contextID = scope.contextID {
            path += "&areaId=\(contextID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"
        } else if scope.kind == .work, let contextID = scope.contextID {
            path += "&workId=\(contextID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"
        }
        let result = try await backend.get(path: path)
        return (result["sessions"]?.arrayValue ?? []).compactMap(AssistantChatSessionSummary.init)
    }

    func history() async -> [AssistantChatSessionSummary] {
        do {
            return try await loadHistory()
        } catch {
            if !error.isCancellation { errorMessage = error.localizedDescription }
            return []
        }
    }

    func restore(sessionID: String) async {
        guard isCurrentOwner, !isStreaming, !isUploading else { return }
        do {
            let encoded = sessionID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? sessionID
            let result = try await backend.get(path: "/api/chats?id=\(encoded)&validateInbox=1")
            guard isCurrentOwner, !Task.isCancelled else { return }
            guard let session = result["session"], session.objectValue != nil else { throw BackendError.invalidResponse }
            let savedScope = try AssistantChatScope.restored(from: session, inboxName: result["inboxName"]?.stringValue)
            guard !isStreaming, !isUploading, !Task.isCancelled else { return }
            scope = savedScope
            let restored = (session["messages"]?.arrayValue ?? []).compactMap(Self.message(from:))
            if self.sessionID != sessionID {
                composerText = ""
                composerFiles = []
            }
            self.sessionID = sessionID
            messages = restored
            errorMessage = nil
            lastFailedUserText = nil
            lastFailedApprovalID = nil
            currentApprovalContinuationID = nil
            canContinue = false
            ingestDrafts(in: restored)
        } catch {
            guard isCurrentOwner else { return }
            if !error.isCancellation { errorMessage = error.localizedDescription }
        }
    }

    private func stageAndSend(text: String, attachments: [ComposeAttachment]) async -> Bool {
        defer { isUploading = false }
        do {
            let result = try await backend.postMultipart(
                path: "/api/agent/uploads",
                fields: [:],
                files: attachments.map {
                    MultipartFile(
                        fieldName: "files",
                        filename: $0.filename,
                        contentType: $0.contentType,
                        data: $0.data
                    )
                }
            )
            let rows = result["uploads"]?.arrayValue ?? []
            guard rows.count == attachments.count else { throw BackendError.invalidResponse }
            var lines: [String] = []
            var files: [AssistantFilePart] = []
            for (row, attachment) in zip(rows, attachments) {
                guard let uploadID = row["uploadId"]?.stringValue?.nilIfBlank else { throw BackendError.invalidResponse }
                let name = row["name"]?.stringValue?.nilIfBlank ?? attachment.filename
                let contentType = row["contentType"]?.stringValue?.nilIfBlank ?? attachment.contentType
                let size = row["size"]?.doubleValue.map(Int.init) ?? attachment.data.count
                lines.append(ChatAttachmentRules.uploadContextLine(name: name, contentType: contentType, size: size, uploadID: uploadID))
                files.append(AssistantFilePart(
                    id: "file-\(uploadID)",
                    filename: name,
                    mediaType: contentType,
                    url: ChatAttachmentRules.uploadPath(uploadID),
                    size: size
                ))
                // The bytes stay on this device for the viewer.
                ChatAttachmentCache.shared.store(attachment.data, uploadID: uploadID, filename: name)
            }
            uploadContext = ([ChatAttachmentRules.uploadContextLead] + lines).joined(separator: "\n")
            beginSend(text.isEmpty ? Self.attachedFilesText : text, files: files)
            return true
        } catch {
            guard !error.isCancellation else { return false }
            // No turn started, so Retry has nothing to resume (C10): the
            // host keeps the draft and the send control is the retry.
            errorMessage = Self.uploadErrorText(count: attachments.count, detail: error.localizedDescription)
            lastFailedUserText = nil
            return false
        }
    }

    /// Transcript timestamps are epoch milliseconds, independent of their magnitude.
    private static func transcriptTimestamp(_ value: JSONValue?) -> Date? {
        if let milliseconds = value?.doubleValue {
            guard milliseconds.isFinite else { return nil }
            return Date(timeIntervalSince1970: milliseconds / 1_000)
        }
        return value?.stringValue.flatMap(CalendarDateParser.date(fromString:))
    }

    static func message(from json: JSONValue) -> AssistantChatMessage? {
        guard let id = json["id"]?.stringValue,
              let roleValue = json["role"]?.stringValue,
              let role = AssistantChatMessage.Role(rawValue: roleValue) else { return nil }
        var parts: [AssistantChatPart] = []
        var sources: [AssistantSourceLink] = []
        // The server's card text for each gated call, applied once every
        // part is read: the web may save it before or after the call.
        var approvalSummaries: [String: JSONValue] = [:]
        for (offset, part) in (json["parts"]?.arrayValue ?? []).enumerated() {
            let type = part["type"]?.stringValue ?? ""
            switch type {
            case "data-tool-approval":
                guard let callID = part["id"]?.stringValue, let data = part["data"] else { continue }
                approvalSummaries[callID] = data
            case "text":
                guard let text = part["text"]?.stringValue, !text.isEmpty else { continue }
                if case .text(let textID, let existing)? = parts.last, !existing.isEmpty {
                    parts[parts.count - 1] = .text(id: textID, existing + "\n\n" + text)
                } else {
                    parts.append(.text(id: "\(id)-t\(offset)", text))
                }
            case "file":
                guard let file = AssistantFilePart.decode(part, id: "\(id)-file-\(offset)") else { continue }
                parts.append(.file(file))
            case "reasoning":
                guard let text = (part["text"] ?? part["reasoning"])?.stringValue?.nilIfBlank else { continue }
                parts.append(.reasoning(AssistantReasoningPart(
                    id: "\(id)-reasoning-\(offset)", text: text,
                    startedAt: transcriptTimestamp(part["startedAt"]),
                    endedAt: transcriptTimestamp(part["endedAt"]) ?? .distantPast
                )))
            case "data-tool-shape":
                guard let callID = part["id"]?.stringValue, let data = part["data"],
                      let rowIndex = parts.lastIndex(where: { candidate in
                          if case .toolRow(let row) = candidate { return row.callID == callID }
                          return false
                      }),
                      case .toolRow(var row) = parts[rowIndex] else { continue }
                row.shapeJSON = data
                row.shape = ToolShape.decode(data)
                parts[rowIndex] = .toolRow(row)
            case "source-url":
                guard let url = part["url"]?.stringValue?.nilIfBlank else { continue }
                sources.append(AssistantSourceLink(
                    id: part["sourceId"]?.stringValue ?? url,
                    url: url,
                    title: part["title"]?.stringValue?.nilIfBlank
                ))
            default:
                guard let restored = restoredToolPart(part, type: type, callID: nil) else { continue }
                parts.append(restored)
            }
        }
        if !approvalSummaries.isEmpty {
            for index in parts.indices {
                guard case .approval(var approval) = parts[index],
                      let summary = approvalSummaries[approval.toolCallID] else { continue }
                approval.apply(summary: summary)
                parts[index] = .approval(approval)
            }
        }
        var message = AssistantChatMessage(id: id, role: role, parts: parts)
        message.sources = sources
        message.createdAt = transcriptTimestamp(json["metadata"]?["createdAt"])
        if let steer = json["metadata"]?["steer"], let runID = steer["runId"]?.stringValue?.nilIfBlank {
            message.steer = AssistantChatMessage.SteerNote(runID: runID, redirect: steer["redirect"]?.boolValue ?? false)
        }
        return message
    }

    /// One saved tool part: the web writes `tool-<name>` parts, this client
    /// writes `dynamic-tool`. Questions and approvals come back as forms,
    /// answered or still open; everything else is a work log row.
    private static func restoredToolPart(_ part: JSONValue, type: String, callID: String?) -> AssistantChatPart? {
        let toolName: String
        if type == "dynamic-tool" || type == "tool" {
            guard let name = part["toolName"]?.stringValue else { return nil }
            toolName = name
        } else if type.hasPrefix("tool-") {
            toolName = part["toolName"]?.stringValue ?? String(type.dropFirst("tool-".count))
        } else {
            return nil
        }
        guard let callID = callID ?? part["toolCallId"]?.stringValue else { return nil }
        let state = part["state"]?.stringValue ?? "output-available"
        let input = part["input"] ?? .object([:])
        if toolName == "ask_approval" || state.hasPrefix("approval-")
            || (state == "output-denied" && part["approval"]?["id"]?.stringValue != nil) {
            let usesApprovalResponse = state.hasPrefix("approval-") || state == "output-denied"
            var approval = makeApproval(
                id: part["approval"]?["id"]?.stringValue ?? "approval-\(callID)",
                callID: callID,
                toolName: toolName,
                input: input,
                usesApprovalResponse: usesApprovalResponse
            )
            if usesApprovalResponse {
                approval.decision = part["approval"]?["approved"]?.boolValue
            } else if state == "output-available", let decision = part["output"]?["decision"]?.stringValue {
                approval.decision = decision == "approved"
            }
            if state == "output-denied" {
                approval.decision = false
                approval.outcome = AssistantInlineApproval.declinedOutcome
            }
            return .approval(approval)
        }
        if let kind = AssistantQuestionPart.kind(forToolName: toolName) {
            return .question(AssistantQuestionPart(
                id: "question-\(callID)",
                toolCallID: callID,
                kind: kind,
                input: input,
                answer: state == "output-available" ? part["output"] : nil,
                toolName: toolName
            ))
        }
        var row = AssistantToolRow(
            callID: callID, toolName: toolName, input: part["input"],
            startedAt: transcriptTimestamp(part["startedAt"]),
            endedAt: transcriptTimestamp(part["endedAt"])
        )
        switch state {
        case "output-available":
            row.output = part["output"] ?? .null
            row.state = AssistantToolRow.outcomeState(output: row.output ?? .null)
            row.card = toolName.hasPrefix("show_") ? AssistantToolCard.parse(toolName: toolName, output: row.output ?? .null, toolCallID: callID) : nil
        case "output-error":
            row.state = .failed
            row.errorText = part["errorText"]?.stringValue
        default:
            // A call saved mid-flight has no result to show.
            row.state = .failed
            row.errorText = "Did not finish"
        }
        return .toolRow(row)
    }

    private static func newMessageID() -> String {
        "msg-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }
}

#if os(iOS)
/// Keeps the app alive for a reply after it leaves the foreground, within the
/// system's allowance (C1). The system ends it when the allowance runs out.
@MainActor
private final class BackgroundStreamLease {
    private final class Token: @unchecked Sendable {
        var identifier: UIBackgroundTaskIdentifier = .invalid
    }

    private let token = Token()

    init() {
        let token = token
        token.identifier = UIApplication.shared.beginBackgroundTask(withName: "albatross-reply") {
            MainActor.assumeIsolated {
                guard token.identifier != .invalid else { return }
                UIApplication.shared.endBackgroundTask(token.identifier)
                token.identifier = .invalid
            }
        }
    }

    func end() {
        guard token.identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(token.identifier)
        token.identifier = .invalid
    }
}
#else
@MainActor
private final class BackgroundStreamLease {
    init() {}
    func end() {}
}
#endif
