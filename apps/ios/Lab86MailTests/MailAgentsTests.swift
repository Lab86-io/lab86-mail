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
        #expect(throws: (any Error).self) { try MailAgentDesk.decode(.object([:])) }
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
