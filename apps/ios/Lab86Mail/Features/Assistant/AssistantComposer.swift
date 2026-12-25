import SwiftUI

// The glass composer of every Albatross conversation. At rest it is one line:
// attach, the field, dictation, and talk. Once the person writes, it opens to
// two rows: the field with the full width, then the attach control, the route
// words, and send or stop. The Ask page and the Albatross thread share it.
// The host owns the draft, the pending files, the file importer, and what a
// submit does.
struct AssistantComposer: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var voice = ConversationVoice()
    @State private var showVoice = false
    @Bindable var model: AssistantChatModel
    @Binding var draft: String
    @Binding var pendingFiles: [ComposeAttachment]
    var focus: FocusState<Bool>.Binding
    /// The thread passes its own placeholder; the chat reads the route.
    var placeholder: String? = nil
    /// The thread is its own context: it hides the scope line.
    var hidesContextChip = false
    /// "To the run: Step 2, Renew online" while the route is Run
    /// (docs/albatross-threads.md, lead decision 5).
    var routeLine: String? = nil
    /// "Stop and redirect" armed the composer: the strip says so, with Cancel.
    var armed: ComposerArmedNotice? = nil
    /// A reply runs on the server: an Ask waits until it ends.
    var sendDisabled = false
    /// Starts a spoken conversation. It takes the place of send while the
    /// field is empty.
    var onTalk: (() -> Void)? = nil
    let onSubmit: () -> Void
    /// The host presents the picker for the source the person chose.
    let onAttach: (ComposerAttachSource) -> Void

    // The secret notice (docs/albatross-secure-store.md, V9): the values in
    // the draft that look like a Social Security number, a card number, or
    // an API key. Return and the send control send without them; "Save in
    // Passwords and IDs" opens the add sheet with the first one.
    @State private var secretHits: [SecretShapeMatch] = []
    @State private var secretEditing: SecureItemEditorView.Target?
    @State private var draftBeforeSave: String?
    @State private var savedLine: String?
    @State private var savedLineTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 4) {
            notices
            if showVoice { voiceStrip }
            if !hidesContextChip, let scope = ComposerCopy.scopeLine(model.scope) {
                scopeLine(scope)
            }
            if !pendingFiles.isEmpty {
                filesStrip
            }
            // One row at rest. The field keeps its place in both forms, so
            // the keyboard and the cursor stay when the composer opens.
            HStack(spacing: 4) {
                if !isOpen { attachButton }
                field
                if !isOpen { trailingControls }
            }
            .padding(.horizontal, isOpen ? 0 : ComposerShape.gap)
            if isOpen { controls }
        }
        .padding(.top, isOpen ? 4 : ComposerShape.gap)
        .padding(.bottom, ComposerShape.gap)
        .paperUnderGlass(environment.theme.paperColor, in: .rect(cornerRadius: ComposerShape.radius))
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: ComposerShape.radius))
        .animation(reduceMotion ? nil : .smooth(duration: 0.24), value: isOpen)
        .frame(maxWidth: ChatLayout.composerMeasure)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .onChange(of: model.presentsVoice) { _, presenting in
            if presenting { endVoice() }
        }
        .onChange(of: model.sessionID) { _, _ in endVoice() }
        .onChange(of: phase) { _, next in
            if next == .background { endVoice() }
        }
        .onDisappear { endVoice() }
        .onChange(of: model.isStreaming) { _, streaming in
            if streaming {
                voice.input.stop()
                voice.silence()
            } else if phase == .active, model.errorMessage == nil, !model.canContinue,
                      let words = voice.reply(in: model.sessionID, last: model.messages.last) {
                voice.speak(words)
            }
        }
        // The conversation keeps its words while the page is away. So the notice
        // reads them again when the bar comes back, and when the feature starts.
        .onAppear { rescan(draft) }
        .onChange(of: environment.secureDetails.isEnabled) { _, _ in rescan(draft) }
        // The notice runs only when Passwords and IDs is on for the user.
        .task { await environment.secureDetails.load(environment.backend, ownerID: environment.sessionStore.ownerID) }
        .sheet(item: $secretEditing) { target in
            SecureItemEditorView(target: target) { item in finishSecretSave(item) }
            #if os(macOS)
            .macFormSheet()
            #endif
        }
    }

    private var isOpen: Bool {
        ComposerShape.isOpen(
            focused: focus.wrappedValue,
            hasContent: !draft.isEmpty || !pendingFiles.isEmpty,
            route: model.route,
            routePinned: model.routePinned,
            runAvailable: model.runRouteAvailable,
            speaking: showVoice,
            largeText: dynamicTypeSize.isAccessibilitySize
        )
    }

    private func endVoice() {
        voice.reset()
        showVoice = false
    }

    private var voiceStrip: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                if voice.isSpeaking {
                    Button("Stop speaking", systemImage: "stop.fill") { voice.silence() }
                } else {
                    Toggle("Speak replies", isOn: $voice.readsReplies)
                        .toggleStyle(.switch)
                        .fixedSize()
                    Spacer(minLength: 4)
                    if voice.input.isCapturing {
                        Text(voice.input.status)
                            .foregroundStyle(.secondary)
                    } else if !model.isStreaming, let last = model.messages.last, last.role == .assistant,
                              let words = last.text.nilIfBlank {
                        Button("Read aloud", systemImage: "speaker.wave.2") { voice.speak(words) }
                            .labelStyle(.iconOnly)
                    }
                }
                Spacer(minLength: 4)
                Button("Close voice", systemImage: "xmark", action: endVoice).labelStyle(.iconOnly)
            }
            if let error = voice.input.errorMessage { Text(error).foregroundStyle(.secondary) }
        }
        .font(.footnote)
        .padding(.horizontal, 16)
        .padding(.top, 6)
    }

    // MARK: - The rows

    @ViewBuilder private var notices: some View {
        if let armed {
            ComposerArmedStrip(notice: armed)
        } else if let routeLine, model.route == .run {
            Text(routeLine)
                .font(.caption)
                .foregroundStyle(environment.theme.accent2Color)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .accessibilityLabel(routeLine)
        }
        if let savedLine {
            Text(savedLine)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .accessibilityAddTraits(.updatesFrequently)
        } else if let hit = secretHits.first {
            ComposerSecretNotice(
                kind: hit.kind,
                onSave: hit.kind.saveKind == nil ? nil : { saveSecret(hit) },
                onSendWithout: sendWithoutSecrets
            )
        }
    }

    /// "In Team offsite": the scope of this chat, over the field.
    private func scopeLine(_ scope: String) -> some View {
        Text(scope)
            .font(.caption)
            .foregroundStyle(environment.theme.accentColor)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .accessibilityLabel(ComposerCopy.scopeAccessibilityLabel(model.scope))
    }

    private var filesStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(pendingFiles) { file in
                    Button {
                        pendingFiles.removeAll { $0.id == file.id }
                    } label: {
                        Label(file.filename, systemImage: "xmark.circle.fill")
                            .font(.caption)
                            .lineLimit(1)
                    }
                    .buttonStyle(.bordered)
                    .actionShape()
                }
            }
            .padding(.horizontal, 12)
        }
    }

    private var field: some View {
        TextField(placeholder ?? ComposerCopy.placeholder(for: model.route), text: $draft, axis: .vertical)
            // Plain style and an explicit flexible width: AppKit's default
            // field hugs its content, which collapsed the whole glass
            // composer to a pill on the Mac.
            .textFieldStyle(.plain)
            .frame(maxWidth: .infinity)
            .lineLimit(1...6)
            .focused(focus)
            .padding(.horizontal, isOpen ? 16 : 4)
            .padding(.top, isOpen ? 10 : 0)
            .padding(.bottom, isOpen ? 4 : 0)
            .disabled(voice.input.isCapturing)
            .onSubmit(submit)
            .onChange(of: draft) { _, next in
                // The notice first; the route classifier never reads a
                // secret-shaped value. The draft stays as typed.
                rescan(next)
                if !voice.input.isCapturing { model.updateDraft(routeText(next)) }
            }
            .onChange(of: voice.input.isCapturing) { _, capturing in
                // Classify the settled text, even if the final recognition
                // matched the last partial word for word. Preserve manual routes.
                if !capturing, !voice.input.transcript.isEmpty { model.updateDraft(routeText(draft)) }
            }
            .onKeyPress(.tab) {
                // Tab flips the route even before any text, so a person
                // can choose Hold first and then write.
                model.flipRoute()
                return .handled
            }
    }

    /// At the largest text sizes three words need the whole line, so the route
    /// stands over the controls.
    private var controls: some View {
        VStack(alignment: .leading, spacing: 4) {
            if dynamicTypeSize.isAccessibilitySize {
                routeControl
                    .padding(.horizontal, 4)
            }
            HStack(alignment: .center, spacing: 8) {
                attachButton
                if !dynamicTypeSize.isAccessibilitySize { routeControl }
                Spacer(minLength: 8)
                trailingControls
            }
        }
        .padding(.horizontal, ComposerShape.gap)
    }

    private var routeControl: some View {
        RouteControl(
            route: model.route,
            isPinned: model.routePinned,
            runAvailable: model.runRouteAvailable,
            onSelect: { model.presetRoute($0) },
            onFlip: model.flipRoute
        )
    }

    /// Stop while Albatross works. Else dictation, then send, or talk while
    /// there is nothing to send.
    private var trailingControls: some View {
        HStack(spacing: ComposerShape.gap) {
            if model.isStreaming {
                stopButton
            } else {
                DictationButton(voice: voice, draft: $draft, stopsOnDisappear: false) {
                    showVoice = true
                    focus.wrappedValue = false
                }
                .disabled(model.isUploading)
                if let onTalk, draft.isEmpty, pendingFiles.isEmpty, !voice.input.isCapturing {
                    talkButton(onTalk)
                } else {
                    sendButton
                }
            }
        }
    }

    /// Files, Photos, and the camera on iOS, behind one glyph.
    private var attachButton: some View {
        Menu {
            ForEach(ComposerAttachSource.available) { source in
                Button(source.label) { onAttach(source) }
            }
        } label: {
            Image(systemName: "paperclip")
                .frame(width: ComposerShape.control, height: ComposerShape.control)
                .contentShape(ComposerShape.touch)
        }
        // Plain everywhere: AppKit's default bordered control painted a
        // grey field behind every glyph in the composer.
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .disabled(model.isStreaming || model.isUploading || pendingFiles.count >= AssistantComposerFiles.limit)
        .accessibilityLabel("Attach")
    }

    private var stopButton: some View {
        Button(action: model.stop) {
            Image(systemName: "stop.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Color(uiColor: .systemBackground))
                .frame(width: ComposerShape.control, height: ComposerShape.control)
                .background(Circle().fill(Color.primary))
                .contentShape(ComposerShape.touch)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop responding")
    }

    /// A spoken conversation. Quiet, because send is the filled control.
    private func talkButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "waveform")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(environment.theme.accentColor)
                .frame(width: ComposerShape.control, height: ComposerShape.control)
                .background(Circle().fill(environment.theme.accentSoftColor))
                .contentShape(ComposerShape.touch)
        }
        .buttonStyle(.plain)
        .disabled(model.isUploading || model.isHolding)
        .accessibilityLabel("Talk to Albatross")
    }

    /// The one filled color of the screen: accent on Ask, the Hold accent on
    /// Hold and Run.
    private var sendButton: some View {
        Button(action: submit) {
            Image(systemName: "arrow.up")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(canSend ? ThemeStore.onAccentColor : .white)
                .frame(width: ComposerShape.control, height: ComposerShape.control)
                .background(Circle().fill(canSend ? routeTint : Color.secondary.opacity(0.4)))
                .contentShape(ComposerShape.touch)
        }
        .buttonStyle(.plain)
        .disabled(!canSend || sendDisabled)
        .accessibilityLabel(model.isUploading ? "Uploading" : "Send")
    }

    var canSend: Bool {
        (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingFiles.isEmpty)
            && !model.isUploading && !voice.input.isCapturing
    }

    // MARK: - The secret notice

    /// Return and the send control: the draft as it is, or without its
    /// secret-shaped values while the notice shows (decision 14).
    private func submit() {
        guard !sendDisabled, canSend else { return }
        // The last look before the words leave, not the one of an older draft.
        rescan(draft)
        if secretHits.isEmpty {
            voice.prepareReply(in: model.sessionID, lastID: model.messages.last?.id)
            onSubmit()
        } else {
            sendWithoutSecrets()
        }
    }

    private func rescan(_ text: String) {
        secretHits = environment.secureDetails.isEnabled ? SecureDraftScan.detect(text) : []
    }

    /// The draft as the route classifier may see it: each secret-shaped
    /// value as its marker, the same as the server's redaction.
    private func routeText(_ text: String) -> String {
        guard environment.secureDetails.isEnabled, !secretHits.isEmpty else { return text }
        return SecureDraftScan.redact(text).text
    }

    /// "Send without it": each value becomes its marker, and the draft goes.
    private func sendWithoutSecrets() {
        guard !sendDisabled, canSend else { return }
        let redacted = SecureDraftScan.redact(draft)
        draft = redacted.text
        secretHits = []
        voice.prepareReply(in: model.sessionID, lastID: model.messages.last?.id)
        onSubmit()
    }

    /// "Save in Passwords and IDs": the value leaves the draft and goes to
    /// the add sheet. A cancel puts the draft back as it was.
    private func saveSecret(_ hit: SecretShapeMatch) {
        guard let kind = hit.kind.saveKind, hit.range.upperBound <= draft.endIndex else { return }
        let value = String(draft[hit.range])
        draftBeforeSave = draft
        draft = SecureDraftScan.removing([hit], from: draft)
        secretHits = []
        switch kind {
        case .idNumber:
            secretEditing = .newID(type: .ssn, number: value)
        case .apiKey:
            secretEditing = .newKey(site: nil, label: nil, key: value)
        case .signIn, .dateOfBirth:
            secretEditing = nil
        }
    }

    private func finishSecretSave(_ item: SecureItemView?) {
        if item == nil {
            if let before = draftBeforeSave { draft = before }
        } else {
            savedLine = ComposerNoticeCopy.savedLine
            savedLineTask?.cancel()
            savedLineTask = Task {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                savedLine = nil
            }
        }
        draftBeforeSave = nil
    }

    private var routeTint: Color {
        model.route == .ask ? environment.theme.accentColor : environment.theme.accent2Color
    }
}

