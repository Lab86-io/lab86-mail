import SwiftStreamingMarkdown
import SwiftUI
import UniformTypeIdentifiers

// Compose as authoring a document, not filling a form: identity header,
// hairline recipient rows, the subject as the page's display-face headline,
// and a borderless body. The send contract is unchanged.
struct ComposeView: View {
    // On the Mac a confirmation action in a sheet is the default button, and
    // Return would press it from any field. Send is the primary action there.
    private static var sendPlacement: ToolbarItemPlacement {
        #if os(macOS)
        .primaryAction
        #else
        .confirmationAction
        #endif
    }

    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var accountID = ""
    @State private var to = ""
    @State private var cc = ""
    @State private var bcc = ""
    @State private var subject = ""
    @State private var bodyText = ""
    @State private var isSending = false
    /// The draft is discarded or sent: no autosave may write it again.
    @State private var isClosing = false
    @State private var errorMessage: String?
    @State private var mode = "new"
    @State private var sourceThreadID: String?
    @State private var sourceMessageID: String?
    @State private var replyAll = false
    @State private var attachments: [ComposeAttachment] = []
    @State private var attachmentsKey: String?
    // The saved files that go with the draft, as removable rows
    // (docs/albatross-goal-runs.md, G3). The server reads the bytes at send time.
    @State private var fileAttachments: [DraftAttachment] = []
    // The last send needed a permission for a sealed file: "Open on the web".
    @State private var sendNeedsWeb = false
    @State private var draftID: String?
    @State private var showsCopyFields = false
    @State private var isImporting = false
    @State private var sendsLater = false
    @State private var sendLaterDate = Date.now.addingTimeInterval(60 * 60)
    @State private var undoSendSeconds = 10
    @State private var showsCustomSchedule = false
    @State private var previewsMarkdown = false
    @State private var showsDiscardConfirmation = false
    @State private var didSeedDraft = false
    @State private var baselineFingerprint = ""
    @State private var isSavingDraft = false
    /// Draft saves run one at a time, in order.
    @State private var draftSaves = SerialSaveChain()
    @State private var isDraftingWithAlbatross = false
    // Round 2 (FEATURES item 11): the mailbox signature the server adds on
    // send, with a Leave off control, and the saved replies menu.
    @State private var signatures: [MailSignature] = []
    @State private var includeSignature = true
    @State private var savedReplies: [SavedReply] = []
    @State private var savedRepliesState: SavedRepliesState = .idle
    // Send-as (Gmail "Send mail as"): the address the user picked, or the
    // address of a restored draft. Nil uses the mailbox default (for a reply,
    // the address the original was sent to).
    @State private var fromAddress: String?
    // The send-as list of each mailbox, by account id.
    @State private var sendAsPages: [String: SendAsPage] = [:]
    // The mailbox of the message that a reply or a forward answers. Only its
    // list asks the server for the address the original was sent to.
    @State private var anchorAccountID: String?
    @FocusState private var focusedField: Field?

    private enum SavedRepliesState: Equatable {
        case idle, loading, loaded, failed
    }

