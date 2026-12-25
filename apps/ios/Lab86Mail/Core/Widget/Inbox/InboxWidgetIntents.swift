#if os(iOS)
import AppIntents
import WidgetKit

// The settings and the buttons of the Inbox widget. The buttons run in the
// widget extension, so the app does not open. None of them can send mail.

struct InboxWidgetChoice: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Mail to show"
    static let defaultQuery = InboxWidgetChoiceQuery()
    static let needsReply = InboxWidgetChoice(id: WidgetInboxScope.needsReply.key, name: "Needs reply", detail: "Conversations that wait for your answer")
    static let main = InboxWidgetChoice(id: WidgetInboxScope.main.key, name: "Main", detail: "New mail in Main, newest first")

    let id: String
    let name: String
    var detail: String?

    var displayRepresentation: DisplayRepresentation {
        if let detail { DisplayRepresentation(title: "\(name)", subtitle: "\(detail)") } else { DisplayRepresentation(title: "\(name)") }
    }

    var scope: WidgetInboxScope { WidgetInboxScope(key: id) ?? .needsReply }

    static func accounts(_ choices: WidgetInboxFiles.Choices) -> [InboxWidgetChoice] {
        choices.accounts.map { InboxWidgetChoice(id: WidgetInboxScope.account($0.id).key, name: $0.name) }
    }

    static func areas(_ choices: WidgetInboxFiles.Choices) -> [InboxWidgetChoice] {
        choices.areas.map { InboxWidgetChoice(id: WidgetInboxScope.area($0.id).key, name: $0.name) }
    }

    /// The saved choice keeps working with no network, also when its name is not known here.
    static func find(_ ids: [String], in choices: WidgetInboxFiles.Choices) -> [InboxWidgetChoice] {
        let all = [needsReply, main] + accounts(choices) + areas(choices)
        return ids.compactMap { id in
            if let known = all.first(where: { $0.id == id }) { return known }
            switch WidgetInboxScope(key: id) {
            case .account: return InboxWidgetChoice(id: id, name: "One account")
            case .area: return InboxWidgetChoice(id: id, name: "One Area")
            default: return nil
            }
        }
    }
}

struct InboxWidgetChoiceQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [InboxWidgetChoice] {
        InboxWidgetChoice.find(identifiers, in: WidgetInboxFiles.shared.choices)
    }

    func suggestedEntities() async throws -> ItemCollection<InboxWidgetChoice> {
        let choices = await WidgetInboxService.shared.choices()
        let accounts = InboxWidgetChoice.accounts(choices)
        let areas = InboxWidgetChoice.areas(choices)
        return ItemCollection(sections: [
            ItemSection("Inbox", items: [InboxWidgetChoice.needsReply, .main].map { IntentItem($0) }),
            // One account is the same as the whole inbox.
            ItemSection("Accounts", items: accounts.count > 1 ? accounts.map { IntentItem($0) } : []),
            ItemSection("Areas", items: areas.map { IntentItem($0) }),
        ].filter { !$0.items.isEmpty })
    }

    func defaultResult() async -> InboxWidgetChoice? { .needsReply }
}

struct InboxWidgetSettings: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Inbox"
    static let description = IntentDescription("Choose the mail that this widget shows.")

    @Parameter(title: "Show")
    var choice: InboxWidgetChoice?

    var scope: WidgetInboxScope { choice?.scope ?? .needsReply }
}

/// Done or Archive on one conversation.
struct CloseInboxRowIntent: AppIntent {
    static let title: LocalizedStringResource = "Close a conversation in the Inbox widget"
    static let isDiscoverable = false

    @Parameter(title: "Conversation") var rowID: String
    @Parameter(title: "Mail to show") var scopeKey: String
    /// The mail that was on the widget. The rows can change in the file before
    /// the widget draws them.
    @Parameter(title: "Mail", default: "") var shown: String

    init() {}
    init(row: WidgetInboxRow, scope: WidgetInboxScope) {
        rowID = row.id
        scopeKey = scope.key
        shown = row.shown
    }

    func perform() async throws -> some IntentResult {
        await WidgetInboxService.shared.close(rowID, in: WidgetInboxScope(key: scopeKey) ?? .needsReply, shown: shown) {
            WidgetCenter.shared.reloadTimelines(ofKind: InboxWidgetSnapshot.kind)
        }
        return .result()
    }
}

struct UndoInboxRowIntent: AppIntent {
    static let title: LocalizedStringResource = "Undo in the Inbox widget"
    static let isDiscoverable = false

    @Parameter(title: "Conversation") var rowID: String

    init() {}
    init(rowID: String) { self.rowID = rowID }

    func perform() async throws -> some IntentResult {
        await WidgetInboxService.shared.undo(rowID) {
            WidgetCenter.shared.reloadTimelines(ofKind: InboxWidgetSnapshot.kind)
        }
        return .result()
    }
}
#endif