/// The geometry of the composer. The corner is the control radius plus the
/// gap around it, so the round controls follow the edge.
enum ComposerShape {
    static let control: CGFloat = 36
    static let gap: CGFloat = 8
    static let radius: CGFloat = control / 2 + gap
    /// Each 36 pt control takes a 44 pt touch.
    static var touch: some Shape { Circle().inset(by: -4) }

    /// One line while nobody writes. The two-row form shows as soon as the
    /// route words or a wide field are useful.
    static func isOpen(
        focused: Bool,
        hasContent: Bool,
        route: BarRoute,
        routePinned: Bool,
        runAvailable: Bool,
        speaking: Bool,
        largeText: Bool
    ) -> Bool {
        #if os(macOS)
        return true
        #else
        return focused || hasContent || route != .ask || routePinned || runAvailable || speaking || largeText
        #endif
    }
}

/// The words of the composer that the route decides.
enum ComposerCopy {
    static let askPlaceholder = "Ask Albatross"
    static let holdPlaceholder = "Hand this to Albatross"

    static func placeholder(for route: BarRoute) -> String {
        switch route {
        case .ask: askPlaceholder
        case .hold: holdPlaceholder
        case .run: ThreadState.running.composerPlaceholder
        }
    }

    /// "In Team offsite" over the field of a scoped chat. Nil for the
    /// global chat.
    static func scopeLine(_ scope: AssistantChatScope) -> String? {
        if scope.mailThread != nil { return scope.label?.nilIfBlank ?? "Selected email" }
        guard scope.kind != .global else { return nil }
        return "In \(scope.label ?? (scope.kind == .work ? "this Albatross" : "this area"))"
    }

