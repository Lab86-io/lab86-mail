@preconcurrency import AVFoundation
import Observation
import SwiftUI

// Only completed sentences of visible assistant text go to the synthesizer.
// ASCII punctuation may be inside a price or URL. CJK sentences need no space.
struct VoiceSentences {
    private var spoken = ""
    mutating func take(_ text: String, final: Bool) -> String? {
        guard text.hasPrefix(spoken) else { return nil }
        let pending = text.dropFirst(spoken.count)
        let end: String.Index
        if final {
            end = text.endIndex
        } else {
            guard let boundary = pending.indices.last(where: { i in
                if "。！？".contains(text[i]) { return true }
                let next = text.index(after: i)
                return ".!?".contains(text[i]) && next < text.endIndex && text[next].isWhitespace
            }) else { return nil }
            end = text.index(after: boundary)
        }
        let next = String(text[pending.startIndex..<end])
        spoken = String(text[..<end])
        return next.trimmingCharacters(in: .whitespacesAndNewlines).nilIfBlank
    }
}

@MainActor @Observable
final class ConversationVoice: NSObject, AVSpeechSynthesizerDelegate {
    let input = CaptureVoiceCoordinator()
    private let speaker = AVSpeechSynthesizer()
    private var speakingID: ObjectIdentifier?
    private(set) var interrupted = false
    private var initialDraft = ""
    private var pendingSession: String?
    private var previousReply: String?
    private var sentences = VoiceSentences()
    var readsReplies = false
    var isSpeaking: Bool { speakingID != nil }

    override init() {
        super.init()
        speaker.delegate = self
    }

    static func joined(_ draft: String, _ words: String) -> String {
        guard !words.isEmpty else { return draft }
        return draft.isEmpty || draft.last?.isWhitespace == true ? draft + words : draft + " " + words
    }

    var dictatedText: String { Self.joined(initialDraft, input.transcript) }

    func dictate(after draft: String) async {
        silence()
        if !input.isCapturing { initialDraft = draft }
        await input.toggle()
    }

    func silence() {
        speakingID = nil
        speaker.stopSpeaking(at: .immediate)
    }

    func reset() {
        input.stop()
        silence()
        initialDraft = ""
        pendingSession = nil
        readsReplies = false
        input.errorMessage = nil
    }

    func prepareReply(in session: String, lastID: String?) {
        input.stop()
        silence()
        pendingSession = readsReplies ? session : nil
        previousReply = lastID
        sentences = VoiceSentences()
    }

    func reply(in session: String, last: AssistantChatMessage?) -> String? {
        defer { pendingSession = nil }
        guard readsReplies, pendingSession == session, !input.isCapturing,
              let last, last.role == .assistant, last.id != previousReply else { return nil }
        return last.text.nilIfBlank
    }

    func speak(_ text: String) {
        silence()
        enqueue(text)
    }

    func stream(_ message: AssistantChatMessage, in session: String) {
        guard readsReplies, pendingSession == session, message.role == .assistant,
              message.id != previousReply, !input.isCapturing,
              let text = message.text.nilIfBlank, let words = sentences.take(text, final: false) else { return }
        enqueue(words)
    }

    func complete(_ text: String) {
        if let words = sentences.take(text, final: true) { enqueue(words) }
    }

    private func enqueue(_ text: String) {
        interrupted = false
        let utterance = AVSpeechUtterance(string: text)
        speakingID = ObjectIdentifier(utterance)
        speaker.speak(utterance)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let cancelled = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            guard let self, self.speakingID == cancelled else { return }
            self.interrupted = true
            self.speakingID = nil
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let finished = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            if self?.speakingID == finished { self?.speakingID = nil }
        }
    }
}

// Shared by the Agents launch field, chat, and the live Work composer.
struct DictationButton: View {
    @Environment(\.scenePhase) private var phase
    let voice: ConversationVoice
    @Binding var draft: String
    /// The Ask bar moves this button from one row to the other when it opens.
    /// The bar owns the voice there and stops it when the bar goes away.
    var stopsOnDisappear = true
    var onStart: () -> Void = {}
    @State private var capture: Task<Void, Never>?

