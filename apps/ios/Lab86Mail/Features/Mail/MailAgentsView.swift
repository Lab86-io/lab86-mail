import Combine
import ConvexMobile
import SwiftUI

struct MailAgentDesk: Decodable {
    struct Mailbox: Decodable { let accountId, email: String }
    struct Agent: Decodable, Identifiable {
        let _id, name, accountId, action, status, instruction, sender, subject: String
        let fields: [String]
        var id: String { _id }
        var actionLabel: String {
            switch action {
            case "reply": "Prepare a reply"
            case "task": "Propose a task"
            case "research": "Propose research"
            default: "Track only"
            }
        }
    }

    struct Item: Decodable, Identifiable {
        let _id, accountId, agentId, threadId, messageId, sender, subject, status: String
        let updatedAt, receivedAt: Double
        let excerpt, summary, text, receipt, workId: String?
        struct Fact: Decodable { let kind, quote: String }
        struct Previous: Decodable { let messageId: String; let values: [String] }
        let facts: [Fact]?
        let previous: Previous?
        let values: [String]?
        var id: String { _id }
        var needsReview: Bool { ["ready", "failed", "uncertain"].contains(status) }
        var lane: String {
            if needsReview { return "Needs review" }
            return ["queued", "reading", "executing", "tracked"].contains(status) ? "In progress" : "History"
        }
        var label: String {
            switch status {
            case "ready": "Needs review"
            case "tracked": "Tracking"
            case "executing": "In progress"
            case "failed": "Needs retry"
            case "uncertain": "Check result"
            case "outdated": "Mail changed"
            case "skipped": "No match"
            case "done": receipt ?? "Completed"
            default: status.capitalized
            }
        }

        func field(at index: Int) -> (current: String, previous: String?)? {
            let current = values.flatMap { $0.indices.contains(index) ? $0[index] : nil }
            let prior = previous?.values
            let old = prior.flatMap { $0.indices.contains(index) ? $0[index] : nil }
            guard current != nil || old != nil else { return nil }
            let changed = prior != nil && (current ?? "") != (old ?? "")
            return (current?.nilIfBlank ?? "—", changed ? (old?.nilIfBlank ?? "—") : nil)
        }

        var reference: JSONValue {
            .object(["itemId": .string(id), "version": .number(updatedAt)])
        }

        func command(_ op: String, text: String? = nil) -> JSONValue {
            if op == "delegate" {
                return .object(["op": .string(op), "decision": reference, "text": .string(text ?? "")])
            }
            var body: [String: JSONValue] = ["op": .string(op), "itemId": .string(id), "version": .number(updatedAt)]
            if op == "approve", let text { body["text"] = .string(text) }
            return .object(body)
        }
    }
    struct Assignment: Decodable, Identifiable {
        let workId, title, status: String
        let summary: String?
        var id: String { workId }
    }

    struct Monitor: Decodable, Identifiable {
        let workId, title: String
        let remaining: Int
        let until: Double
        var id: String { workId }
    }
    let monitors: [Monitor]?
    let recentWork: [Assignment]?
    let accounts: [Mailbox]
    let agents: [Agent]
    let items: [Item]
    let paused, more: Bool

    static func decode(_ value: JSONValue) throws -> Self {
        try JSONDecoder().decode(Self.self, from: JSONEncoder().encode(value))
    }

    func rows(agentID: String, search: String, review: Bool) -> [Item] {
        items.filter { item in
            guard (agentID.isEmpty || item.agentId == agentID), !review || item.needsReview else { return false }
            var fields = [item.subject, item.sender, item.summary ?? ""] + (item.values ?? [])
            fields.append(contentsOf: (item.facts ?? []).map(\.quote))
            return search.isEmpty || fields.contains { $0.localizedCaseInsensitiveContains(search) }
        }
    }
}

@MainActor @Observable
final class MailAgentModel {
    private(set) var desk: MailAgentDesk?
    private(set) var ownerID: String?

    func desk(for owner: String?) -> MailAgentDesk? {
        guard let owner, owner == ownerID else { return nil }
        return desk
    }