    static func scopeAccessibilityLabel(_ scope: AssistantChatScope) -> String {
        if scope.mailThread != nil { return "Selected email, \(scope.label ?? "Mail")" }
        return "Attached \(scope.kind == .work ? "Work" : "Area") context: \(scope.label ?? "Current context")"
    }
}

/// What the composer says while "Stop and redirect" waits for its note
/// (docs/albatross-threads.md, T8).
struct ComposerArmedNotice {
    let text: String
    let onCancel: () -> Void
}

/// One line above the field with "Cancel" at the trailing edge.
struct ComposerArmedStrip: View {
    @Environment(AppEnvironment.self) private var environment
    let notice: ComposerArmedNotice

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(notice.text)
                .font(.footnote)
                .foregroundStyle(environment.theme.accent2Color)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Button("Cancel", action: notice.onCancel)
                .buttonStyle(.borderless)
                .font(.footnote.weight(.medium))
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityElement(children: .contain)
    }
}

/// The attachments a host reads from the file importer: at most five files,
/// 25 MB together.
enum AssistantComposerFiles {
    static let limit = 5
    static let byteLimit = 25 * 1_024 * 1_024

    static func importing(_ urls: [URL], into pending: inout [ComposeAttachment]) {
        let available = max(0, limit - pending.count)
        for url in urls.prefix(available) {
            let secured = url.startAccessingSecurityScopedResource()
            defer { if secured { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url, options: [.mappedIfSafe]) else { continue }
            let values = try? url.resourceValues(forKeys: [.contentTypeKey, .nameKey])
            let filename = values?.name ?? url.lastPathComponent
            // The type the server takes for this file, when it takes one.
            let declared = values?.contentType?.preferredMIMEType
            let attachment = ComposeAttachment(
                filename: filename,
                contentType: ChatAttachmentRules.mediaType(filename: filename, declared: declared)
                    ?? declared ?? ChatAttachmentRules.defaultMediaType,
                data: data
            )
            guard fits(attachment, with: pending) else { continue }
            pending.append(attachment)
        }
    }

    /// True when one more file stays inside the count and the byte limits.
    static func fits(_ attachment: ComposeAttachment, with pending: [ComposeAttachment]) -> Bool {
        guard pending.count < limit else { return false }
        let total = pending.reduce(0) { $0 + $1.data.count } + attachment.data.count
        return total <= byteLimit
    }
}
