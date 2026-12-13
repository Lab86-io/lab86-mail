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
            default: "Track only"
            }
        }
    }

    struct Item: Decodable, Identifiable {
        let _id, accountId, agentId, threadId, messageId, sender, subject, status: String
        let updatedAt, receivedAt: Double
        let excerpt, summary, text, receipt: String?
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

        func command(_ op: String, text: String? = nil) -> JSONValue {
            var body: [String: JSONValue] = ["op": .string(op), "itemId": .string(id), "version": .number(updatedAt)]
            if op == "approve", let text { body["text"] = .string(text) }
            return .object(body)
        }
    }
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
            let fields = [item.subject, item.sender, item.summary ?? ""] + (item.values ?? [])
            return search.isEmpty || fields.contains { $0.localizedCaseInsensitiveContains(search) }
        }
    }
}

@MainActor @Observable
final class MailAgentModel {
    var desk: MailAgentDesk?
    var failure: String?
    var receipt: String?
    var busy = false
    private var generation = 0
    private let path = "/api/mail-agents"
    private var loadedAgentID = ""
    var agentID = "" {
        didSet {
            guard agentID != oldValue else { return }
            generation += 1
            failure = nil
            receipt = nil
        }
    }
    var showingSelection: Bool { loadedAgentID == agentID }
    var refreshPath: String {
        guard !agentID.isEmpty else { return path }
        var url = URLComponents()
        url.path = path
        url.queryItems = [URLQueryItem(name: "agentId", value: agentID)]
        return url.string ?? path
    }

    func refresh(_ environment: AppEnvironment) async {
        guard let owner = environment.sessionStore.ownerID else { return }
        generation += 1
        let version = generation
        do {
            let value = try await environment.backend.get(path: refreshPath)
            guard !Task.isCancelled, environment.sessionStore.ownerID == owner, generation == version else { return }
            desk = try MailAgentDesk.decode(value)
            loadedAgentID = agentID
            failure = nil
        } catch {
            if generation == version, environment.sessionStore.ownerID == owner, !Task.isCancelled {
                failure = "Couldn’t refresh agents. Pull to retry."
            }
        }
    }

    func follow(_ environment: AppEnvironment) async {
        let agentID = self.agentID
        guard let owner = environment.sessionStore.ownerID else { return }
        var delay = 2
        while !Task.isCancelled && environment.sessionStore.ownerID == owner && self.agentID == agentID {
            if agentID.isEmpty || environment.convex == nil { await refresh(environment) }
            if let convex = environment.convex {
                do {
                    let stream = convex.subscribe(to: "mailAgents:desk", with: agentID.isEmpty ? [:] : ["agentId": agentID], yielding: JSONValue.self)
                    for try await value in stream.values {
                        guard !Task.isCancelled, environment.sessionStore.ownerID == owner, self.agentID == agentID else { return }
                        generation += 1
                        desk = try MailAgentDesk.decode(value)
                        loadedAgentID = agentID
                        delay = 2
                        failure = nil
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
        busy = true
        defer { busy = false }
        receipt = nil
        do {
            let value = try await environment.backend.post(path: path, body: body)
            guard owner == environment.sessionStore.ownerID else { return false }
            if body.objectValue?["op"]?.stringValue == "remove",
               body.objectValue?["agentId"]?.stringValue == agentID {
                agentID = ""
            }
            receipt = value.objectValue?["receipt"]?.stringValue
            if let queued = value.objectValue?["queued"]?.doubleValue {
                receipt = "\(Int(queued)) new matches queued from the last 20 messages."
            }
            await refresh(environment)
            return true
        } catch {
            guard owner == environment.sessionStore.ownerID else { return false }
            failure = error.localizedDescription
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
            if let failure = model.failure {
                Label(failure, systemImage: "exclamationmark.circle")
                Button("Try again") { Task { await model.refresh(environment) } }
            }
            if let receipt = model.receipt { Text(receipt).foregroundStyle(.secondary) }
            if let desk = model.desk {
                if desk.paused { Text("Background checks are paused in Standing orders.") }
                if desk.agents.isEmpty {
                    ContentUnavailableView {
                        Label("What should I watch?", systemImage: PrimaryTab.agents.symbol)
                    } description: {
                        Text("Track incoming mail and review each proposed reply or task.")
                    } actions: {
                        Button("New agent") { creating = true }
                    }
                } else {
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
                    .disabled(model.desk == nil)
            }
        }
        .task(id: "\(phase)-\(model.agentID)") {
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
                    Text("Matching mail goes to the model provider. You approve each reply or task.").font(.footnote)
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

    init(model: MailAgentModel, item: MailAgentDesk.Item) {
        self.model = model
        self.item = item
        _text = State(initialValue: item.text ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error = model.failure { Text(error).foregroundStyle(.red) }
                if let desk = model.desk,
                   let current = desk.items.first(where: { $0.id == item.id }),
                   let agent = desk.agents.first(where: { $0.id == item.agentId }) {
                    Section(current.label) {
                        Text(item.subject.nilIfBlank ?? "No subject").font(.headline)
                        Text(item.sender).foregroundStyle(.secondary)
                        if let summary = item.summary { Text(summary) }
                        ForEach(Array(zip(agent.fields, item.values ?? [])), id: \.0) { name, value in
                            LabeledContent(name, value: value.nilIfBlank ?? "—")
                        }
                        if let excerpt = item.excerpt { Text(excerpt).foregroundStyle(.secondary).lineLimit(8) }
                        NavigationLink("Open email") {
                            let route = ThreadRoute(accountID: item.accountId, threadID: item.threadId, messageID: item.messageId)
                            ThreadView(route: route, summary: environment.store.threads.first { route.matches($0) })
                        }
                    }
                    if current.updatedAt == item.updatedAt {
                        actions(current, desk: desk, agent: agent)
                    } else {
                        Text("This decision changed. Reopen it to review the latest version.")
                    }
                } else { Text("This decision is no longer available.") }
            }
            .navigationTitle("Review")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 470, minHeight: 540)
        #endif
    }

    @ViewBuilder private func actions(_ row: MailAgentDesk.Item, desk: MailAgentDesk, agent: MailAgentDesk.Agent) -> some View {
        let paused = desk.paused || agent.status != "active"
        let reply = agent.action == "reply"
        Section {
            if row.status == "ready" {
                let account = desk.accounts.first { $0.accountId == row.accountId }
                Text(reply ? "Reply to \(row.sender)" : "New task on your default board")
                if reply { Text("From \(account?.email ?? "disconnected mailbox")").font(.caption) }
                TextField(reply ? "Reply" : "Title", text: $text, axis: .vertical).lineLimit(2...12)
                if paused { Text("Resume checks to approve.").foregroundStyle(.secondary) }
                Button(reply ? "Approve & send" : "Approve & create task") { submit("approve") }
                    .disabled(paused || account == nil || text.nilIfBlank == nil || text.utf16.count > (reply ? 4000 : 240))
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
            if await model.submit(item.command(op, text: text), environment: environment) { dismiss() }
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
                if let failure = model.failure { Text(failure).foregroundStyle(.red) }
                if let accounts = model.desk?.accounts, !accounts.isEmpty {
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
                            Text("Track only").tag("track")
                        }
                    }
                    Section {
                        Button("Start agent") { start() }
                            .disabled(model.busy || name.nilIfBlank == nil || instruction.nilIfBlank == nil || accountID.isEmpty ||
                                      (sender.nilIfBlank == nil && subject.nilIfBlank == nil) || columns.count > 4)
                    } footer: { Text("Choose up to four columns. Matching new messages go to the model provider. You approve each reply or task.") }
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
