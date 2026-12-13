import Foundation
import Testing
@testable import Lab86Mail

@MainActor struct MailAgentsTests {
    @Test func reviewUsesTheSameRowsAndNeverAcceptsAnAddressFromEdits() throws {
        let fixture = """
        {"agents":[],"accounts":[],"paused":false,"more":false,"items":[
        {"_id":"one","agentId":"price","accountId":"a","threadId":"t","messageId":"m","subject":"Quote","sender":"vendor@example.com","receivedAt":101,"updatedAt":200,"status":"ready","values":["Denver"]},
        {"_id":"two","agentId":"other","accountId":"a","threadId":"y","messageId":"n","subject":"Invoice","sender":"store@example.com","receivedAt":100,"updatedAt":201,"status":"tracked"},
        {"_id":"three","agentId":"price","accountId":"a","threadId":"z","messageId":"o","subject":"Re","sender":"vendor@example.com","receivedAt":99,"updatedAt":202,"status":"uncertain"}
        ]}
        """
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(fixture.utf8))
        let desk = try MailAgentDesk.decode(value)
        #expect(desk.rows(agentID: "", search: "", review: true).map(\.id) == ["one", "three"])
        #expect(desk.rows(agentID: "price", search: "denver", review: false).map(\.id) == ["one"])
        #expect(desk.rows(agentID: "price", search: "invoice", review: false).isEmpty)
        #expect(desk.items[1].lane == "In progress")
        #expect(desk.items[2].label == "Check result")
        #expect(desk.items[0].command("approve", text: "Changed") == .object([
            "op": .string("approve"), "itemId": .string("one"), "version": .number(200), "text": .string("Changed")
        ]))
        #expect(desk.items[0].command("dismiss", text: "draft").objectValue?["text"] == nil)
        let ref: JSONValue = .object(["itemId": .string("one"), "version": .number(200)])
        #expect(desk.items[0].command("delegate", text: "Compare rates") == .object([
            "op": .string("delegate"), "decision": ref, "text": .string("Compare rates")
        ]))
        var work = AgentWorkRequest()
        let first = work.command(text: "Any conflicts?", item: desk.items[0])
        #expect(first["decision"] == ref)
        #expect(first["op"] == .string("work"))
        #expect(work.command(text: "Any conflicts?", item: desk.items[0]) == first)
        let changed = work.command(text: "Review my calendar", item: nil)
        #expect(changed["requestId"] != first["requestId"])
        #expect(changed["decision"] == nil)
        #expect(throws: (any Error).self) { try MailAgentDesk.decode(.object([:])) }
    }

    @Test func recentWorkHasItsOwnConversationAndStatus() throws {
        let data = """
        {"agents":[],"accounts":[],"items":[],"more":false,"paused":false,"recentWork":[
        {"workId":"work-a","title":"Compare rates","status":"Working"},
        {"workId":"work-b","title":"Find a slot","status":"Ready for you","summary":"Two openings"}
        ]}
        """
        let desk = try JSONDecoder().decode(MailAgentDesk.self, from: Data(data.utf8))
        #expect(desk.recentWork?.first?.id == "work-a")
        #expect(desk.recentWork?.last?.summary == "Two openings")
        #expect(desk.recentWork?.last?.status == "Ready for you")
    }

    @Test func handsFreePausesForSecretsAndDecisions() {
        let input = AssistantInlineApproval(id: "approval", toolCallID: "tool", toolName: "albatross_start_work",
                                            input: .object([:]), usesApprovalResponse: true, title: "Start work?",
                                            metadata: [], confirmLabel: "Start", denyLabel: "Cancel", destructive: false)
        let pending = AssistantChatMessage(id: "a", role: .assistant, parts: [.approval(input)])
        let question = AssistantQuestionPart(id: "q", toolCallID: "tool", kind: .form, input: .object([:]))
        let form = AssistantChatMessage(id: "b", role: .assistant, parts: [.question(question)])
        #expect(VoiceTurn.needsReview(form))
        #expect(VoiceTurn.needsReview(pending))
        #expect(!VoiceTurn.listening.canSubmit("yes", active: true, streaming: false, last: pending))
        #expect(!VoiceTurn.listening.canSubmit("yes", active: true, streaming: false, last: form))
        #expect(!VoiceTurn.listening.canSubmit("123-45-6789", active: true, streaming: false, last: nil))
        #expect(!VoiceTurn.listening.canSubmit(" ", active: true, streaming: false, last: nil))
        #expect(!VoiceTurn.listening.canSubmit("Check mail", active: false, streaming: false, last: nil))
        #expect(!VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: true, last: nil))
        #expect(VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: false, last: nil))
        for turn in [VoiceTurn.ready, .waiting, .paused, .speaking, .review] {
            #expect(!turn.canSubmit("Check mail", active: true, streaming: false, last: nil))
        }
    }

    @Test func voiceReadsOnlyAnOptedInCompletedReplyFromThisConversation() {
        let voice = ConversationVoice()
        let answer = AssistantChatMessage(id: "a", role: .assistant, text: "Two conflicts.")
        #expect(ConversationVoice.joined("Any", "conflicts") == "Any conflicts")
        #expect(ConversationVoice.joined("Any ", "conflicts") == "Any conflicts")
        #expect(ConversationVoice.joined("Any", "") == "Any")
        voice.prepareReply(in: "one", lastID: nil)
        #expect(voice.reply(in: "one", last: answer) == nil)
        voice.readsReplies = true
        voice.prepareReply(in: "one", lastID: nil)
        #expect(voice.reply(in: "two", last: answer) == nil)
        voice.prepareReply(in: "one", lastID: "a")
        #expect(voice.reply(in: "one", last: answer) == nil)
        voice.prepareReply(in: "one", lastID: nil)
        #expect(voice.reply(in: "one", last: .init(id: "u", role: .user, text: "Private question")) == nil)
        voice.prepareReply(in: "one", lastID: nil)
        #expect(voice.reply(in: "one", last: answer) == "Two conflicts.")
        #expect(voice.reply(in: "one", last: answer) == nil)
        voice.prepareReply(in: "one", lastID: nil)
        voice.reset()
        #expect(voice.reply(in: "one", last: answer) == nil)
        #expect(!voice.readsReplies)
        #expect(!voice.input.isCapturing)
    }

    @Test func refreshFollowsTheSelectedAgentAndHidesThePreviousSlice() {
        let model = MailAgentModel()
        #expect(model.refreshPath == "/api/mail-agents")
        model.agentID = "quotes"
        #expect(model.refreshPath == "/api/mail-agents?agentId=quotes")
        #expect(!model.showingSelection)
        model.agentID = "sales&other"
        #expect(model.refreshPath == "/api/mail-agents?agentId=sales%26other")
        model.agentID = ""
        #expect(model.refreshPath == "/api/mail-agents")
        #expect(model.showingSelection)
    }

    @Test func reviewAlertOpensAgentsFromMail() {
        let navigation = NavigationModel()
        navigation.openThread(accountID: "a", threadID: "t")
        navigation.open(appPath: "/?view=agents")
        #expect(navigation.selectedTab == .agents)
        #expect(navigation.threadRoute == nil)
        #expect(PrimaryTab.agents.title == "Agents")
    }
}
