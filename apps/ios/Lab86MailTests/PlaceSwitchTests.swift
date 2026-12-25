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
