import SwiftUI

/// The Reply button of the Inbox widget. The conversation opens first, and the
/// reply opens over it when the message is loaded. Nothing sends until the
/// person sends it.
struct WidgetReplyRequest: Equatable, Sendable {
    let accountID: String
    let threadID: String
    /// A conversation that opens much later must not open an old reply.
    let until: Date

    func covers(_ route: ThreadRoute, at now: Date) -> Bool {
        route.accountID == accountID && route.threadID == threadID && now < until
    }

    /// The reply goes to the message that the widget shows. A later message in
    /// the conversation can be from another person. When the shown message is
    /// not there, only the conversation opens, and the person chooses.
    static func prefill(for route: ThreadRoute, in detail: MailThreadDetail) -> ComposePrefill? {
        let message = route.messageID.map { id in detail.messages.first { $0.id == id } } ?? detail.messages.last
        guard let message else { return nil }
        let isReply = detail.subject.lowercased().hasPrefix("re:")
        return ComposePrefill(
            recipient: message.sender, cc: "", bcc: "", subject: isReply ? detail.subject : "Re: \(detail.subject)", body: "",
            mode: "reply", accountID: route.accountID, threadID: route.threadID, messageID: message.id,
            replyAll: false, attachmentsKey: nil, draftID: nil
        )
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
    func opensWidgetReply(for route: ThreadRoute, in detail: MailThreadDetail?) -> some View {
        modifier(WidgetReplyModifier(route: route, detail: detail))
    }
}

private struct WidgetReplyModifier: ViewModifier {
    @Environment(AppEnvironment.self) private var environment
    let route: ThreadRoute
    let detail: MailThreadDetail?

    func body(content: Content) -> some View {
        content.onChange(of: detail != nil && environment.navigation.widgetReply != nil, initial: true) { _, isReady in
            guard isReady, let detail, environment.navigation.takeWidgetReply(for: route),
                  let prefill = WidgetReplyRequest.prefill(for: route, in: detail) else { return }
            environment.navigation.pendingCompose = prefill
            environment.navigation.sheet = .compose
        }
    }
}
