import Combine
import ConvexMobile
import SwiftUI

/// A watch belongs to the latest sent message. A retry can return a different
/// requirement, so always show what the server actually saved.
struct ReplyWatchSheet: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let target: ReplyWatchTarget
    var onSaved: (ReplyWatchReceipt) -> Void = { _ in }
    @State private var requirement = ""
    @State private var saving = false
    @State private var saved: ReplyWatchReceipt?
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label(target.subject.nilIfBlank ?? "No subject", systemImage: "envelope")
                        .font(.headline).lineLimit(3)
                    if environment.store.accounts.count > 1,
                       let account = environment.store.accounts.first(where: { $0.id == target.route.accountID }) {
                        Text(account.email).foregroundStyle(.secondary).font(.subheadline)
                    }
                }
                if let saved {
                    Section {
                        Label(saved.created ? "Watching for a reply" : "Already watching", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(environment.theme.accentColor)
                        Text(saved.requirement)
                        if saved.outsideArea {
                            Text("This follow-up belongs outside this Area.").foregroundStyle(.secondary)
                        }
                    } footer: {
                        Text("Find this conversation in Mail under Follow-ups.")
                    }
                } else {
                    Section {
                        TextField("Any substantive reply", text: $requirement, axis: .vertical)
                            .lineLimit(2...6)
                            .accessibilityLabel("What should the reply confirm?")
                            .disabled(saving)
                        if ReplyWatchTarget.requirement(requirement) == nil {
                            Text("Use up to 600 characters.").foregroundStyle(.red)
                        }
                    } header: {
                        Text("What should the reply confirm?")
                    } footer: {
                        Text("For example, “They confirm the delivery date.” Leave blank to watch for any substantive reply to your latest sent message.")
                    }
                    if let failure { Text(failure).foregroundStyle(.red) }
                    Label("Albatross keeps checking when the app is closed. Alerts use your notification settings. No email is sent.", systemImage: "bell")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .background(environment.theme.elevatedColor)
            .navigationTitle("Follow-up")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if saved == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }.disabled(saving)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(saving ? "Saving…" : "Watch") { Task { await save() } }
                            .disabled(saving || ReplyWatchTarget.requirement(requirement) == nil)
                    }
                } else {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
            }
        }
        .interactiveDismissDisabled(saving)
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 420)
        #else
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    private func save() async {
        guard !saving, saved == nil else { return }
        saving = true
        failure = nil
        defer { saving = false }
        do {
            let receipt = try await environment.store.watchReply(target, requirement: requirement)
            saved = receipt
            onSaved(receipt)
        } catch {
            if !error.isCancellation { failure = error.localizedDescription }
        }
    }
}

@MainActor @Observable
final class MailFollowUpsModel {
    private(set) var result: MailFollowUps?
    private(set) var failure: String?
    private(set) var stoppingID: String?
    private var generation = 0

    // Subscribe only while the sheet is visible and active. The tool read
    // remains available for pull-to-refresh and clients without a live session.
    func follow(_ environment: AppEnvironment) async {
        guard let owner = environment.sessionStore.ownerID, !Task.isCancelled else { return }
        await refresh(environment.store)
        guard let convex = environment.convex else { return }
        await followUpdates(
            store: environment.store,
            isCurrent: { owner == environment.sessionStore.ownerID },
            subscribe: {
                convex.subscribe(
                    to: "albatrossReplies:followUps", with: ["includeReplies": true], yielding: JSONValue.self
                ).values
            }
        )
    }

    func followUpdates<Updates: AsyncSequence>(
        store: ProductStore,
        isCurrent: () -> Bool,
        subscribe: () -> Updates,
        sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async where Updates.Element == JSONValue {
        var delay = 1
        while !Task.isCancelled && isCurrent() {
            do {
                for try await value in subscribe() {
                    guard !Task.isCancelled, isCurrent() else { return }
                    try receive(value)
                    delay = 1
                }
            } catch {
                // A dropped stream may throw or simply finish. Recover both ways
                // while the sheet is still active for this account.
            }
            guard !Task.isCancelled, isCurrent() else { return }
            await refresh(store)
            guard !Task.isCancelled, isCurrent() else { return }
            do {
                try await sleep(.seconds(delay))
            } catch {
                return
            }
            delay = min(30, delay * 2)
        }
    }

    func receive(_ value: JSONValue) throws {
        let snapshot = try MailFollowUps(value)
        generation += 1
        result = snapshot
        failure = nil
    }

    func refresh(_ store: ProductStore) async {
        guard stoppingID == nil else { return }
        generation += 1
        let request = generation
        do {
            let snapshot = try await store.mailFollowUps(includeReplies: true)
            guard generation == request, !Task.isCancelled else { return }
            result = snapshot
            failure = nil
        } catch {
            guard generation == request, !error.isCancellation else { return }
            failure = "Couldn’t refresh follow-ups."
        }
    }

    func stop(_ item: MailFollowUps.Item, store: ProductStore) async {
        guard stoppingID == nil else { return }
        generation += 1
        stoppingID = item.id
        defer { stoppingID = nil }
        do {
            try await store.stopMailFollowUp(workID: item.id)
            result?.items.removeAll { $0.id == item.id }
            failure = nil
        } catch {
            if !error.isCancellation { failure = "Couldn’t stop this follow-up. Refresh and try again." }
        }
    }
}

struct MailFollowUpsView: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = MailFollowUpsModel()
    @State private var toStop: MailFollowUps.Item?
    @State private var showingReplies = false
    let openThread: (ThreadRoute) -> Void

