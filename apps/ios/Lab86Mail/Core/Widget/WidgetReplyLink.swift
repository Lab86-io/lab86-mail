import Foundation

extension NavigationModel {
    /// The Reply button of the Inbox widget. The composer finds the recipient and
    /// the subject from the conversation. Nothing sends until the person sends it.
    func openReply(accountID: String, threadID: String, messageID: String?) {
        pendingCompose = ComposePrefill(
            recipient: "", cc: "", bcc: "", subject: "", body: "", mode: "reply",
            accountID: accountID, threadID: threadID, messageID: messageID,
            replyAll: false, attachmentsKey: nil, draftID: nil
        )
        sheet = .compose
    }
}
