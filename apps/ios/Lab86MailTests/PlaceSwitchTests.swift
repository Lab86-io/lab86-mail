import SwiftUI
import Testing
@testable import Lab86Mail

// The phone shell: the three places, the composer's two shapes, and what the
// inbox says when it is empty.
@MainActor
struct PlaceSwitchTests {
    @Test func theSwitchStandsOnTheRootOfEachPlaceOnANarrowScreen() {
        for place in [PrimaryTab.today, .mail, .chat] {
            #expect(PlaceSwitchPolicy.shows(selectedTab: place, hasNestedDestination: false, isCompact: true))
            #expect(!PlaceSwitchPolicy.shows(selectedTab: place, hasNestedDestination: true, isCompact: true))
            #expect(!PlaceSwitchPolicy.shows(selectedTab: place, hasNestedDestination: false, isCompact: false))
        }
        #expect(!PlaceSwitchPolicy.shows(selectedTab: .calendar, hasNestedDestination: false, isCompact: true))
        #expect(PrimaryTab.sourceList == [.today, .mail, .chat])
    }

    @Test func homeHasItsMarkOnlyFromAnotherPlace() {
        #expect(PlaceSwitchPolicy.marks(.today, selected: .mail, needsAttention: true))
        #expect(!PlaceSwitchPolicy.marks(.today, selected: .today, needsAttention: true))
        #expect(!PlaceSwitchPolicy.marks(.today, selected: .mail, needsAttention: false))
        #expect(!PlaceSwitchPolicy.marks(.chat, selected: .mail, needsAttention: true))
    }

    // The live list has no suggestions, so they do not promise a decision there.
    @Test func theMarkCountsOnlyWhatHomeShows() {
        #expect(!PlaceSwitchPolicy.homeNeedsAttention(approvals: 0, suggestions: 2, questions: 0, showsLiveList: true))
        #expect(PlaceSwitchPolicy.homeNeedsAttention(approvals: 0, suggestions: 2, questions: 0, showsLiveList: false))
        #expect(PlaceSwitchPolicy.homeNeedsAttention(approvals: 1, suggestions: 0, questions: 0, showsLiveList: true))
        #expect(PlaceSwitchPolicy.homeNeedsAttention(approvals: 0, suggestions: 0, questions: 1, showsLiveList: true))
    }

    @Test func theOpenPlaceAnswersATapOnlyToLeaveALabel() {
        #expect(PlaceSwitchPolicy.answersTap(.today, selected: .mail, mailLabelID: nil))
        #expect(!PlaceSwitchPolicy.answersTap(.mail, selected: .mail, mailLabelID: nil))
        #expect(PlaceSwitchPolicy.answersTap(.mail, selected: .mail, mailLabelID: "receipts"))
        #expect(!PlaceSwitchPolicy.answersTap(.today, selected: .today, mailLabelID: "receipts"))
    }

    // The words and the scope of a chat outlive its page. An empty chat about
    // one mail does not keep the Ask place.
    @Test func onlyAnEmptyChatAboutOneItemGivesUpItsPlace() {
        func chat(_ scope: AssistantChatScope) -> AssistantChatModel {
            AssistantChatModel(backend: BackendClient(baseURL: nil), baseURL: nil, scope: scope)
        }
        let mail = AssistantChatScope.mail(ThreadRoute(accountID: "a", threadID: "t"), subject: "Offsite venue")
        #expect(!chat(.global).isUnusedScopedChat)
        let scoped = chat(mail)
        #expect(scoped.isUnusedScopedChat)
        scoped.composerText = "  "
        #expect(scoped.isUnusedScopedChat)
        scoped.composerText = "Draft a reply"
        #expect(!scoped.isUnusedScopedChat)
    }