    private enum Field: Hashable {
        case to, cc, bcc, subject, body
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    fromRow
                    hairline
                    recipientRows
                    subjectField
                    hairline
                    bodyEditor
                    signatureRow
                    if !attachments.isEmpty {
                        attachmentRows
                    }
                    if !fileAttachments.isEmpty {
                        fileAttachmentRows
                    }
                    if let errorMessage {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                            if sendNeedsWeb, let url = draftWebURL {
                                Button(GoalRunCopy.openOnWeb) { openURL(url) }
                                    .buttonStyle(.borderless)
                                    .font(.footnote.weight(.medium))
                            }
                        }
                            .padding(.horizontal, 20)
                            .padding(.top, 10)
                    }
                }
                .padding(.bottom, 24)
            }
            // A sheet is a raised layer: it sits one step above the page, so
            // its edge reads against the dimmed page in dark mode too (D26).
            .scrollContentBackground(.hidden)
            .background(environment.theme.elevatedColor)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { utilityStrip }
            .navigationTitle(navigationTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        if isDirty {
                            showsDiscardConfirmation = true
                        } else {
                            dismiss()
                        }
                    }
                }
                ToolbarItem(placement: Self.sendPlacement) {
                    Button {
                        Task { await send() }
                    } label: {
                        if isSending {
                            ProgressView()
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(canSend ? ThemeStore.onAccentColor : .white)
                                .frame(width: 32, height: 32)
                                .background(
                                    Circle().fill(
                                        canSend ? environment.theme.accentColor : Color.secondary.opacity(0.4)
                                    )
                                )
                        }
                    }
                    .disabled(!canSend || isSending)
                    // Command-Return sends. Plain Return never does: in the
                    // address fields it picks a person or makes a chip.
                    .keyboardShortcut(.return, modifiers: .command)
                    .accessibilityLabel(sendsLater ? "Schedule" : "Send")
                }
            }
            .onAppear {
                if let pending = environment.navigation.pendingCompose {
                    to = pending.recipient
                    cc = pending.cc
                    bcc = pending.bcc
                    subject = pending.subject
                    bodyText = pending.body
                    mode = pending.mode
                    sourceThreadID = pending.threadID
                    sourceMessageID = pending.messageID
                    replyAll = pending.replyAll
                    attachmentsKey = pending.attachmentsKey
                    draftID = pending.draftID
                    showsCopyFields = !pending.cc.isEmpty || !pending.bcc.isEmpty
                    if let pendingAccount = pending.accountID { accountID = pendingAccount }
                    fromAddress = pending.fromAddress?.nilIfBlank
                    fileAttachments = pending.fileAttachments
                    environment.navigation.pendingCompose = nil
                    if let key = pending.attachmentsKey {
                        Task { await loadAttachments(key: key) }
                    }
                }
                if accountID.isEmpty {
                    accountID = environment.store.accounts.first(where: \.isPrimary)?.id
                        ?? environment.store.accounts.first?.id
                        ?? ""
                }
                if anchorAccountID == nil { anchorAccountID = accountID.nilIfBlank }
                if focusedField == nil {
                    focusedField = mode == "new" && to.isEmpty ? .to : .body
                }
                Task {
                    await loadSendingPreferences()
                    await MainActor.run {
                        baselineFingerprint = draftFingerprint
                        didSeedDraft = true
                    }
                }
                Task { await loadSignatures() }
            }
            .task(id: sendAsLoadKey) { await loadSendAs() }
            .task(id: draftFingerprint) {
                guard didSeedDraft, hasMeaningfulDraft, isDirty, !isSending, !isClosing else { return }
                do {
                    try await Task.sleep(for: .milliseconds(850))
                    try Task.checkCancellation()
                    // A send or a discard can start during the wait.
                    guard !isSending, !isClosing else { return }
                    await persistDraft()
                } catch {
                    // A newer edit owns the next debounced save.
                    guard !error.isCancellation else { return }
                    errorMessage = "Couldn’t save this draft yet. Your text remains here."
                }
            }
            .interactiveDismissDisabled(isDirty)
            .confirmationDialog(
                "Keep this draft?",
                isPresented: $showsDiscardConfirmation,
                titleVisibility: .visible
            ) {
                Button("Keep Draft") {
                    Task {
                        // The composer closes only after the draft is saved.
                        // A failed or cancelled save keeps the text here.
                        guard hasMeaningfulDraft else {
                            dismiss()
                            return
                        }
                        if await persistDraft() {
                            dismiss()
                        } else if errorMessage == nil {
                            errorMessage = "Couldn’t save this draft yet. Your text remains here."
                        }
                    }
                }
                Button("Discard Draft", role: .destructive) {
                    Task {
                        // No new autosave starts, and a save that is still
                        // on its way ends before the delete, so the draft
                        // cannot come back.
                        isClosing = true
                        await draftSaves.settle()
                        if let draftID { try? await environment.store.deleteDraft(id: draftID) }
                        if let attachmentsKey {
                            try? await MailIntentAttachmentStore.shared.remove(draftID: attachmentsKey)
                        }
                        dismiss()
                    }
                }
                Button("Continue Editing", role: .cancel) {}
            } message: {
                Text("Albatross can keep the message as a draft, including its local attachment copies.")
            }
            .sheet(isPresented: $showsCustomSchedule) {
                NavigationStack {
                    Form {
                        DatePicker(
                            "Send",
                            selection: $sendLaterDate,
                            in: Date.now.addingTimeInterval(60)...Date.now.addingTimeInterval(30 * 24 * 60 * 60),
                            displayedComponents: [.date, .hourAndMinute]
                        )
                    }
                    .navigationTitle("Custom Send Time")
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Cancel") { showsCustomSchedule = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") {
                                sendsLater = true
                                showsCustomSchedule = false
                            }
                        }
                    }
                }
                .presentationDetents([.medium])
            }
            .fileImporter(
                isPresented: $isImporting,
                allowedContentTypes: [.item],
                allowsMultipleSelection: true,
                onCompletion: importFiles
            )
        }
        .presentationBackground(environment.theme.elevatedColor)
    }

    private var hairline: some View {
        Divider()
            .overlay(environment.theme.hairlineColor)
            .padding(.leading, 20)
    }

    // Which address is sending, always visible — this is a multi-account app.
    // Each mailbox is one row. A mailbox with more than one usable send-as
    // address (Gmail "Send mail as") lists each address under its own name.
    private var fromRow: some View {
        Menu {
            ForEach(fromGroups) { group in
                if group.offersAddressChoice {
                    Section(group.accountEmail) {
                        ForEach(group.choices) { choice in fromButton(choice) }
                    }
                } else if let choice = group.choices.first {
                    fromButton(choice)
                }
            }
        } label: {
            HStack(spacing: 10) {
                InitialsAvatar(name: selectedFrom?.name ?? selectedFromEmail, seed: accountID, size: 30)
                VStack(alignment: .leading, spacing: 1) {
                    Text("From")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack(spacing: 6) {
                        Text(selectedFromEmail)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.primary)
                            .layoutPriority(1)
                        if let name = selectedFrom?.name {
                            Text(name)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .lineLimit(1)
                }
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                Spacer()
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        // The row draws its own chevron; AppKit's menu chrome (indicator +
        // bordered button) doubled it and collided with the avatar.
        .menuIndicator(.hidden)
        .buttonStyle(.plain)
        // The address of a send in progress does not change.
        .disabled(isSending)
        .accessibilityLabel(fromAccessibilityLabel)
    }

    private func fromButton(_ choice: FromChoice) -> some View {
        Button {
            accountID = choice.accountID
            fromAddress = SendAsRules.userAddress(after: choice)
        } label: {
            if choice.id == selectedFrom?.id {
                Label(choice.email, systemImage: "checkmark")
            } else {
                Text(choice.email)
            }
            if let name = choice.name { Text(name) }
        }
    }

    private var fromGroups: [FromChoiceGroup] {
        SendAsRules.groups(accounts: environment.store.accounts, pages: sendAsPages)
    }

    private var selectedFrom: FromChoice? {
        SendAsRules.selected(
            in: fromGroups,
            accountID: accountID,
            address: SendAsRules.preferredAddress(userAddress: fromAddress, page: sendAsPages[accountID])
        )
    }

    private var selectedFromEmail: String {
        selectedFrom?.email ?? "Choose account"
    }

    private var fromAccessibilityLabel: String {
        guard let selectedFrom else { return "From: choose account" }
        if let name = selectedFrom.name { return "From \(name), \(selectedFrom.email)" }
        return "From \(selectedFrom.email)"
    }

    /// The `fromAddress` field of this send (web: `sendFromAddress`).
    private var sendFromAddress: String? {
        SendAsRules.sendAddress(page: sendAsPages[accountID], selected: selectedFrom, userAddress: fromAddress)
    }

    private var sendAsLoadKey: String {
        ([accountID, anchorAccountID ?? "", mode, sourceMessageID ?? "", sourceThreadID ?? ""]
            + environment.store.accounts.map(\.id)).joined(separator: "\u{1F}")
    }

    /// Reads the send-as list of each mailbox, the sending mailbox first. A
    /// list that does not load leaves that mailbox on its own address.
    private func loadSendAs() async {
        let anchor = SendAsAnchor(mode: mode, messageID: sourceMessageID, threadID: sourceThreadID)
        var ids = environment.store.accounts.map(\.id).filter { $0 != accountID }
        if !accountID.isEmpty { ids.insert(accountID, at: 0) }
        for id in ids {
            guard !Task.isCancelled else { return }
            let page = await environment.sendAs.page(accountID: id, anchor: id == anchorAccountID ? anchor : nil)
            guard !Task.isCancelled else { return }
            if let page { sendAsPages[id] = page }
        }
    }

    // To, Cc, and Bcc are chip fields with recipient search. Each binds to
    // the same comma-separated string as before, so drafts, reply prefill,
    // and the send path are unchanged.
    @ViewBuilder private var recipientRows: some View {
        recipientField("To", text: $to, field: .to) {
            if !showsCopyFields {
                Button("Cc, Bcc") {
                    showsCopyFields = true
                    focusedField = .cc
                }
                .font(RecipientFieldMetrics.font)
                .foregroundStyle(.secondary)
                .buttonStyle(.plain)
                .modifier(RecipientLinkPointer())
                .padding(.vertical, RecipientChipMetrics.verticalInset)
            }
        }
        hairline
        if showsCopyFields {
            recipientField("Cc", text: $cc, field: .cc) { EmptyView() }
            hairline
            recipientField("Bcc", text: $bcc, field: .bcc) { EmptyView() }
            hairline
        }
    }

    private func recipientField<Accessory: View>(
        _ title: String,
        text: Binding<String>,
        field: Field,
        @ViewBuilder accessory: @escaping () -> Accessory
    ) -> some View {
        RecipientField(
            title: title,
            value: text,
            focus: $focusedField,
            focusValue: field,
            isFocused: focusedField == field,
            theme: environment.theme,
            searcher: environment.recipientSearch,
            fromAccountID: accountID.nilIfBlank,
            excluding: addresses(outside: field),
            onSubmitEmpty: { focusedField = nextField(after: field) },
            accessory: accessory
        )
    }

    /// Addresses in the other recipient fields, so a person is not suggested twice.
    private func addresses(outside field: Field) -> [String] {
        [(Field.to, to), (Field.cc, cc), (Field.bcc, bcc)]
            .filter { $0.0 != field }
            .flatMap { RecipientAddressParser.addresses(in: $0.1) }
    }

    private func nextField(after field: Field) -> Field {
        switch field {
        case .to: showsCopyFields ? .cc : .subject
        case .cc: .bcc
        default: .subject
        }
    }

    // The subject is the page headline, set in the display face.
    private var subjectField: some View {
        TextField("Subject", text: $subject, axis: .vertical)
            .font(environment.theme.displayType.displayFont(size: 24))
            .lineLimit(1...3)
            .focused($focusedField, equals: .subject)
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
    }

    @ViewBuilder private var bodyEditor: some View {
        if previewsMarkdown {
            Group {
                if bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ContentUnavailableView(
                        "Nothing to Preview",
                        systemImage: "doc.richtext",
                        description: Text("Switch to Write and add message text.")
                    )
                } else {
                    MarkdownView(text: bodyText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .accessibilityLabel("Message preview")
        } else {
            TextField("Write your message…", text: $bodyText, axis: .vertical)
                .font(.body)
                .lineLimit(10...)
                .focused($focusedField, equals: .body)
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .accessibilityLabel("Message body")
        }
    }

    /// The signature the server adds below this message, and the control
    /// that leaves it off for this one message.
    @ViewBuilder private var signatureRow: some View {
        if let signature = activeSignature {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                if includeSignature {
                    Text(signature.text)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityLabel("Signature: \(signature.text)")
                } else {
                    Text("This message goes out without your signature.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Button(includeSignature ? "Leave off" : "Add it back") {
                    includeSignature.toggle()
                }
                .font(.footnote.weight(.medium))
                .buttonStyle(.plain)
                .foregroundStyle(environment.theme.accentColor)
            }
            .padding(.horizontal, 20)
            .padding(.top, 14)
        }
    }

    private var activeSignature: MailSignature? {
        MailSignature.active(in: signatures, account: accountID)
    }

    // Saved replies go after what the user wrote. The menu loads them with
    // the composer, and again after a failure.
    private var savedRepliesMenu: some View {
        Menu {
            switch savedRepliesState {
            case .idle, .loading:
                Text("Loading saved replies…")
            case .failed:
                Button("Saved replies could not load. Try again") {
                    Task { await loadSavedReplies() }
                }
            case .loaded where savedReplies.isEmpty:
                Text("No saved replies yet. Add them in Settings.")
            case .loaded:
                Section("Saved replies") {
                    ForEach(savedReplies) { reply in
                        Button {
                            bodyText = SavedReply.insert(reply.body, into: bodyText)
                            previewsMarkdown = false
                            focusedField = .body
                        } label: {
                            Text(reply.name)
                            if !reply.preview.isEmpty { Text(reply.preview) }
                        }
                    }
                }
            }
        } label: {
            Image(systemName: "text.insert")
                .padding(.horizontal, 10)
                .padding(.vertical, 9)
                .contentShape(.rect)
        }
        .menuIndicator(.hidden)
        .buttonStyle(.plain)
        #if os(macOS)
        // The trigger is an icon; the Mac names it on hover.
        .help("Insert a saved reply")
        #endif
        .accessibilityLabel("Insert a saved reply")
        .task { if savedRepliesState == .idle { await loadSavedReplies() } }
    }

    private func loadSignatures() async {
        guard let loaded = try? await MailTemplatesClient(tools: environment.tools).signatures() else { return }
        signatures = loaded
    }

    private func loadSavedReplies() async {
        savedRepliesState = .loading
        do {
            savedReplies = try await MailTemplatesClient(tools: environment.tools).savedReplies()
            savedRepliesState = .loaded
        } catch {
            // A read the view gave up on loads again next time; it did not fail.
            savedRepliesState = error.isCancellation ? .idle : .failed
        }
    }

    /// The saved files that go with the draft: the name, then the format,
    /// the size, and "From Albatross", or the sealed line. Remove takes the
    /// row out of the draft; the next save writes the new list.
    private var fileAttachmentRows: some View {
        VStack(alignment: .leading, spacing: 0) {
            hairline
            ForEach(fileAttachments) { attachment in
                DraftAttachmentRow(attachment: attachment) {
                    fileAttachments.removeAll { $0.id == attachment.id }
                }
                hairline
            }
        }
    }

    /// The send permission for a sealed file lives on the web this round. The
    /// link opens this draft there, so the user does not start over.
    private var draftWebURL: URL? {
        ComposeWebLink.draftURL(base: environment.configuration.apiBaseURL, accountID: accountID, draftID: draftID)
    }

    private var attachmentRows: some View {
        VStack(alignment: .leading, spacing: 0) {
            hairline
            ForEach(attachments) { attachment in
                HStack(spacing: 10) {
                    Image(systemName: "paperclip")
                        .foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(attachment.filename)
                            .font(.subheadline)
                            .lineLimit(1)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.data.count), countStyle: .file))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Remove", systemImage: "xmark.circle.fill") {
                        attachments.removeAll { $0.id == attachment.id }
                    }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
                hairline
            }
        }
        .padding(.top, 8)
    }

    // The floating tool strip: attach and delivery, detached from the
    // keyboard edge — a tool palette, not a system bar. At accessibility
    // text sizes the two groups stack, so no word wraps one letter to a
    // line, and the glass is a rounded rectangle at every height (D1).
    private var utilityStrip: some View {
        Group {
            if ComposeToolStripLayout.resolve(dynamicTypeSize: dynamicTypeSize) == .stacked {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) { stripTools }
                    deliveryMenu
                }
            } else {
                HStack(spacing: 4) {
                    stripTools
                    Spacer(minLength: 0)
                    deliveryMenu
                }
            }
        }
        .padding(6)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22, style: .continuous))
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    @ViewBuilder private var stripTools: some View {
        Button("Attach") { isImporting = true }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(.primary)
            .buttonStyle(.plain)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
        Button {
            previewsMarkdown.toggle()
        } label: {
            Label(previewsMarkdown ? "Write" : "Preview", systemImage: previewsMarkdown ? "pencil" : "eye")
                .labelStyle(.iconOnly)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .accessibilityLabel(previewsMarkdown ? "Write message" : "Preview formatting")
        Button {
            Task { await draftWithAlbatross() }
        } label: {
            if isDraftingWithAlbatross {
                ProgressView()
            } else {
                Image(systemName: "square.and.pencil")
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .disabled(isDraftingWithAlbatross)
        .accessibilityLabel("Draft with Albatross")
        savedRepliesMenu
    }

    private var deliveryMenu: some View {
        Menu {
            Button("Send now") { sendsLater = false }
            Button("In 1 hour") {
                sendsLater = true
                sendLaterDate = .now.addingTimeInterval(60 * 60)
            }
            Button("Tomorrow at 9:00") {
                sendsLater = true
                let calendar = Calendar.autoupdatingCurrent
                let tomorrow = calendar.date(byAdding: .day, value: 1, to: .now) ?? .now
                sendLaterDate = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
            }
            Button("Custom date and time…") {
                showsCustomSchedule = true
            }
        } label: {
            // The full date when it fits; a narrow strip gets the date
            // without the year, then that line cut short. The spoken label
            // always reads the full date.
            ViewThatFits(in: .horizontal) {
                deliveryText(deliveryLabel).fixedSize(horizontal: true, vertical: false)
                deliveryText(shortDeliveryLabel).fixedSize(horizontal: true, vertical: false)
                deliveryText(shortDeliveryLabel)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .contentShape(.rect)
        }
        .menuIndicator(.hidden)
        .accessibilityLabel("Delivery: \(deliveryLabel)")
    }

    private func deliveryText(_ label: String) -> some View {
        Text(label)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(sendsLater ? environment.theme.accentColor : .secondary)
            .lineLimit(1)
    }

    private var deliveryLabel: String {
        ComposeDeliveryLabel.full(sendsLater: sendsLater, date: sendLaterDate)
    }

    private var shortDeliveryLabel: String {
        ComposeDeliveryLabel.short(sendsLater: sendsLater, date: sendLaterDate)
    }

    private var navigationTitle: String {
        switch mode {
        case "reply": replyAll ? "Reply All" : "Reply"
        case "forward": "Forward"
        default: "New Message"
        }
    }

    private var canSend: Bool {
        !accountID.isEmpty
            && (mode == "reply" || !to.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            && (mode != "new" || !subject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var hasMeaningfulDraft: Bool {
        !to.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !cc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !bcc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !subject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !attachments.isEmpty
            || !fileAttachments.isEmpty
    }

    private var isDirty: Bool {
        didSeedDraft && draftFingerprint != baselineFingerprint
    }

    private var draftFingerprint: String {
        [
            accountID,
            fromAddress ?? "",
            to,
            cc,
            bcc,
            subject,
            bodyText,
            sendsLater ? String(Int(sendLaterDate.timeIntervalSince1970)) : "",
            attachments.map { "\($0.filename):\($0.data.count)" }.joined(separator: "|"),
            fileAttachments.map(\.fileID).joined(separator: "|"),
        ].joined(separator: "\u{1F}")
    }

    private func send() async {
        if let problem = RecipientAddressParser.firstInvalidEntry(in: [to, cc, bcc]) {
            errorMessage = Self.invalidRecipientMessage(problem)
            return
        }
        isSending = true
        sendNeedsWeb = false
        defer { isSending = false }
        // A send that fails keeps the composer open, and each such path
        // saves the latest edits first: an autosave that woke during the
        // send did not save. The send's own message comes after the save,
        // so a save that works does not clear it.
        // The request, the held-send record, and a refusal all use the
        // mailbox of this send, even when the selection changes later.
        let submittedAccountID = accountID
        do {
            let attachmentKey = attachmentsKey ?? (attachments.isEmpty ? nil : "compose-\(UUID().uuidString)")
            if let attachmentKey {
                try await MailIntentAttachmentStore.shared.saveComposeAttachments(
                    attachments,
                    draftID: attachmentKey
                )
            }
            let from = sendFromAddress
            let submission = try await environment.store.sendCompose(
                mode: mode == "reply" && replyAll ? "reply_all" : mode,
                accountID: submittedAccountID,
                threadID: sourceThreadID,
                messageID: sourceMessageID,
                to: to,
                cc: cc,
                bcc: bcc,
                subject: subject,
                body: bodyText,
                attachments: attachments,
                sendAt: sendsLater ? sendLaterDate : nil,
                undoSeconds: sendsLater ? 0 : undoSendSeconds,
                includeSignature: includeSignature,
                fromAddress: from,
                draftAttachments: fileAttachments
            )
            switch submission {
            case .pending(let receipt):
                guard let ownerID = environment.sessionStore.ownerID else {
                    throw BackendError.unauthorized
                }
                let snapshot = ComposeDraftSnapshot(
                    recipient: to,
                    cc: cc,
                    bcc: bcc,
                    subject: subject,
                    body: bodyText,
                    mode: mode,
                    accountID: submittedAccountID,
                    threadID: sourceThreadID,
                    messageID: sourceMessageID,
                    replyAll: replyAll,
                    attachmentsKey: attachmentKey,
                    draftID: draftID,
                    fromAddress: from,
                    fileAttachments: fileAttachments
                )
                environment.pendingSends.register(receipt: receipt, ownerID: ownerID, snapshot: snapshot)
            case .scheduled, .sent:
                // No new autosave starts, and the draft goes after any save
                // that is still on its way.
                isClosing = true
                await draftSaves.settle()
                if let draftID { try? await environment.store.deleteDraft(id: draftID) }
                if let attachmentKey {
                    try? await MailIntentAttachmentStore.shared.remove(draftID: attachmentKey)
                }
            case .unconfirmed:
                // Keep the message and its draft; the person checks Sent
                // before deciding to send again.
                await persistDraft()
                errorMessage = "Albatross couldn’t confirm this was sent. Check Sent before sending again."
                return
            }
            dismiss()
        } catch let refusal as ComposeFromRefusal {
            // The draft stays open. The list may have changed in Gmail, so
            // the From control reads it again. Without a new list, the next
            // send leaves the address to the server.
            await persistDraft()
            errorMessage = refusal.localizedDescription
            if accountID == submittedAccountID { fromAddress = nil }
            sendAsPages[submittedAccountID] = nil
            environment.sendAs.invalidate(accountID: submittedAccountID)
            await loadSendAs()
        } catch let refusal as DraftAttachmentRefusal {
            // The draft stays open with its rows. A sealed file that needs a
            // send permission sends the user to the web for it; the line
            // names the item, the file, and the domain. The web link opens
            // the saved draft, so the latest edits are saved first, and the
            // link shows only when that save worked.
            let sealed = fileAttachments.filter(\.sealed)
            let offersWeb = refusal.code.offersWeb
            let saved = await persistDraft()
            errorMessage = refusal.line(fileName: sealed.count == 1 ? sealed[0].name : nil)
            sendNeedsWeb = offersWeb && saved
        } catch {
            guard !error.isCancellation else { return }
            await persistDraft()
            errorMessage = error.localizedDescription
        }
    }

    /// The send check names the first entry that is not an address.
    static func invalidRecipientMessage(_ entry: String) -> String {
        "“\(entry)” is not a complete email address. Correct it or remove it, then send."
    }

    private func loadSendingPreferences() async {
        do {
            let result = try await environment.backend.get(path: "/api/prefs")
            undoSendSeconds = Int(result["prefs"]?["undoSendSeconds"]?.doubleValue ?? 10)
        } catch {
            // The shared default remains safe while offline; Settings and the
            // server still own the durable preference.
            undoSendSeconds = 10
        }
    }

    /// True when the draft is saved now. Saves run one at a time: each save
    /// waits for the one before it, then writes the fields as they are at
    /// that time. An older edit never writes after a newer one, and the id
    /// of a new draft reaches the next save, so one draft never becomes two.
    @discardableResult
    private func persistDraft() async -> Bool {
        await draftSaves.run { await saveDraftNow() }
    }

    private func saveDraftNow() async -> Bool {
        guard hasMeaningfulDraft, !accountID.isEmpty else { return false }
        isSavingDraft = true
        defer { isSavingDraft = false }
        do {
            let key = attachmentsKey ?? (attachments.isEmpty ? nil : "draft-\(UUID().uuidString)")
            if let key {
                try await MailIntentAttachmentStore.shared.saveComposeAttachments(attachments, draftID: key)
                attachmentsKey = key
            }
            draftID = try await environment.store.saveDraft(
                id: draftID,
                accountID: accountID,
                threadID: sourceThreadID,
                messageID: sourceMessageID,
                to: to,
                cc: cc,
                bcc: bcc,
                subject: subject,
                body: bodyText,
                scheduledFor: sendsLater ? sendLaterDate : nil,
                attachments: fileAttachments
            )
            errorMessage = nil
            return true
        } catch {
            guard !error.isCancellation else { return false }
            errorMessage = error.localizedDescription
            return false
        }
    }

    private func draftWithAlbatross() async {
        isDraftingWithAlbatross = true
        defer { isDraftingWithAlbatross = false }
        do {
            bodyText = try await environment.store.draftCompose(
                accountID: accountID,
                threadID: sourceThreadID,
                to: to,
                subject: subject,
                currentBody: bodyText
            )
            previewsMarkdown = false
            focusedField = .body
        } catch {
            guard !error.isCancellation else { return }
            errorMessage = error.localizedDescription
        }
    }

    private func loadAttachments(key: String) async {
        do {
            attachments = try await MailIntentAttachmentStore.shared.loadComposeAttachments(draftID: key)
        } catch {
            guard !error.isCancellation else { return }
            errorMessage = "The draft opened, but its attachments could not be loaded."
        }
    }

    private func importFiles(_ result: Result<[URL], any Error>) {
        do {
            for url in try result.get() {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                let values = try url.resourceValues(forKeys: [.contentTypeKey])
                let data = try Data(contentsOf: url)
                attachments.append(
                    ComposeAttachment(
                        filename: url.lastPathComponent,
                        contentType: values.contentType?.preferredMIMEType ?? "application/octet-stream",
                        data: data
                    )
                )
            }
            let total = attachments.reduce(0) { $0 + $1.data.count }
            if total > 25 * 1_024 * 1_024 {
                attachments.removeAll()
                errorMessage = "Attachments must total 25 MB or less."
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
