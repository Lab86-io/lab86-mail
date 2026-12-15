import SwiftUI

// Home keeps the actions waiting for the user in the list and ongoing
// runs under a disclosure. Both use the current handoff on the latest edition.

/// The transport behind the list, so the store runs against a scripted
/// server in tests. `BackendClient` is the production conformer.
protocol StepHandoffTransport: Sendable {
    func listHandoffs() async throws -> [StepHandoffItem]
}

extension BackendClient: StepHandoffTransport {
    func listHandoffs() async throws -> [StepHandoffItem] {
        let json = try await get(path: StepHandoffItem.path)
        return StepHandoffItem.list(from: json)
    }
}

/// Read-through state for the list. Never cached to disk: a handoff is a
/// live server row that any client can dismiss or resume.
@MainActor
@Observable
final class ReadyForYouStore {
    private(set) var items: [StepHandoffItem] = []
    private(set) var error: String?
    private(set) var loaded = false
    private var revision = 0

    static let pollInterval: Duration = .seconds(20)

    var isVisible: Bool { !items.isEmpty }

    func clear() {
        revision += 1
        items = []
        error = nil
        loaded = false
    }

    func load(_ transport: any StepHandoffTransport) async {
        revision += 1
        let requestRevision = revision
        do {
            let rows = try await transport.listHandoffs()
            guard revision == requestRevision, !Task.isCancelled else { return }
            items = rows
            error = nil
            loaded = true
        } catch {
            guard revision == requestRevision, !Task.isCancelled else { return }
            loaded = true
            self.error = error.localizedDescription
        }
    }

    /// Take a row out at once (after "Dismiss" elsewhere, or when its Work
    /// opens). The next load puts it back if the server still has it.
    func remove(id: String) {
        items.removeAll { $0.id == id }
    }
}

/// The Brief and Home share the same native routing and dismiss controls.
struct HandoffActionRow: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.openURL) private var openURL
    let item: StepHandoffItem
    let store: ReadyForYouStore
    @Binding var busyID: String?

    var body: some View {
        #if os(macOS)
        MacReadyForYouRow(
            item: item,
            busy: busyID == item.id,
            onOpen: { openWork(item) },
            onAct: { Task { await act(item) } },
            onDismiss: { Task { await dismiss(item) } }
        )
        #else
        row(item)
        #endif
    }

    private func row(_ item: StepHandoffItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                openWork(item)
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.workTitle)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    if item.run.state.isOpen {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            ProgressView().controlSize(.mini)
                            Text(StepRunCopy.readyRowTitle(item.run))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Text(StepRunCopy.readyRowLine(item.run))
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    // The package of a goal run (docs/albatross-goal-runs.md, G3).
                    if let package = StepRunCopy.readyRowPackageLine(item.run) {
                        Text(package)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if item.run.isHandoff, let next = item.run.next {
                Button(busyID == item.id ? "Opening…" : next.label) {
                    Task { await act(item) }
                }
                .buttonStyle(.borderedProminent)
                .frame(minHeight: 44)
                .controlSize(.small)
                .disabled(busyID != nil)
            }
        }
        .padding(.vertical, 12)
        .accessibilityElement(children: .contain)
    }

    private func openWork(_ item: StepHandoffItem, intent: WorkRoute.Intent? = nil) {
        environment.navigation.openWork(id: item.workID, title: item.workTitle, intent: intent)
    }

    /// The primary button does what it does in the thread. A page handoff
    /// opens the thread with its page; a question opens the thread, where
    /// the form waits.
    private func act(_ item: StepHandoffItem) async {
        busyID = item.id
        defer { busyID = nil }
        let behaviour = StepRunNextBehaviour.from(item.run.next)
        let opened = await StepRunActions.open(behaviour, environment: environment, openURL: openURL)
        if !opened { openWork(item, intent: behaviour == .openBrowser ? .openPage : nil) }
    }

    /// "Dismiss" closes the handoff on the server; the row leaves at once.
    private func dismiss(_ item: StepHandoffItem) async {
        busyID = item.id
        defer { busyID = nil }
        if await environment.store.dismissStepRun(item.workID, run: item.run) {
            store.remove(id: item.id)
        }
    }
}