    // A nil owner during session restoration is provisional. A confirmed
    // sign-out also clears the previous launch's widget and Live Activities.
    func sessionChanged(_ state: SessionStore.State, clearWidget: @MainActor () -> Void) {
        switch state {
        case .loading, .activating, .validating:
            return
        case .signedOut, .failed:
            reset()
            clearWidget()
        case .ready(let owner):
            if let ownerID, ownerID != owner { clearWidget() }
            activate(owner: owner)
        }
    }

    func activate(owner: String?) {
        guard owner != ownerID else { return }
        reset()
        ownerID = owner
    }

    func receive(_ value: JSONValue, owner: String) throws {
        guard owner == ownerID else { return }
        let updated = try MailAgentDesk.decode(value)
        loadedAgentID = agentID
        failure = nil
        desk = updated
    }

    var failure: String?
    var receipt: String?
    var busy = false
    private(set) var startedWorkID: String?
    private(set) var actionError: String?
    private var generation = 0
    private let path = "/api/mail-agents"
    private let attentionOnly: Bool
    init(attentionOnly: Bool = false) { self.attentionOnly = attentionOnly }

    func reset() {
        generation += 1
        desk = nil
        ownerID = nil
        failure = nil
        receipt = nil
        startedWorkID = nil
        actionError = nil
    }
    private var loadedAgentID = ""
    var agentID = "" {
        didSet {
            guard agentID != oldValue else { return }
            generation += 1
            actionError = nil
            failure = nil
            receipt = nil
        }
    }
    var showingSelection: Bool { loadedAgentID == agentID }
    var refreshPath: String {
        if attentionOnly { return path + "?attention=1" }
        guard !agentID.isEmpty else { return path }
        var url = URLComponents()
        url.path = path
        url.queryItems = [URLQueryItem(name: "agentId", value: agentID)]
        return url.string ?? path
    }

    func refresh(_ environment: AppEnvironment) async {
        guard !Task.isCancelled, let owner = environment.sessionStore.ownerID else { return }
        activate(owner: owner)
        generation += 1
        let version = generation
        do {
            let value = try await environment.backend.get(path: refreshPath)
            guard !Task.isCancelled, environment.sessionStore.ownerID == owner, generation == version else { return }
            try receive(value, owner: owner)
            #if os(iOS)
            if attentionOnly, let desk { await WorkWidgetBridge.update(desk) }
            #endif
        } catch {
            if generation == version, environment.sessionStore.ownerID == owner, !Task.isCancelled {
                failure = "Couldn’t refresh agents. Pull to retry."
            }
        }
    }

    func follow(_ environment: AppEnvironment) async {
        let agentID = self.agentID
        guard !Task.isCancelled, let owner = environment.sessionStore.ownerID else { return }
        activate(owner: owner)
        var delay = 2
        while !Task.isCancelled && environment.sessionStore.ownerID == owner && self.agentID == agentID {
            if (agentID.isEmpty && !attentionOnly) || environment.convex == nil { await refresh(environment) }
            if let convex = environment.convex {
                do {
                    let stream = convex.subscribe(to: attentionOnly ? "mailAgents:attention" : "mailAgents:desk", with: agentID.isEmpty ? [:] : ["agentId": agentID], yielding: JSONValue.self)
                    for try await value in stream.values {
                        guard !Task.isCancelled, environment.sessionStore.ownerID == owner, self.agentID == agentID else { return }
                        generation += 1
                        try receive(value, owner: owner)
                        delay = 2
                        #if os(iOS)
                        if attentionOnly, let desk { await WorkWidgetBridge.update(desk) }
                        #endif
                    }
                } catch {
                    guard !Task.isCancelled, environment.sessionStore.ownerID == owner, self.agentID == agentID else { return }
                    await refresh(environment)
                }
            } else { delay = 30 }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 30)
        }
    }

    func submit(_ body: JSONValue, environment: AppEnvironment) async -> Bool {
        guard let owner = environment.sessionStore.ownerID, !busy else { return false }
        activate(owner: owner)
        busy = true
        actionError = nil
        startedWorkID = nil
        defer { busy = false }
        receipt = nil
        do {
            let value = try await environment.backend.post(path: path, body: body)
            guard owner == environment.sessionStore.ownerID else { return false }
            if body.objectValue?["op"]?.stringValue == "remove",
               body.objectValue?["agentId"]?.stringValue == agentID {
                agentID = ""
            }
            if let id = value["workId"]?.stringValue?.nilIfBlank {
                startedWorkID = id
                return true
            }
            receipt = value.objectValue?["receipt"]?.stringValue
            if let queued = value.objectValue?["queued"]?.doubleValue {
                receipt = "\(Int(queued)) new matches queued from the last 20 messages."
            }
            await refresh(environment)
            return true
        } catch {
            guard owner == environment.sessionStore.ownerID else { return false }
            actionError = error.localizedDescription
            return false
        }
    }
}