    var body: some View {
        NavigationStack {
            List {
                if let failure = model.failure {
                    Section {
                        Label(failure, systemImage: "wifi.exclamationmark")
                        Button("Try again") { Task { await model.refresh(environment.store) } }
                    }
                }
                if let result = model.result {
                    if result.paused {
                        Label("Checks are paused in Standing orders.", systemImage: "pause.circle")
                            .foregroundStyle(.secondary)
                    }
                    let hasBoth = !result.replies.isEmpty && !result.items.isEmpty
                    if hasBoth {
                        Picker("Follow-up status", selection: $showingReplies) {
                            Text("Waiting (\(result.items.count))").tag(false)
                            Text("Replies (\(result.replies.count))").tag(true)
                        }
                        .pickerStyle(.segmented)
                        .listRowSeparator(.hidden)
                    }
                    if !result.replies.isEmpty && (showingReplies || !hasBoth) {
                        Section("Replies received") {
                            ForEach(result.replies) { reply in
                                conversation(title: reply.sender, date: reply.receivedAt,
                                             subject: reply.subject, detail: reply.reason, route: reply.route)
                            }
                        }
                    }
                    if !result.items.isEmpty && (!showingReplies || !hasBoth) {
                        Section("Waiting for replies") {
                            ForEach(result.items) { item in
                                HStack(spacing: 8) {
                                    conversation(title: item.subject,
                                                 date: item.startedAt, subject: nil, detail: item.requirement, route: item.route)
                                    Button {
                                        toStop = item
                                    } label: {
                                        if model.stoppingID == item.id { ProgressView() }
                                        else { Image(systemName: "bell.slash").frame(minWidth: 44, minHeight: 44) }
                                    }
                                    .buttonStyle(.borderless)
                                    .accessibilityLabel("Stop watching \(item.title)")
                                    .disabled(model.stoppingID != nil)
                                }
                            }
                        }
                    }
                    if result.items.isEmpty && result.replies.isEmpty {
                        ContentUnavailableView("No follow-ups", systemImage: "bell",
                            description: Text("Open a conversation you’ve sent mail in and tap the bell to watch for a reply."))
                            .listRowSeparator(.hidden)
                    }
                } else if model.failure == nil {
                    ProgressView("Loading follow-ups…")
                        .frame(maxWidth: .infinity).listRowSeparator(.hidden)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(environment.theme.elevatedColor)
            .navigationTitle("Follow-ups")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task(id: scenePhase) {
                if scenePhase == .active { await model.follow(environment) }
            }
            .refreshable { await model.refresh(environment.store) }
            .onChange(of: environment.store.followUpRevision) {
                if scenePhase == .active { Task { await model.refresh(environment.store) } }
            }
            .alert("Stop watching for a reply?", isPresented: Binding(
                get: { toStop != nil }, set: { if !$0 { toStop = nil } }
            ), presenting: toStop) { item in
                Button("Stop watching", role: .destructive) {
                    Task { await model.stop(item, store: environment.store) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { item in
                Text("\(item.title)\nThe email stays in your mailbox.")
            }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 460)
        #endif
    }

    private func conversation(title: String, date: Date?, subject: String?, detail: String, route: ThreadRoute) -> some View {
        Button {
            openThread(route)
            dismiss()
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(title).font(.headline).fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 6)
                        if let date { Text(date, style: .relative).font(.caption).foregroundStyle(.secondary) }
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title).font(.headline).lineLimit(3)
                        if let date { Text(date, style: .relative).font(.caption).foregroundStyle(.secondary) }
                    }
                }
                if let subject { Text(subject).font(.subheadline.weight(.medium)).lineLimit(2) }
                Text(detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
                if environment.store.accounts.count > 1,
                   let account = environment.store.accounts.first(where: { $0.id == route.accountID }) {
                    Text(account.email).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the email conversation")
    }
}
