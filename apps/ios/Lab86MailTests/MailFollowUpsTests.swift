import Foundation
import Testing
@testable import Lab86Mail

@MainActor
struct MailFollowUpsTests {
    private actor Tools: ToolInvoking {
        var fail = false
        var calls: [String] = []

        func setFail(_ value: Bool) { fail = value }

        func invoke(_ name: String, arguments: [String: JSONValue]) async throws -> JSONValue {
            calls.append(name)
            guard !fail else { throw URLError(.notConnectedToInternet) }
            guard arguments["areaId"] == nil else { throw BackendError.invalidResponse }
            switch name {
            case "watch_mail_reply":
                guard arguments["threadId"]?.stringValue == "t1", arguments["accountId"]?.stringValue == "a1",
                      arguments["requirement"]?.stringValue == "Is the proof approved?" else { throw BackendError.invalidResponse }
                return .object(["created": .bool(true), "workId": .string("w1"), "requirement": .string("Is the proof approved?")])
            case "mail_follow_ups" where arguments["includeReplies"]?.boolValue == true:
                return .object([
                    "paused": .bool(false),
                    "items": .array([.object([
                        "accountId": .string("a1"), "threadId": .string("t1"), "workId": .string("w1"),
                        "title": .string("Waiting for a reply · Print proofs"), "requirement": .string("Is the proof approved?"),
                        "startedAt": .number(1_797_000_000_000)
                    ])]),
                    "replies": .array([.object([
                        "accountId": .string("a2"), "threadId": .string("t1"), "workId": .string("w2"),
                        "messageId": .string("first"), "from": .string("Sam <sam@example.com>"),
                        "subject": .string("Re: Print proofs"), "reason": .string("Approved for print."),
                        "receivedAt": .number(1_797_000_001_000)
                    ])])
                ])
            case "stop_mail_follow_up" where arguments["workId"]?.stringValue == "w1":
                return .object(["stopped": .bool(true)])
            default: throw BackendError.invalidResponse
            }
        }
    }

    @Test
    func watchFromMailUsesTheSelectedMailboxAndValidatesTheSavedRequirement() async throws {
        let tools = Tools()
        let store = ProductStore(tools: tools, backend: BackendClient(baseURL: nil))
        let target = ReplyWatchTarget(route: ThreadRoute(accountID: "a1", threadID: "t1"), subject: "Print proofs")
        let saved = try await store.watchReply(target, requirement: "  Is the proof approved?\n")
        #expect(saved.created && saved.workID == "w1")
        #expect(store.followUpRevision == 1)
        #expect(ReplyWatchTarget.requirement(" \n") == ReplyWatchTarget.defaultRequirement)
        #expect(ReplyWatchTarget.requirement(String(repeating: "a", count: 600)) != nil)
        await #expect(throws: BackendError.self) {
            try await store.watchReply(target, requirement: String(repeating: "📬", count: 301))
        }
        #expect(await tools.calls == ["watch_mail_reply"])
    }

    @Test
    func onlyAConfirmedStopRemovesTheRowAndFailureKeepsLastKnownReplies() async throws {
        let tools = Tools()
        let store = ProductStore(tools: tools, backend: BackendClient(baseURL: nil))
        let model = MailFollowUpsModel()
        await model.refresh(store)
        let waiting = try #require(model.result?.items.first)
        let reply = try #require(model.result?.replies.first)
        #expect(waiting.subject == "Print proofs")
        #expect(waiting.route == ThreadRoute(accountID: "a1", threadID: "t1"))
        #expect(reply.route == ThreadRoute(accountID: "a2", threadID: "t1", messageID: "first"))
        #expect(reply.reason == "Approved for print.")
        #expect(reply.receivedAt?.timeIntervalSince1970 == 1_797_000_001)
        await tools.setFail(true)
        await model.refresh(store)
        #expect(model.failure != nil)
        await model.stop(waiting, store: store)
        #expect(model.result?.items.count == 1)
        #expect(model.stoppingID == nil)
        await tools.setFail(false)
        await model.stop(waiting, store: store)
        #expect(model.failure == nil)
        #expect(model.result?.items.isEmpty == true)
        #expect(model.result?.replies.first?.id == reply.id)
        #expect(store.followUpRevision == 1)
    }

    @Test
    func liveReplyReplacesTheWaitingRowAndAnInvalidUpdateKeepsTheLastResult() async throws {
        let store = ProductStore(tools: Tools(), backend: BackendClient(baseURL: nil))
        let model = MailFollowUpsModel()
        await model.refresh(store)
        #expect(model.result?.items.count == 1)
        try model.receive(.object([
            "paused": .bool(false), "items": .array([]),
            "replies": .array([.object([
                "accountId": .string("a1"), "threadId": .string("t1"), "workId": .string("w1"),
                "messageId": .string("confirmed"), "from": .string("Sam"), "reason": .string("Approved")
            ])])
        ]))
        #expect(model.result?.items.isEmpty == true)
        #expect(throws: BackendError.self) { try model.receive(.object([:])) }
        #expect(model.result?.replies.first?.route.messageID == "confirmed")
    }

    @Test
    func notificationAndListOpenTheMatchedMessageEvenAfterANewerReply() throws {
        let navigation = NavigationModel()
        navigation.open(appPath: "/mail/thread?account=personal&thread=proofs&message=m%2B1")
        let route = try #require(navigation.threadRoute)
        #expect(route.messageID == "m+1")
        let detail = MailThreadDetail(json: .object(["messages": .array([
            .object(["providerMessageId": .string("m+1")]), .object(["providerMessageId": .string("later")])
        ])]))
        #expect(route.matchedMessage(in: detail) == "m+1")
        #expect(route.matchedMessage(in: MailThreadDetail(json: .object([:]))) == nil)
        navigation.open(appPath: "/mail/thread?account=a&thread=b&message=reply+%26+1")
        #expect(navigation.threadRoute?.messageID == "reply & 1")
        navigation.openThread(accountID: "personal", threadID: "proofs")
        #expect(navigation.threadRoute?.messageID == nil)
        #expect(throws: BackendError.self) {
            try MailFollowUps(.object(["paused": .bool(false), "items": .array([]), "replies": .array([.object([:])])]))
        }
    }
}