// A count-only subscription keeps mail text out of the navigation chrome.
struct MailAgentBadge: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.scenePhase) private var phase
    @State private var count = 0

    var body: some View {
        Text(count > 0 ? (count >= 100 ? "99+ to review" : "\(count) to review") : "")
            .font(.caption)
            .foregroundStyle(.secondary)
            .monospacedDigit()
            .lineLimit(1)
            .task(id: phase) {
                guard phase == .active, let convex = environment.convex,
                      let owner = environment.sessionStore.ownerID else { return }
                while !Task.isCancelled, owner == environment.sessionStore.ownerID {
                    do {
                        let stream = convex.subscribe(to: "mailAgents:count", with: [:], yielding: JSONValue.self)
                        for try await value in stream.values {
                            guard !Task.isCancelled, owner == environment.sessionStore.ownerID else { return }
                            count = Int(value.doubleValue ?? 0)
                        }
                    } catch { count = 0 }
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                }
            }
    }
}

struct MailAgentsView: View {
    @State private var activityFailure: String?
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.scenePhase) private var phase
    @State private var model = MailAgentModel()
    @State private var selected: MailAgentDesk.Item?
    @State private var creating = false
    @State private var removing = false
    @State private var mode = "Review"
    @State private var search = ""

    var body: some View {
        List {
            AgentRequestField(model: model)
            #if os(iOS)
            if let desk = model.desk(for: environment.sessionStore.ownerID), model.agentID.isEmpty, desk.pulse.isWorking {
                Button("Follow on Lock Screen", systemImage: "waveform.path") {
                    do { try WorkWidgetBridge.start(desk.pulse) }
                    catch { activityFailure = "Live Activities are unavailable. Check your device settings." }
                }
                if let activityFailure { Text(activityFailure).font(.footnote) }
            }
            #endif
            if let chat = environment.assistantChat, chat.hasStarted {
                Button {
                    Task { await environment.revealAssistantChat(sessionID: chat.sessionID) }
                } label: {
                    Label("Resume chat", systemImage: "bubble.left.and.bubble.right")
                }
            }
            if let error = model.actionError { Text(error).foregroundStyle(.red) }
            if let failure = model.failure {
                Label(failure, systemImage: "exclamationmark.circle")
                Button("Try again") { Task { await model.refresh(environment) } }
            }
            if let receipt = model.receipt { Text(receipt).foregroundStyle(.secondary) }
            if let desk = model.desk(for: environment.sessionStore.ownerID) {
                let recent = (desk.recentWork ?? []).filter { work in
                    !(desk.monitors ?? []).contains { $0.id == work.id }
                }
                if model.agentID.isEmpty, !recent.isEmpty {
                    Section("Recent work") {
                        ForEach(recent) { work in
                            Button {
                                environment.navigation.openWork(id: work.id, title: work.title)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(work.status).font(.caption).foregroundStyle(.tint)
                                        Text(work.title).font(.headline).lineLimit(2)
                                        if let summary = work.summary {
                                            Text(summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                                }.contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }
                if let watches = desk.monitors, !watches.isEmpty {
                    Section("Watching for changes") {
                        ForEach(watches) { watch in
                            VStack(alignment: .leading, spacing: 6) {
                                if let latest = desk.recentWork?.first(where: { $0.id == watch.id }) {
                                    Text(latest.status).font(.caption).foregroundStyle(.tint)
                                }
                                Button(watch.title) { environment.navigation.openWork(id: watch.id, title: watch.title) }
                                Text("\(watch.remaining) left until \(Date(timeIntervalSince1970: watch.until / 1000), style: .date)")
                                    .foregroundStyle(.secondary).font(.caption)
                                Button("Stop watching") {
                                    Task { _ = await model.submit(.object(["op": .string("stopMonitoring"), "workId": .string(watch.id)]), environment: environment) }
                                }.disabled(model.busy)
                            }.buttonStyle(.borderless)
                        }
                    }
                }
                if desk.paused { Text("Background checks are paused in Standing orders.") }
                if desk.agents.isEmpty && recent.isEmpty && (desk.monitors ?? []).isEmpty {
                    ContentUnavailableView {
                        Label("What should I watch?", systemImage: PrimaryTab.agents.symbol)
                    } description: {
                        Text("Set up a recurring check for new mail. Review replies, tasks or research before it starts.")
                    } actions: {
                        Button("New agent") { creating = true }
                    }
                } else if !desk.agents.isEmpty {
                    workspace(desk)
                }
            } else if model.failure == nil {
                ProgressView("Loading agents…")
            }
        }
        .navigationTitle("Agents")
        .searchable(text: $search, prompt: "Find in tracker")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New agent", systemImage: "plus") { creating = true }
                    .disabled(model.desk(for: environment.sessionStore.ownerID) == nil)
            }
        }
        .task(id: "\(phase)-\(environment.sessionStore.ownerID ?? "")-\(model.agentID)") {
            if phase == .active { await model.follow(environment) }
        }
        .refreshable { await model.refresh(environment) }
        .sheet(isPresented: $creating) {
            AgentSetup(model: model)
        }
        .sheet(item: $selected) { item in
            AgentReview(model: model, item: item)
        }
    }

    @ViewBuilder private func workspace(_ desk: MailAgentDesk) -> some View {
        Picker("Agent", selection: $model.agentID) {
            Text("All agents").tag("")
            ForEach(desk.agents) { agent in
                Text(agent.name + (agent.status == "active" ? "" : " · \(agent.status.capitalized)")).tag(agent.id)
            }
        }
        .pickerStyle(.menu)
        if let agent = desk.agents.first(where: { $0.id == model.agentID }) {
            Section(agent.actionLabel) {
                Text(agent.instruction)
                Text([desk.accounts.first(where: { $0.accountId == agent.accountId })?.email ?? "Disconnected",
                      agent.sender, agent.subject.isEmpty ? "" : "Subject contains “\(agent.subject)”",
                      agent.fields.joined(separator: " · ")].filter { !$0.isEmpty }.joined(separator: "\n"))
                    .font(.subheadline).foregroundStyle(.secondary)
                if agent.status == "active" {
                    Button("Check last 20") { control("scan", agent) }.disabled(desk.paused)
                    Button("Pause") { control("pause", agent) }
                } else {
                    Text("Matching mail goes to the model provider. You approve each reply, task or investigation.").font(.footnote)
                    Button(agent.status == "paused" ? "Resume" : "Start agent") { control("activate", agent) }
                    Button("Remove agent", role: .destructive) { removing = true }
                        .confirmationDialog("Remove this agent and its history?", isPresented: $removing) {
                            Button("Remove", role: .destructive) { control("remove", agent) }
                        }
                }
            }.disabled(model.busy)
        }
        Picker("View", selection: $mode) {
            ForEach(["Review", "Table", "Board"], id: \.self) { Text($0) }
        }.pickerStyle(.segmented)
        let rows = desk.rows(agentID: model.agentID, search: search, review: mode == "Review")
        if !model.showingSelection {
            if model.failure == nil { ProgressView("Loading decisions…") }
        } else if rows.isEmpty {
            Text(search.isEmpty ? (mode == "Review" ? "No decisions waiting" : "No tracker rows yet") : "No results")
                .foregroundStyle(.secondary)
        } else if mode == "Board" {
            ForEach(["Needs review", "In progress", "History"], id: \.self) { lane in
                Section(lane) { ForEach(rows.filter { $0.lane == lane }) { row($0, desk) } }
            }
        } else {
            ForEach(rows) { row($0, desk) }
        }
        if model.showingSelection && desk.more { Text("Showing up to 100 recent reviews and 100 other updates.").font(.footnote) }
    }

    private func control(_ op: String, _ agent: MailAgentDesk.Agent) {
        Task {
            _ = await model.submit(.object(["op": .string(op), "agentId": .string(agent.id)]), environment: environment)
        }
    }

    private func row(_ item: MailAgentDesk.Item, _ desk: MailAgentDesk) -> some View {
        let agent = desk.agents.first { $0.id == item.agentId }
        return Button { selected = item } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(agent?.name ?? "Agent").foregroundStyle(.secondary)
                    Spacer()
                    Text(item.label).foregroundStyle(.tint)
                }.font(.caption)
                Text(item.subject.nilIfBlank ?? "No subject").font(.headline)
                Text(item.summary ?? item.sender).font(.subheadline).lineLimit(3)
                if mode == "Table", let agent {
                    ForEach(Array(zip(agent.fields, item.values ?? [])), id: \.0) { name, value in
                        LabeledContent(name, value: value.nilIfBlank ?? "—").font(.subheadline)
                    }
                }
            }.padding(.vertical, 6).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

private struct AgentReview: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let model: MailAgentModel
    let item: MailAgentDesk.Item
    @State private var text: String
    @State private var isVisible = false

    init(model: MailAgentModel, item: MailAgentDesk.Item) {
        self.model = model
        self.item = item
        _text = State(initialValue: item.text ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error = model.actionError ?? model.failure { Text(error).foregroundStyle(.red) }
                if let desk = model.desk(for: environment.sessionStore.ownerID),
                   let current = desk.items.first(where: { $0.id == item.id }),
                   let agent = desk.agents.first(where: { $0.id == item.agentId }) {
                    Section(current.label) {
                        Text(item.subject.nilIfBlank ?? "No subject").font(.headline)
                        Text(item.sender).foregroundStyle(.secondary)
                        if let summary = item.summary { Text(summary) }
                        ForEach(Array(agent.fields.enumerated()), id: \.offset) { index, name in
                            if let field = item.field(at: index) {
                                LabeledContent(name) {
                                    VStack(alignment: .trailing) {
                                        if let previous = field.previous {
                                            Text(previous).strikethrough().foregroundStyle(.secondary)
                                        }
                                        Text(field.current)
                                    }
                                }
                            }
                        }
                        if let facts = item.facts, !facts.isEmpty {
                            ForEach(facts, id: \.quote) { fact in
                                VStack(alignment: .leading) {
                                    Text(fact.kind.capitalized).font(.caption).foregroundStyle(.secondary)
                                    Text("“\(fact.quote)”").textSelection(.enabled)
                                }
                            }
                        } else if let excerpt = item.excerpt {
                            Text(excerpt).foregroundStyle(.secondary).lineLimit(8)
                        }
                        NavigationLink("Open email") {
                            let route = ThreadRoute(accountID: item.accountId, threadID: item.threadId, messageID: item.messageId)
                            ThreadView(route: route, summary: environment.store.threads.first { route.matches($0) })
                        }
                    }
                    if current.updatedAt == item.updatedAt {
                        if ["ready", "tracked"].contains(current.status), agent.action != "research" {
                            AgentRequestField(model: model, item: current) { dismiss() }
                                .disabled(desk.paused || agent.status != "active")
                        }
                        actions(current, desk: desk, agent: agent)
                    } else {
                        Text("This decision changed. Reopen it to review the latest version.")
                    }
                } else { Text("This decision is no longer available.") }
            }
            .navigationTitle("Review")
            .onAppear { isVisible = true }
            .onDisappear { isVisible = false }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        isVisible = false
                        dismiss()
                    }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 470, minHeight: 540)
        #endif
    }

    @ViewBuilder private func actions(_ row: MailAgentDesk.Item, desk: MailAgentDesk, agent: MailAgentDesk.Agent) -> some View {
        let paused = desk.paused || agent.status != "active"
        let reply = agent.action == "reply"
        let research = agent.action == "research"
        Section {
            if let workID = row.workId {
                Button("Open investigation", systemImage: "arrow.up.right") {
                    dismiss()
                    environment.navigation.openWork(id: workID, title: row.text)
                }
            }
            if row.status == "ready" {
                let account = desk.accounts.first { $0.accountId == row.accountId }
                Text(research ? "What should I investigate?" : reply ? "Reply to \(row.sender)" : "New task on your default board")
                if reply { Text("From \(account?.email ?? "disconnected mailbox")").font(.caption) }
                if research {
                    Text("Reads this thread and connected sources in the background. Follow progress and ask questions in Work.").font(.footnote)
                }
                TextField(research ? "Investigation" : reply ? "Reply" : "Title", text: $text, axis: .vertical).lineLimit(2...12)
                if paused { Text("Resume checks to approve.").foregroundStyle(.secondary) }
                Button(research ? "Approve & investigate" : reply ? "Approve & send" : "Approve & create task") {
                    submit(research ? "delegate" : "approve")
                }
                    .disabled(paused || account == nil || text.nilIfBlank == nil || text.utf16.count > (research ? 2000 : reply ? 4000 : 240))
            } else if row.status == "failed" {
                Button("Retry analysis") { submit("retry") }.disabled(paused)
            } else if row.status == "uncertain" {
                Text("Check \(reply ? "Sent" : "your board") before acting again.")
                Button("I checked the result") { submit("close") }
            } else if let text = row.text, !text.isEmpty { Text(text) }
            if ["ready", "tracked", "failed"].contains(row.status) {
                Button("Dismiss") { submit("dismiss") }
            }
        }.disabled(model.busy)
    }

    private func submit(_ op: String) {
        Task {
            guard await model.submit(item.command(op, text: text), environment: environment),
                  isVisible else { return }
            dismiss()
            if let id = model.startedWorkID, op == "delegate" {
                environment.navigation.openWork(id: id, title: text)
            }
        }
    }
}