    // A draft waits under the name of its conversation, so it does not move
    // into another one.
    @Test func aDraftBelongsToOneConversation() {
        func chat(_ scope: AssistantChatScope) -> AssistantChatModel {
            AssistantChatModel(backend: BackendClient(baseURL: nil), baseURL: nil, scope: scope)
        }
        let one = AssistantChatScope.mail(ThreadRoute(accountID: "a", threadID: "t"), subject: "Offsite venue")
        let two = AssistantChatScope.mail(ThreadRoute(accountID: "b", threadID: "t"), subject: "Offsite venue")
        #expect(chat(.global).draftKey == chat(.global).draftKey)
        #expect(Set([chat(.global), chat(one), chat(two)].map(\.draftKey)).count == 3)
        let started = chat(.global)
        _ = started.appendAssistantReply()
        #expect(started.draftKey != chat(.global).draftKey)
    }

    @Test func aRuleForASenderSaysSo() {
        #expect(MailCategoryCorrection.ruleTitle(sender: "Harbor Air") == "Always put mail from Harbor Air in")
        #expect(MailCategoryCorrection.noise.arguments(accountID: "a", threadID: "t")["scope"] == .string("sender"))
    }

    @Test func aSecondCategoryAlsoMeansThatAReplyIsDue() {
        func thread(_ category: String?, _ second: [String]?) -> MailThreadSummary {
            MailThreadSummary(
                id: "t", accountID: "a", subject: "Offsite venue", sender: "Sarah Chen <sarah.chen@northwind.example>",
                snippet: "", date: .now, unread: false, starred: false,
                category: category, secondaryCategories: second, labelIDs: nil
            )
        }
        #expect(thread("needs_reply", nil).needsReply)
        #expect(thread("custom:label-1", ["needs_reply"]).needsReply)
        #expect(!thread("main", ["orders"]).needsReply)
        #expect(!thread(nil, nil).needsReply)
    }

    private func isOpen(
        focused: Bool = false, hasContent: Bool = false, route: BarRoute = .ask,
        pinned: Bool = false, run: Bool = false, speaking: Bool = false, largeText: Bool = false
    ) -> Bool {
        ComposerShape.isOpen(
            focused: focused, hasContent: hasContent, route: route, routePinned: pinned,
            runAvailable: run, speaking: speaking, largeText: largeText
        )
    }

    @Test func theComposerIsOneLineUntilItIsUseful() {
        #if os(iOS)
        #expect(!isOpen())
        #endif
        #expect(isOpen(focused: true))
        #expect(isOpen(hasContent: true))
        #expect(isOpen(route: .hold))
        #expect(isOpen(pinned: true))
        #expect(isOpen(run: true))
        #expect(isOpen(speaking: true))
        #expect(isOpen(largeText: true))
        // The bar's corner is the corner of its controls plus the gap.
        #expect(ComposerShape.radius == ComposerShape.control / 2 + ComposerShape.gap)
    }

    @Test func anEmptyInboxOffersTheOneThingThatHelps() {
        let main = MailScopeSelection()
        let other = MailScopeSelection.from(raw: MailCategoryScope.needsReply.rawValue)
        #expect(MailEmptyAction.resolve(searchText: "lease", mailbox: .inbox, selection: main) == .clearSearch)
        #expect(MailEmptyAction.resolve(searchText: "  ", mailbox: .inbox, selection: main) == .checkMail)
        #expect(MailEmptyAction.resolve(searchText: "", mailbox: .snoozed, selection: main) == .showInbox)
        #expect(MailEmptyAction.resolve(searchText: "", mailbox: .inbox, selection: other) == .showMain)
        #expect(MailEmptyAction.showMain.title == "Show Main")
    }

    // Each status word is heard, and not only the one that has room.
    @Test func voiceOverHearsTheWholeRow() {
        let thread = MailThreadSummary(
            id: "t", accountID: "a", subject: "Offsite venue", sender: "Sarah Chen <sarah.chen@northwind.example>",
            snippet: "Can you confirm?", date: .now, unread: true, starred: true,
            category: nil, secondaryCategories: nil, labelIDs: nil
        )
        let spoken = MailRowSpeech.label(thread, badges: ["Needs reply", "Starred"])
        #expect(spoken.hasPrefix("Sarah Chen, Offsite venue, Needs reply, Starred, Can you confirm?"))
    }
}
