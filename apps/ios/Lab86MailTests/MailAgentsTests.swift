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
        let queue = TodayPage.actions(rows: [], decisions: desk.items, steps: [])
        #expect(queue.map(\.id) == ["decision:one", "decision:three"])
        #expect(desk.items[0].reviewLabel(action: "reply") == "Review reply")
        #expect(desk.items[0].reviewLabel(action: "research") == "Review research")
        #expect(desk.items[2].reviewLabel(action: "task") == "Check result")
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

    @Test func reviewsShowNewAndRemovedValuesButDoNotStrikeUnchangedOnes() throws {
        let data = """
        {"_id":"one","agentId":"price","accountId":"a","threadId":"t","messageId":"m","subject":"Quote",
         "sender":"supplier","receivedAt":1,"updatedAt":2,"status":"ready","values":["","Friday","Paid"],
         "previous":{"messageId":"before","values":["$500","","Paid","Delivery"]}}
        """
        let item = try JSONDecoder().decode(MailAgentDesk.Item.self, from: Data(data.utf8))
        #expect(item.field(at: 0)?.previous == "$500")
        #expect(item.field(at: 0)?.current == "—")
        #expect(item.field(at: 1)?.previous == "—")
        #expect(item.field(at: 2)?.previous == nil)
        #expect(item.field(at: 3)?.previous == "Delivery")
        #expect(item.field(at: 3)?.current == "—")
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

    @Test func aWatchSaysOnlyWhatNeedsThePerson() throws {
        func line(_ status: String?) throws -> String {
            let field = status.map { ",\"status\":\"\($0)\"" } ?? ""
            let data = "{\"workId\":\"w1\",\"title\":\"Quotes\",\"remaining\":3,\"until\":1798700400000\(field)}"
            return try JSONDecoder().decode(MailAgentDesk.Monitor.self, from: Data(data.utf8)).line
        }
        #expect(try line("Needs retry") == "Needs retry")
        #expect(try line("Ready for you") == "Ready for you")
        // A watch that works, and an older server, show the end date.
        #expect(try line("No changes").hasPrefix("Until "))
        #expect(try line(nil).hasPrefix("Until "))
    }

    @Test func theSameSelectionRetriesButAChangedWatchNeedsItsOwnIdentity() {
        var request = AgentWorkRequest()
        let first = request.command(text: "Compare", item: nil, selection: .object(["limit": .number(1)]))
        #expect(request.command(text: "Compare", item: nil, selection: .object(["limit": .number(1)])) == first)
        let next = request.command(text: "Compare", item: nil, selection: .object(["limit": .number(3)]))
        #expect(next["requestId"] != first["requestId"])
        #expect(next["selection"] != first["selection"])
        #expect(request.command(text: "Compare", item: nil, selection: first["selection"]) == first)
        request.acknowledge(first)
        let restarted = request.command(text: "Compare", item: nil, selection: first["selection"])
        #expect(restarted["requestId"] != first["requestId"])
        request.acknowledge(first)
        #expect(request.command(text: "Compare", item: nil, selection: first["selection"]) == restarted)
        #expect(request.command(text: "Compare", item: nil, selection: next["selection"]) == next)
    }

    @Test func speechReadsCompleteSentencesOnlyOnce() {
        var queue = VoiceSentences()
        #expect(queue.take("The total is $99.", final: false) == nil)
        #expect(queue.take("The total is $99.95. Due", final: false) == "The total is $99.95.")
        #expect(queue.take("The total is $99.95. Due Friday", final: false) == nil)
        #expect(queue.take("The total is $99.95. Due Friday", final: true) == "Due Friday")
        #expect(queue.take("The total is $99.95. Due Friday", final: true) == nil)
        #expect(queue.take("Another answer.", final: true) == nil)
        var cjk = VoiceSentences()
        #expect(cjk.take("確認しました。次に進みます", final: false) == "確認しました。")
        #expect(cjk.take("確認しました。次に進みます！", final: false) == "次に進みます！")
        #expect(cjk.take("確認しました。次に進みます！可以嗎？好", final: false) == "可以嗎？")
        #expect(cjk.take("確認しました。次に進みます！可以嗎？好", final: true) == "好")
    }

    @Test func voiceLeavesRoomForPausesAndUnfinishedThoughts() {
        let complete = VoiceTurn.pauseMilliseconds("What changed?", cadence: 0.25)
        let thought = VoiceTurn.pauseMilliseconds("Check the invoices", cadence: 0.25)
        #expect(complete < thought)
        #expect(thought < VoiceTurn.pauseMilliseconds("Check the invoices and", cadence: 0.25))
        #expect(thought < VoiceTurn.pauseMilliseconds("Check the invoices", cadence: 0.9))
    }

    @Test func handsFreePausesForSecretsAndDecisions() {
        let input = AssistantInlineApproval(id: "approval", toolCallID: "tool", toolName: "albatross_start_work",
                                            input: .object([:]), usesApprovalResponse: true, title: "Start work?",
                                            metadata: [], confirmLabel: "Start", denyLabel: "Cancel", destructive: false)
        let pending = AssistantChatMessage(id: "a", role: .assistant, parts: [.approval(input)])
        let question = AssistantQuestionPart(id: "q", toolCallID: "tool", kind: .form, input: .object([:]))
        let form = AssistantChatMessage(id: "b", role: .assistant, parts: [.question(question)])
        let later = AssistantChatMessage(id: "later", role: .assistant, text: "Done")
        #expect(VoiceTurn.needsReview([form, later]))
        #expect(VoiceTurn.needsReview([pending, later]))
        #expect(!VoiceTurn.listening.canSubmit("yes", active: true, streaming: false, messages: [pending, later]))
        #expect(!VoiceTurn.listening.canSubmit("yes", active: true, streaming: false, messages: [form, later]))

        var declined = input
        declined.decision = false
        var answered = question
        answered.answer = .string("yes")
        let reviewed = AssistantChatMessage(id: "c", role: .assistant, parts: [.approval(declined), .question(answered)])
        #expect(!VoiceTurn.needsReview([reviewed, later]))
        #expect(VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: false, messages: [reviewed, later]))
        #expect(!VoiceTurn.listening.canSubmit("123-45-6789", active: true, streaming: false, messages: []))
        #expect(!VoiceTurn.listening.canSubmit(" ", active: true, streaming: false, messages: []))
        #expect(!VoiceTurn.listening.canSubmit("Check mail", active: false, streaming: false, messages: []))
        #expect(!VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: true, messages: []))
        #expect(!VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: false, held: true, messages: []))
        #expect(VoiceTurn.listening.canSubmit("Check mail", active: true, streaming: false, messages: []))
        for turn in [VoiceTurn.ready, .waiting, .paused, .speaking, .review] {
            #expect(!turn.canSubmit("Check mail", active: true, streaming: false, messages: []))
        }
    }

    @Test func stoppingDictationReceivesTheLastWordButCancellationDiscardsLateResults() async {
        let source = FakeSpeechInput()
        let input = CaptureVoiceCoordinator(input: source)
        input.sceneChanged(.active)
        await input.toggle()
        let first = source.event
        first?("last", false, nil)
        input.finish()
        #expect(!input.isRecording && input.isFinishing && input.isCapturing)
        #expect(source.finishes == 1 && source.cancels == 0)
        first?("last word", true, nil)
        #expect(input.transcript == "last word" && !input.isCapturing)
        #expect(input.finalText == "last word")
        await input.toggle()
        let cancelled = source.event
        input.finish()
        input.stop()
        await input.toggle()
        source.event?("fresh", false, nil)
        cancelled?("old", true, nil)
        first?("older", true, nil)
        #expect(input.transcript == "fresh" && input.isRecording)
        #expect(input.finalText == nil)
        input.sceneChanged(.inactive)
        #expect(!input.isCapturing)
    }

    @Test func microphoneWaitsForActivationAndCannotRestartAfterBackgrounding() async {
        let source = FakeSpeechInput()
        let input = CaptureVoiceCoordinator(input: source)
        input.sceneChanged(.active)
        source.onPermission = { [weak input, weak source] in
            input?.sceneChanged(.inactive)
            Task { @MainActor in
                #expect(source?.starts == 0)
                input?.sceneChanged(.active)
            }
        }
        await input.toggle()
        #expect(input.isRecording && source.starts == 1)
        input.stop()
        source.onPermission = { [weak input] in
            input?.sceneChanged(.inactive)
            Task { @MainActor in input?.sceneChanged(.background) }
        }
        await input.toggle()
        input.sceneChanged(.active)
        #expect(!input.isCapturing && source.starts == 1)
        source.onPermission = nil
        source.allowMic = false
        await input.toggle()
        #expect(!input.isCapturing && source.starts == 1)
        #expect(input.transcript.isEmpty && input.errorMessage != nil)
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

    @Test func widgetWaitsForSessionRestorationAndClearsOnColdSignOut() {
        let model = MailAgentModel(attentionOnly: true)
        var clears = 0
        let clear: @MainActor () -> Void = { clears += 1 }
        model.sessionChanged(.loading, clearWidget: clear)
        model.sessionChanged(.activating, clearWidget: clear)
        model.sessionChanged(.validating(ownerID: "a"), clearWidget: clear)
        #expect(clears == 0)
        model.sessionChanged(.signedOut, clearWidget: clear)
        #expect(clears == 1)
        model.sessionChanged(.ready(ownerID: "a"), clearWidget: clear)
        model.sessionChanged(.validating(ownerID: "a"), clearWidget: clear)
        model.sessionChanged(.ready(ownerID: "a"), clearWidget: clear)
        #expect(clears == 1)
        model.sessionChanged(.ready(ownerID: "b"), clearWidget: clear)
        #expect(clears == 2)
        #expect(model.ownerID == "b")
        model.sessionChanged(.failed(message: "Session expired"), clearWidget: clear)
        #expect(clears == 3)
        #expect(model.ownerID == nil)
    }

    @Test func attentionAndWidgetUseAggregateStateOnly() throws {
        let model = MailAgentModel(attentionOnly: true)
        #expect(model.refreshPath == "/api/mail-agents?attention=1")
        let fixture = """
        {"agents":[],"accounts":[],"paused":false,"more":false,"items":[],
         "recentWork":[{"workId":"private-id","title":"Confidential title","status":"Working"}]}
        """
        let desk = try JSONDecoder().decode(MailAgentDesk.self, from: Data(fixture.utf8))
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(fixture.utf8))
        model.activate(owner: "a")
        try model.receive(value, owner: "a")
        #expect(model.desk(for: "a")?.recentWork?.first?.id == "private-id")
        #expect(model.desk(for: "b") == nil)
        #expect(model.desk(for: nil) == nil)
        model.activate(owner: "b")
        try model.receive(value, owner: "a")
        #expect(model.desk == nil)
        try model.receive(value, owner: "b")
        model.activate(owner: "b")
        #expect(model.desk(for: "b") != nil)
        model.reset()
        #expect(model.desk == nil)
        #if os(iOS)
        #expect(desk.pulse.isWorking)
        #expect(desk.pulse.label == "Working")
        let payload = String(decoding: try JSONEncoder().encode(desk.pulse), as: UTF8.self)
        #expect(!payload.contains("private-id") && !payload.contains("Confidential"))
        let navigation = NavigationModel()
        navigation.open(try #require(WorkPulse.agents))
        #expect(navigation.selectedTab == .agents)
        #endif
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

@MainActor private final class FakeSpeechInput: SpeechInput {
    var allowMic = true
    var onPermission: (() -> Void)?
    var starts = 0
    var finishes = 0
    var cancels = 0
    var event: (@MainActor @Sendable (String?, Bool, String?) -> Void)?

    func speechPermission() async -> Bool { true }
    func microphonePermission() async -> Bool {
        onPermission?()
        return allowMic
    }
    func begin(_ update: @escaping @MainActor @Sendable (String?, Bool, String?) -> Void) throws {
        starts += 1
        event = update
    }
    func finish() { finishes += 1 }
    func cancel() { cancels += 1 }
}
