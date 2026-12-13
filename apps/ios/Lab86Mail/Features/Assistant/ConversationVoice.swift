@preconcurrency import AVFoundation
import Observation
import SwiftUI

// Only the visible words of a completed assistant turn can be read aloud.
// The speaker stays off until the person enables it for this conversation.
@MainActor @Observable
final class ConversationVoice: NSObject, AVSpeechSynthesizerDelegate {
    let input = CaptureVoiceCoordinator()
    private let speaker = AVSpeechSynthesizer()
    private var speakingID: ObjectIdentifier?
    private(set) var interrupted = false
    private var initialDraft = ""
    private var pendingSession: String?
    private var previousReply: String?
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
    }

    func reply(in session: String, last: AssistantChatMessage?) -> String? {
        defer { pendingSession = nil }
        guard readsReplies, pendingSession == session, !input.isCapturing,
              let last, last.role == .assistant, last.id != previousReply else { return nil }
        return last.text.nilIfBlank
    }

    func speak(_ text: String) {
        silence()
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
                .contentShape(Rectangle())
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
        .onDisappear { stop() }
    }

    private func stop() {
        capture?.cancel()
        voice.input.stop()
    }
}

enum VoiceTurn: Equatable {
    case ready, listening, waiting, speaking, paused, review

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

    // A partial transcript can only be submitted from a live listening turn.
    // Private values and answers to cards always stay out of the voice loop.
    func canSubmit(_ words: String, active: Bool, streaming: Bool, messages: [AssistantChatMessage]) -> Bool {
        self == .listening && active && !streaming && words.nilIfBlank != nil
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
                Image(systemName: turn == .waiting ? "ellipsis.circle" : turn == .review ? "hand.raised" : "waveform")
                    .font(.system(size: 46, weight: .medium))
                    .symbolEffect(.variableColor.iterative, isActive: turn == .listening || turn == .speaking)
                    .foregroundStyle(environment.theme.accentColor)
                    .frame(width: 108, height: 108)
                    .background(environment.theme.accentColor.opacity(0.10), in: Circle())
                    .accessibilityHidden(true)
                Text(turn.title).font(.title2.bold()).accessibilityAddTraits(.updatesFrequently)
                ScrollView {
                    VStack(spacing: 16) {
                        if turn == .ready {
                            Text("Speak naturally. After a pause, your words go to this chat. Albatross reads the answer aloud and listens again.")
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
            guard turn == .listening, heard.nilIfBlank != nil else { return }
            do { try await Task.sleep(for: .milliseconds(1800)) } catch { return }
            guard !Task.isCancelled, words == heard, turn == .listening else { return }
            submit(heard)
        }
        .onChange(of: voice.input.errorMessage) { _, error in
            if turn == .listening, let error { pause(error) }
        }
        .onChange(of: model.isStreaming) { _, streaming in
            if !streaming, turn == .waiting { readReply() }
        }
        .onChange(of: voice.isSpeaking) { _, playing in
            guard !playing, turn == .speaking, phase == .active else { return }
            if voice.interrupted { pause("Audio was interrupted.") } else { listen() }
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
        .onDisappear { pause(nil) }
    }

    @ViewBuilder private var controls: some View {
        switch turn {
        case .ready, .paused:
            Button(turn == .ready ? "Start talking" : "Resume", systemImage: "mic.fill") { listen() }
                .disabled(model.isStreaming || phase != .active)
        case .review:
            Button("Review in chat", systemImage: "bubble.left") { close() }
        case .listening, .waiting, .speaking:
            HStack {
                Button("Pause", systemImage: "pause.fill") { pause(nil) }
                if turn == .speaking {
                    Button("Interrupt", systemImage: "mic.fill") { listen() }
                } else if turn == .listening, words.nilIfBlank != nil {
                    Button("Send now", systemImage: "arrow.up") { submit(words) }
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
        guard !needsReview else { pauseForReview(); return }
        guard phase == .active, !model.isStreaming else { return }
        note = nil
        answer = ""
        turn = .listening
        voice.silence()
    }

    private func submit(_ heard: String) {
        guard let owner, environment.sessionStore.ownerID == owner else { close(); return }
        if needsReview { pauseForReview(); return }
        guard turn.canSubmit(heard, active: phase == .active, streaming: model.isStreaming, messages: model.messages) else {
            pause("Voice stopped. Check for sensitive information and continue in chat.")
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
        answer = reply
        turn = .speaking
        voice.speak(reply)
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