    var body: some View {
        Button {
            if voice.input.isCapturing {
                voice.input.finish()
            } else {
                onStart()
                capture?.cancel()
                capture = Task { await voice.dictate(after: draft) }
            }
        } label: {
            Image(systemName: voice.input.isCapturing ? "stop.circle.fill" : "mic")
                .foregroundStyle(voice.input.isCapturing ? Color.red : Color.primary)
                .frame(width: 38, height: 38)
                .contentShape(Rectangle().inset(by: -3))
        }
        .buttonStyle(.plain)
        .disabled(voice.input.isFinishing || phase != .active)
        .accessibilityLabel(voice.input.isCapturing ? "Stop listening" : "Dictate a message")
        .onChange(of: voice.input.transcript) { _, words in
            if !words.isEmpty { draft = voice.dictatedText }
        }
        .onChange(of: phase, initial: true) { _, next in
            voice.input.sceneChanged(next)
            if next == .background { capture?.cancel() }
        }
        .onDisappear { if stopsOnDisappear { stop() } }
    }

    private func stop() {
        capture?.cancel()
        voice.input.stop()
    }
}

enum VoiceTurn: Equatable {
    case ready, listening, waiting, speaking, paused, review

    /// The bird bends to listen, glides while Albatross works, and else rests.
    var companionPose: CompanionPose {
        switch self {
        case .listening: .listen
        case .waiting: .think
        case .ready, .speaking, .paused, .review: .rest
        }
    }

    var title: String {
        switch self {
        case .ready: "Talk to Albatross"
        case .listening: "Listening"
        case .waiting: "Working on it"
        case .speaking: "Speaking"
        case .paused: "Paused"
        case .review: "Your turn"
        }
    }

    static func needsReview(_ messages: [AssistantChatMessage]) -> Bool {
        messages.contains { message in
            message.parts.contains { part in
                switch part {
                case .approval(let approval): approval.decision == nil
                case .question(let question): question.answer == nil
                default: false
                }
            }
        }
    }

    // A complete question can end sooner. Give a speaker mid-clause or
    // speaking slowly more room. Only the recognizer's final result auto-sends.
    static func pauseMilliseconds(_ words: String, cadence: Double) -> Int {
        let tail = words.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let last = tail.split(whereSeparator: \.isWhitespace).last.map(String.init) ?? ""
        let unfinished = ["and", "or", "but", "because", "with", "so", "to", "about", "then", "um", "uh"].contains(last)
            || [",", ":", "…"].contains(String(tail.suffix(1)))
        let complete = ["?", "!", ".", "。", "？"].contains(String(tail.suffix(1)))
        let base = unfinished ? 2050 : complete ? 550 : 1000
        return base + Int(max(0.1, min(1.5, cadence)) * 800)
    }

    // Private values and answers to cards always stay out of the voice loop.
    func canSubmit(_ words: String, active: Bool, streaming: Bool, held: Bool = false, messages: [AssistantChatMessage]) -> Bool {
        self == .listening && active && !streaming && !held && words.nilIfBlank != nil
            && !Self.needsReview(messages) && SecureDraftScan.detect(words).isEmpty
    }
}