private struct AgentSetup: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dismiss) private var dismiss
    let model: MailAgentModel
    @State private var accountID = ""
    @State private var name = "Vendor quotes"
    @State private var sender = ""
    @State private var subject = "quote"
    @State private var instruction = "Compare new quotes. Identify the quoted price and lead time. Draft a reply asking about any missing terms."
    @State private var fields = "Vendor, Price, Lead time"
    @State private var action = "reply"

    var body: some View {
        NavigationStack {
            Form {
                if let failure = model.actionError ?? model.failure { Text(failure).foregroundStyle(.red) }
                if let accounts = model.desk(for: environment.sessionStore.ownerID)?.accounts, !accounts.isEmpty {
                    Section("Agent") {
                        Menu("Use a template") {
                            Button("Vendor quotes") {
                                name = "Vendor quotes"
                                subject = "quote"
                                instruction = "Compare new quotes. Identify the quoted price and lead time. Draft a reply asking about any missing terms."
                                fields = "Vendor, Price, Lead time"
                                action = "reply"
                            }
                            Button("Requests for review") {
                                name = "Requests for review"
                                subject = "review"
                                instruction = "Look for a request for me to review something. Propose a task with the deliverable and deadline."
                                fields = "Requested by, Deliverable, Deadline"
                                action = "task"
                            }
                            Button("Invoice tracker") {
                                name = "Invoice tracker"
                                subject = "invoice"
                                instruction = "Track incoming invoices. Extract the amount, currency and due date. Flag any missing details in the summary."
                                fields = "Vendor, Total, Due date"
                                action = "track"
                            }
                            Button("Meeting prep") {
                                name = "Meeting prep"
                                subject = "agenda"
                                instruction = "Identify the decision for this meeting. Propose checking my calendar, related mail and project files for commitments, conflicts and open questions."
                                fields = "Decision, When, Who"
                                action = "research"
                            }
                            Button("Promises and changes") {
                                name = "Promises and changes"
                                subject = ""
                                instruction = "Track explicit promises and deadlines from this sender. Quote the commitment and flag changes to earlier dates or terms. Leave unconfirmed details blank."
                                fields = "Owner, Commitment, Due date"
                                action = "track"
                            }
                            Button("Meeting follow-through") {
                                name = "Meeting follow-through"
                                subject = "recap"
                                instruction = "Identify decisions and named owners in the recap. Propose checking the meeting, previous promises and current tasks for changes, missing owners and unresolved next steps."
                                fields = "Decision, Owner, Deadline"
                                action = "research"
                            }
                            Button("Start from scratch") {
                                name = ""
                                subject = ""
                                instruction = ""
                                fields = ""
                                action = "track"
                            }
                        }
                        TextField("Agent name", text: $name)
                        Picker("Mailbox", selection: $accountID) {
                            ForEach(accounts, id: \.accountId) { Text($0.email).tag($0.accountId) }
                        }.onAppear { accountID = accounts.first?.accountId ?? "" }
                    }
                    Section {
                        TextField("Sender or domain", text: $sender)
                        TextField("Subject contains", text: $subject)
                    } footer: { Text("Set at least one filter. When both are set, both must match.") }
                    Section("Instructions") {
                        TextField("What should I watch?", text: $instruction, axis: .vertical)
                        TextField("Columns, separated by commas", text: $fields)
                        Picker("Action", selection: $action) {
                            Text("Prepare a reply").tag("reply")
                            Text("Propose a task").tag("task")
                            Text("Propose research").tag("research")
                            Text("Track only").tag("track")
                        }
                    }
                    Section {
                        Button("Start agent") { start() }
                            .disabled(model.busy || name.nilIfBlank == nil || instruction.nilIfBlank == nil || accountID.isEmpty ||
                                      (sender.nilIfBlank == nil && subject.nilIfBlank == nil) || columns.count > 4)
                    } footer: { Text("Choose up to four columns. Matching new messages go to the model provider. You approve each reply, task or investigation.") }
                } else { Text("Connect a mailbox in Settings to start an agent.") }
            }
            .navigationTitle("New agent")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 470, minHeight: 540)
        #endif
    }

    private var columns: [String] { fields.split(separator: ",").compactMap { String($0).nilIfBlank } }

    private func start() {
        let rule: JSONValue = .object([
            "name": .string(name), "sender": .string(sender), "subject": .string(subject),
            "accountId": .string(accountID), "instruction": .string(instruction), "action": .string(action),
            "fields": .array(columns.map(JSONValue.string))
        ])
        Task {
            if await model.submit(.object(["op": .string("create"), "rule": rule]), environment: environment) { dismiss() }
        }
    }
}

