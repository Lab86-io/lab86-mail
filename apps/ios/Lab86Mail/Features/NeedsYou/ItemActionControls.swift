import SwiftUI

// The control for one Needs you item: the best action as a button, and the
// rest behind "More actions". The list, the detail, and the context menu
// use one runner, so each action does the same thing from each place.

/// Runs an action. It holds the two questions that an action can ask first:
/// the exact answer to an invitation, and the instruction for Albatross.
@MainActor @Observable
final class ItemActionRunner {
    struct PendingAnswer: Identifiable {
        let action: ItemAction
        let item: ObligationView
        var id: String { "\(item.id):\(action.id)" }
    }

    var answer: PendingAnswer?
    var asking: ObligationView?
    private(set) var copiedID: String?

    /// True when the item left the list. `openReply` shows the reply: the
    /// user reads each word there before it goes out.
    @discardableResult
    func run(
        _ action: ItemAction,
        on item: ObligationView,
        environment: AppEnvironment,
        openURL: OpenURLAction,
        openReply: () -> Void
    ) async -> Bool {
        let store = environment.needsYou
        let transport = environment.backend
        switch action.kind {
        case .done:
            return await store.act(.done, on: item.id, seen: [item], transport: transport)
        case .notMine:
            return await store.act(.notMine, on: item.id, seen: [item], transport: transport)
        case .remind:
            guard let until = action.until else { return false }
            return await store.act(.later(until: until), on: item.id, seen: [item], transport: transport)
        case .accept, .maybe, .decline:
            answer = PendingAnswer(action: action, item: item)
        case .copyCode:
            guard let code = item.code else { return false }
            PlatformPasteboard.copy(code.value)
            PlatformAccessibility.announce("Copied")
            copiedID = item.id
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                if self?.copiedID == item.id { self?.copiedID = nil }
            }
        case .reply, .openDraft:
            openReply()
        case .followUp, .openMail:
            openMail(item, environment: environment)
        case .pay, .sign, .openSource:
            if let url = await store.link(of: item, transport: transport) {
                openURL(url)
            } else {
                openMail(item, environment: environment)
            }
        case .openWork:
            guard let workID = item.workID else { return false }
            environment.navigation.openWork(id: workID, title: item.workTitle)
        case .prepare, .checkImpact:
            await start(item, instruction: ItemActions.instruction(for: item), environment: environment)
        case .ask:
            asking = item
        }
        return false
    }

    /// The user saw the exact answer and its event, and pressed it.
    func send(_ pending: PendingAnswer, environment: AppEnvironment) async -> Bool {
        guard let response = pending.action.rsvp else { return false }
        return await environment.needsYou.act(
            .rsvp(response, version: pending.item.updatedAt),
            on: pending.item.id,
            transport: environment.backend
        )
    }

    /// Starts background work and opens it. The work has its own approvals.
    @discardableResult
    func start(_ item: ObligationView, instruction: String, environment: AppEnvironment) async -> Bool {
        guard let result = await environment.needsYou.startAlbatross(
            id: item.id,
            transport: environment.backend,
            homeVersion: item.updatedAt,
            instruction: instruction
        ) else { return false }
        environment.navigation.openWork(id: result.workID, title: item.workTitle)
        return true
    }

    private func openMail(_ item: ObligationView, environment: AppEnvironment) {
        guard let accountID = item.accountID, let threadID = item.threadID else { return }
        environment.navigation.openThread(accountID: accountID, threadID: threadID)
    }
}

/// The choices of a menu: the next actions, then Albatross, then "Not mine".
struct ItemActionMenuItems: View {
    let actions: [ItemAction]
    let onRun: (ItemAction) -> Void

    var body: some View {
        Section {
            ForEach(actions.filter { $0.kind != .ask && $0.kind != .notMine }) { button($0) }
        }
        Section {
            ForEach(actions.filter { $0.kind == .ask }) { button($0) }
        }
        Section {
            ForEach(actions.filter { $0.kind == .notMine }) { button($0) }
        }
    }

    private func button(_ action: ItemAction) -> some View {
        Button(action.label) { onRun(action) }
    }
}

/// The best action and "More actions" under the words of a row.
struct ItemActionStrip: View {
    @Environment(AppEnvironment.self) private var environment
    let title: String
    let actions: [ItemAction]
    var copied = false
    let onRun: (ItemAction) -> Void

    var body: some View {
        if let best = actions.first {
            HStack(spacing: 4) {
                Button(copied ? "Copied" : best.label) { onRun(best) }
                    .buttonStyle(.bordered)
                    .font(.subheadline.weight(.semibold))
                    .tint(environment.theme.accentColor)
                    .accessibilityLabel("\(copied ? "Copied" : best.label): \(title)")
                if actions.count > 1 {
                    Menu {
                        ItemActionMenuItems(actions: Array(actions.dropFirst()), onRun: onRun)
                    } label: {
                        Image(systemName: "ellipsis")
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .accessibilityLabel("More actions for \(title)")
                }
            }
            .frame(minHeight: 44)
        }
    }
}

/// "Ask Albatross to handle it": the item, one proposed instruction that the
/// user can change, and the promise.
struct AskAlbatrossSheet: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let item: ObligationView
    let onStart: (String) async -> Bool

    @State private var instruction = ""
    @State private var starting = false

    private var words: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title)
                            .font(environment.theme.displayType.displayFont(size: 17, weight: .regular))
                            .fixedSize(horizontal: false, vertical: true)
                        Text(item.asker)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                Section {
                    TextField("Instruction", text: $instruction, prompt: Text("Say what you want done."), axis: .vertical)
                        .lineLimit(3...8)
                        .labelsHidden()
                        .onChange(of: instruction) { _, value in
                            if value.count > ItemActions.instructionLimit {
                                instruction = String(value.prefix(ItemActions.instructionLimit))
                            }
                        }
                } header: {
                    Text("What Albatross will do")
                } footer: {
                    Text(ItemActions.promise)
                }
                if let error = environment.needsYou.actionError {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Ask Albatross")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Start work") {
                        Task {
                            starting = true
                            if await onStart(words) { dismiss() }
                            starting = false
                        }
                    }
                    .disabled(words.isEmpty || starting)
                }
            }
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #else
        .frame(minWidth: 420, minHeight: 320)
        #endif
        .onAppear {
            if instruction.isEmpty { instruction = ItemActions.instruction(for: item) }
        }
    }
}

extension View {
    /// The two questions of the runner. `onLeft` runs when the item left the list.
    func itemActionQuestions(_ runner: ItemActionRunner, timezone: String?, onLeft: @escaping () -> Void = {}) -> some View {
        modifier(ItemActionQuestions(runner: runner, timezone: timezone, onLeft: onLeft))
    }
}

private struct ItemActionQuestions: ViewModifier {
    @Environment(AppEnvironment.self) private var environment
    @Bindable var runner: ItemActionRunner
    let timezone: String?
    let onLeft: () -> Void

    func body(content: Content) -> some View {
        content
            .confirmationDialog(
                runner.answer?.item.title ?? "",
                isPresented: Binding(
                    get: { runner.answer != nil },
                    set: { if !$0 { runner.answer = nil } }
                ),
                titleVisibility: .visible,
                presenting: runner.answer
            ) { pending in
                Button(pending.action.label) {
                    Task { if await runner.send(pending, environment: environment) { onLeft() } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { pending in
                Text(ItemActions.answerNote(for: pending.item, timezone: timezone))
            }
            .sheet(item: $runner.asking) { item in
                AskAlbatrossSheet(item: item) { instruction in
                    await runner.start(item, instruction: instruction, environment: environment)
                }
            }
    }
}