// Hands-free is an explicit, foreground-only mode of the same chat. It never
// calls answerApproval or answerQuestion. All cards remain in the transcript.
struct VoiceConversationView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(AppEnvironment.self) private var environment
    let model: AssistantChatModel
    var work: WorkThreadModel? = nil
    private var sendsAreHeld: Bool { work?.sendsAreHeld == true }
    @State private var voice = ConversationVoice()
    @State private var turn: VoiceTurn = .ready
    @State private var note: String?
    @State private var answer = ""
    @State private var owner: String?

    private var words: String { voice.input.transcript }
    private var last: AssistantChatMessage? { model.messages.last }
    private var needsReview: Bool { VoiceTurn.needsReview(model.messages) }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer(minLength: 6)
                CompanionView(pose: turn.companionPose, size: 132)
                    .frame(height: 150)
                Text(turn.title).font(.title2.bold()).accessibilityAddTraits(.updatesFrequently)
                ScrollView {
                    VStack(spacing: 16) {
                        if turn == .ready {
                            if model.voiceBriefing {
                                Text("Listen to today’s priorities, then ask a question or change the plan. You can interrupt at any time.")
                            } else if let route = work?.runRouteLine {
                                Text(route)
                                Text("After a pause, your words go to this run as a note.")
                            } else {
                                Text("Speak naturally. After a pause, your words go to this chat. Albatross reads the answer aloud and listens again.")
                            }
                            Text("For approvals and forms, you’ll return to chat.").foregroundStyle(.secondary)
                        } else {
                            if let words = words.nilIfBlank, note == nil {
                                Text(words).foregroundStyle(turn == .listening ? Color.primary : Color.secondary)
                            }
                            if !answer.isEmpty { Text(answer) }
                            if let note { Text(note).foregroundStyle(.secondary) }
                        }
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 440)
                    .padding(.horizontal, 20)
                }
                controls
                    .controlSize(.large)
                    .buttonStyle(.borderedProminent)
                    .padding(.bottom, 18)
            }
            .frame(maxWidth: .infinity)
            .background(environment.theme.paperColor)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { close() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 500)
        #endif
        .onAppear {
            owner = environment.sessionStore.ownerID
            if needsReview { pauseForReview() }
        }
        .task(id: turn) {
            guard turn == .listening, phase == .active else { return }
            await voice.dictate(after: "")
            guard !Task.isCancelled, turn == .listening else { return }
            if let error = voice.input.errorMessage { pause(error); return }
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            if words.nilIfBlank == nil { pause("I didn’t hear anything. Resume when you’re ready.") }
        }
        .task(id: words) {
            let heard = words
            guard turn == .listening, heard.nilIfBlank != nil, voice.input.isRecording else { return }
            let delay = VoiceTurn.pauseMilliseconds(heard, cadence: voice.input.cadence)
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            guard !Task.isCancelled, words == heard, turn == .listening, voice.input.isRecording else { return }
            voice.input.finish()
        }
        .onChange(of: voice.input.finalText) { _, final in
            guard turn == .listening, let final else { return }
            guard final.nilIfBlank != nil else { pause("I didn’t hear anything. Resume when you’re ready."); return }
            submit(final)
        }
        .onChange(of: voice.input.errorMessage) { _, error in
            if turn == .listening, let error { pause(error) }
        }
        .onChange(of: last?.text) { _, _ in
            guard turn == .waiting, model.isStreaming, !needsReview,
                  phase == .active, owner == environment.sessionStore.ownerID,
                  let last, last.role == .assistant, SecureDraftScan.detect(last.text).isEmpty else { return }
            answer = last.text
            voice.stream(last, in: model.sessionID)
        }
        .onChange(of: model.isStreaming) { _, streaming in
            if !streaming, turn == .waiting { readReply() }
        }
        .onChange(of: voice.isSpeaking) { _, playing in
            guard !playing, turn == .speaking || turn == .waiting, phase == .active else { return }
            if turn == .waiting && !voice.interrupted { return }
            if voice.interrupted { pause("Audio was interrupted.") } else { listen() }
        }
        .onChange(of: work?.runRouteLine) { _, _ in
            if turn == .listening { pause("The run changed. Check the conversation before continuing.") }
        }
        .onChange(of: sendsAreHeld) { _, held in
            if held && turn == .listening { pause(RunBlockCopy.replyInProgress) }
        }
        .onChange(of: needsReview) { _, pending in
            if pending { pauseForReview() }
        }
        .onChange(of: phase, initial: true) { _, next in
            voice.input.sceneChanged(next)
            if next == .inactive && voice.input.isStarting { return }
            if next != .active && turn != .ready && turn != .review { pause("Voice paused when the app lost focus.") }
        }
        .onChange(of: environment.sessionStore.ownerID) { _, _ in close() }
        .onDisappear { model.voiceBriefing = false; pause(nil) }
    }

    @ViewBuilder private var controls: some View {
        switch turn {
        case .ready, .paused:
            Button(model.voiceBriefing ? "Play briefing" : turn == .ready ? "Start talking" : "Resume", systemImage: "mic.fill") {
                if model.voiceBriefing {
                    model.voiceBriefing = false
                    startTurn("Brief me for today, aloud in a few sentences. Check current mail, decisions, follow-ups, work and upcoming calendar events. Lead with the choice that needs me most and cite the sender or meeting. Tell me what changed and what can wait. Skip empty categories. Ask before taking any action.")
                } else { listen() }
            }
                .disabled(sendsAreHeld || model.isStreaming || model.isUploading || model.isHolding || phase != .active)
        case .review:
            Button("Review in chat", systemImage: "bubble.left") { close() }
        case .listening, .waiting, .speaking:
            HStack {
                Button("Pause", systemImage: "pause.fill") { pause(nil) }
                if turn == .speaking || (turn == .waiting && voice.isSpeaking) {
                    Button("Interrupt", systemImage: "mic.fill") {
                        if model.isStreaming { model.stop() }
                        listen()
                    }
                } else if turn == .listening, words.nilIfBlank != nil {
                    Button("Send now", systemImage: "arrow.up") { voice.input.finish() }.disabled(!voice.input.isRecording)
                } else if turn == .waiting {
                    Button("Stop", systemImage: "stop.fill") {
                        pause(nil)
                        model.stop()
                    }
                }
            }
        }
    }

    private func listen() {
        guard !sendsAreHeld else { pause(RunBlockCopy.replyInProgress); return }
        guard !needsReview else { pauseForReview(); return }
        guard phase == .active, !model.isStreaming, !model.isUploading, !model.isHolding else { return }
        note = nil
        answer = ""
        turn = .listening
        voice.silence()
    }

    private func submit(_ heard: String) {
        guard let owner, environment.sessionStore.ownerID == owner else { close(); return }
        if needsReview { pauseForReview(); return }
        guard !model.isUploading, !model.isHolding, turn.canSubmit(heard, active: phase == .active, streaming: model.isStreaming, held: sendsAreHeld, messages: model.messages) else {
            pause(sendsAreHeld ? RunBlockCopy.replyInProgress : "Voice stopped. Check for sensitive information and continue in chat.")
            return
        }
        startTurn(heard)
    }

    private func startTurn(_ heard: String) {
        guard phase == .active, let owner, owner == environment.sessionStore.ownerID,
              !needsReview, !sendsAreHeld, !model.isStreaming, !model.isUploading, !model.isHolding else { return }
        if let work, work.redirectArmed != nil || model.route == .run {
            let redirect = work.redirectArmed?.id
            let run = work.openRun?.id
            let session = environment.sessionStore
            let drafts = environment.composerDrafts
            close()
            Task {
                guard session.ownerID == owner else { return }
                if !work.sendsAreHeld {
                    if let redirect, work.redirectArmed?.id == redirect {
                        if await work.sendRedirect(heard) { return }
                    } else if redirect == nil, work.redirectArmed == nil, let run, work.openRun?.id == run {
                        await work.steer(heard)
                        return
                    }
                }
                guard session.ownerID == owner else { return }
                drafts.restoreUnsentNote(heard, for: work.workID)
            }
            return
        }
        turn = .waiting
        voice.readsReplies = true
        voice.prepareReply(in: model.sessionID, lastID: last?.id)
        model.send(heard)
    }

    private func readReply() {
        guard phase == .active, owner == environment.sessionStore.ownerID else { pause(nil); return }
        guard !needsReview else { pauseForReview(); return }
        guard model.errorMessage == nil, !model.canContinue,
              let reply = voice.reply(in: model.sessionID, last: last) else {
            pause(model.errorMessage ?? "Open chat to see the result.")
            return
        }
        guard SecureDraftScan.detect(reply).isEmpty else {
            pause("Check the reply privately in chat.")
            return
        }
        answer = reply
        voice.complete(reply)
        if voice.isSpeaking { turn = .speaking } else { listen() }
    }

    private func pause(_ message: String?) {
        turn = .paused
        note = message
        voice.reset()
    }

    private func pauseForReview() {
        pause("There’s a question or an action for you to review in chat.")
        turn = .review
    }

    private func close() {
        pause(nil)
        dismiss()
    }
}