// Keep a stable key across retries, including a response lost after enqueue.
struct AgentWorkRequest {
    // Retries can arrive out of order after a lost response or a dismissed sheet.
    private var pending: [JSONValue: String] = [:]

    mutating func command(text: String, item: MailAgentDesk.Item?, selection: JSONValue? = nil) -> JSONValue {
        var body: [String: JSONValue] = ["op": .string("work"), "text": .string(text)]
        if let selection { body["selection"] = selection }
        if let item { body["decision"] = item.reference }
        let payload = JSONValue.object(body)
        let key = pending[payload] ?? UUID().uuidString
        pending[payload] = key
        body["requestId"] = .string(key)
        return .object(body)
    }

    mutating func acknowledge(_ command: JSONValue) {
        guard var body = command.objectValue, let id = body.removeValue(forKey: "requestId")?.stringValue,
              pending[.object(body)] == id else { return }
        pending.removeValue(forKey: .object(body))
    }
}

private struct AgentRequestField: View {
    @Environment(AppEnvironment.self) private var environment
    let model: MailAgentModel
    var item: MailAgentDesk.Item? = nil
    var onOpen: () -> Void = {}
    @State private var voice = ConversationVoice()
    @State private var draft = ""
    @State private var request = AgentWorkRequest()
    @State private var confirming = false
    @State private var isVisible = false
    @FocusState private var focused: Bool

