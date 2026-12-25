import SwiftUI

/// The Reply button of the Inbox widget. The conversation opens first, and the
/// reply opens over it when the person and the subject are known. Nothing sends
/// until the person sends it.
struct WidgetReplyRequest: Equatable, Sendable {
    let accountID: String
    let threadID: String
    /// A conversation that opens much later must not open an old reply.
    let until: Date

    func covers(_ route: ThreadRoute, at now: Date) -> Bool {
        route.accountID == accountID && route.threadID == threadID && now < until
    }
}

extension NavigationModel {
    func openReply(accountID: String, threadID: String, now: Date = .now) {
        widgetReply = WidgetReplyRequest(accountID: accountID, threadID: threadID, until: now.addingTimeInterval(120))
    }

    /// True once, when `route` is the conversation that the widget asked to answer.
    func takeWidgetReply(for route: ThreadRoute, now: Date = .now) -> Bool {
        guard let request = widgetReply, request.covers(route, at: now) else { return false }
        widgetReply = nil
        return true
    }
}

extension View {
    /// The one mount in the conversation screen.
    func opensWidgetReply(for route: ThreadRoute, isLoaded: Bool, open: @escaping () -> Void) -> some View {
        modifier(WidgetReplyModifier(route: route, isLoaded: isLoaded, open: open))
    }
}

private struct WidgetReplyModifier: ViewModifier {
    @Environment(AppEnvironment.self) private var environment
    let route: ThreadRoute
    let isLoaded: Bool
    let open: () -> Void

    func body(content: Content) -> some View {
        content.onChange(of: isLoaded && environment.navigation.widgetReply != nil, initial: true) { _, isReady in
            if isReady, environment.navigation.takeWidgetReply(for: route) { open() }
        }
    }
}