    private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var chatBusy: Bool {
        guard let chat = environment.assistantChat else { return false }
        return chat.isStreaming || chat.isUploading || chat.isHolding
    }

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    TextField(item == nil ? "Ask Albatross anything…" : "Ask about this email…",
                              text: $draft, axis: .vertical)
                        .textFieldStyle(.plain)
                        .lineLimit(2...6)
                        .focused($focused)
                        .disabled(voice.input.isCapturing || model.busy)
                    DictationButton(voice: voice, draft: $draft) { focused = false }
                        .disabled(model.busy)
                }
                if let error = voice.input.errorMessage { Text(error).font(.footnote).foregroundStyle(.secondary) }
                if voice.input.isCapturing {
                    Text(voice.input.status)
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if text.utf16.count > 2000 {
                    Text("Use up to 2,000 characters for background work.").font(.footnote)
                }
                HStack {
                    Menu {
                        if item == nil {
                            Button("Prepare for tomorrow") {
                                draft = "Check tomorrow’s calendar, my mail and meeting notes. Prepare a briefing for each meeting with decisions I owe and links to the sources."
                            }
                            Button("Find loose ends") {
                                draft = "Which requests in this week’s mail are still waiting on me? Check my sent mail and rank them by urgency."
                            }
                            Button("Watch the inbox") {
                                draft = "Help me set up a recurring agent that checks vendor quotes and proposes research comparing prices and delivery dates."
                            }
                        } else {
                            Button("Compare past messages") {
                                draft = "What changed since the previous conversation with this sender? Cite the messages and recommend my next move."
                            }
                            Button("Check availability") {
                                draft = "Check the proposed dates against my calendar and suggest three times that work."
                            }
                        }
                    } label: { Label("Ideas", systemImage: "lightbulb").labelStyle(.iconOnly) }
                    .buttonStyle(.borderless)
                    .disabled(voice.input.isCapturing || model.busy)
                    Spacer()
                    if item == nil {
                        Button(text.isEmpty ? "Talk" : "Ask now") { ask() }
                            .buttonStyle(.bordered)
                            .disabled(model.busy || chatBusy || voice.input.isCapturing)
                    }
                    Button(item == nil ? "Work on it" : "Investigate") {
                        if item == nil { confirming = true } else { start() }
                    }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.busy || text.isEmpty || text.utf16.count > 2000 || voice.input.isCapturing)
                        .confirmationDialog("Start background work?", isPresented: $confirming, titleVisibility: .visible) {
                            Button("Start work") { start() }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text("Albatross can use connected tools and make private workspace changes. Invitations still need approval.")
                        }
                }
            }
            .padding(.vertical, 5)
        } footer: {
            if item != nil {
                Text("Checks this email and connected sources in Work. Your original decision stays open.")
            } else if chatBusy {
                Text("Your chat is busy. You can still start separate work.")
            } else {
                Text(text.isEmpty
                     ? "Talk hands-free or type a request. Background work continues after you close the app."
                     : "Ask now starts a chat. Work on it continues in the background.")
            }
        }
        .onAppear { isVisible = true }
        .onDisappear { isVisible = false; voice.reset() }
    }

    private func ask() {
        let question = text
        guard !chatBusy else { return }
        environment.startAssistantChat()
        if question.isEmpty {
            environment.assistantChat?.presentsVoice = true
        } else {
            environment.assistantChat?.send(question)
        }
        draft = ""
    }

    private func start() {
        let instruction = text
        let body = request.command(text: instruction, item: item)
        Task {
            guard await model.submit(body, environment: environment), let id = model.startedWorkID else { return }
            request.acknowledge(body)
            guard isVisible else { return }
            draft = ""
            onOpen()
            environment.navigation.openWork(id: id, title: String(instruction.prefix(140)))
        }
    }
}


// The home page and Agents open the same decision, including its version fence.
struct HomeMailDecisions: View {
    @Environment(AppEnvironment.self) private var environment
    #if os(iOS)
    private var model: MailAgentModel { environment.homeDecisions }
    #else
    @Environment(\.scenePhase) private var phase
    @State private var model = MailAgentModel(attentionOnly: true)
    #endif
    @State private var selected: MailAgentDesk.Item?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let item = model.desk(for: environment.sessionStore.ownerID)?.items.first(where: { $0.needsReview }) {
                HStack(spacing: 12) {
                    Button { selected = item } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.label).font(.caption.weight(.semibold)).foregroundStyle(.tint)
                            Text(item.summary?.nilIfBlank ?? item.subject).lineLimit(2)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.buttonStyle(.plain)
                    Button("All decisions") { environment.navigation.selectPrimary(.agents) }
                }.font(.subheadline).padding(.horizontal).padding(.vertical, 6)
            } else if let failure = model.failure {
                Button(failure) { Task { await model.refresh(environment) } }.font(.caption)
            }
        }
        .sheet(item: $selected) { item in AgentReview(model: model, item: item) }
        #if !os(iOS)
        .task(id: phase) {
            if phase == .active { await model.follow(environment) }
        }
        #endif
    }
}
