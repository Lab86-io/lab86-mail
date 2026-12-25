import CoreGraphics
import Foundation
import Testing
#if os(iOS)
import UIKit
#endif
@testable import Lab86Mail

struct SidebarScrubTests {
    private let home = CGPoint(x: 120, y: 32)
    private let inbox = CGPoint(x: 120, y: 80)
    private let area = CGPoint(x: 120, y: 200)
    private let frames: [String: CGRect] = [
        "home": CGRect(x: 8, y: 10, width: 280, height: 44),
        "inbox": CGRect(x: 8, y: 58, width: 280, height: 44),
        "area": CGRect(x: 8, y: 160, width: 280, height: 90),
    ]

    @Test func glideBeginsWithoutAHoldWhenTheListFits() throws {
        let contact = try #require(SidebarContact(at: home, row: frames["home"], scrollable: false, rightToLeft: false))
        #expect(contact.motion(to: CGPoint(x: 121, y: 35)) == .wait)
        #expect(contact.motion(to: CGPoint(x: 121, y: 38)) == .glide)
        #expect(contact.motion(to: CGPoint(x: 133, y: 34)) == .yieldToSystem)
    }

    @Test func longListsReserveTheIconColumnForImmediateGlidesInBothDirections() throws {
        for rtl in [false, true] {
            let icon = CGPoint(x: rtl ? 255 : 32, y: 80)
            let contact = try #require(SidebarContact(at: icon, row: frames["inbox"], scrollable: true, rightToLeft: rtl))
            #expect(contact.motion(to: CGPoint(x: icon.x, y: 55)) == .glide)
            #expect(contact.motion(to: CGPoint(x: icon.x, y: 95)) == .glide)
            let text = try #require(SidebarContact(at: inbox, row: frames["inbox"], scrollable: true, rightToLeft: rtl))
            #expect(text.motion(to: home) == .yieldToSystem)
            #expect(text.motion(to: area) == .yieldToSystem)
        }
        #expect(SidebarContact(at: home, row: nil, scrollable: false, rightToLeft: false) == nil)
    }

    @Test func fingerDriftDoesNotReleaseScrollingBeforeTheHold() throws {
        let text = try #require(SidebarContact(at: inbox, row: frames["inbox"], scrollable: true, rightToLeft: false))
        let drift = CGPoint(x: 123, y: 89)
        #expect(text.motion(to: drift, elapsed: 0.24) == .wait)
        #expect(text.motion(to: drift, elapsed: 0.30) == .hold)
        // The first big movement can reach UIKit before the timer fires.
        #expect(text.motion(to: home, elapsed: 0.32) == .hold)
        #expect(text.motion(to: home, elapsed: 0.08) == .yieldToSystem)
    }

    @Test func fastFirstSampleStillGlidesWhenStartingOnAnIcon() throws {
        let start = CGPoint(x: 34, y: 80)
        let icon = try #require(SidebarContact(at: start, row: frames["inbox"], scrollable: true, rightToLeft: false))
        let end = CGPoint(x: 62, y: 32)
        #expect(icon.motion(to: end, elapsed: 0.04) == .glide)
        var scrub = SidebarScrub<String>()
        scrub.begin(at: start, frames: frames, trigger: .glide)
        let tick = scrub.move(to: end, frames: frames)
        #expect(tick)
        scrub.move(to: home, frames: frames)
        #expect(scrub.end(at: home, frames: frames) == "home")
    }

    @Test func immediateGlideTicksOnceInEachDirectionAndAllowsReturningToTheStart() {
        var scrub = SidebarScrub<String>()
        scrub.begin(at: home, frames: frames, trigger: .glide)
        let moves = [CGPoint(x: 120, y: 40), inbox, inbox, area, nil, area, inbox, home]
        let ticks = moves.map { scrub.move(to: $0, frames: frames) }
        #expect(ticks == [false, true, false, true, false, false, true, true])
        #expect(scrub.end(at: home, frames: frames) == "home")
    }

    @Test func swipingWithinARowOrSlidingOutsideDoesNotNavigate() {
        var scrub = SidebarScrub<String>()
        scrub.begin(at: area, frames: frames, trigger: .glide)
        let shifted = CGPoint(x: 121, y: 225)
        scrub.move(to: shifted, frames: frames)
        #expect(scrub.end(at: shifted, frames: frames) == nil)
        scrub.begin(at: home, frames: frames, trigger: .glide)
        scrub.move(to: inbox, frames: frames)
        scrub.move(to: nil, frames: frames)
        #expect(scrub.end(at: nil, frames: frames) == nil)
    }

    @Test func ordinaryMovementDoesNotStartAHold() {
        var scrub = SidebarScrub<String>()
        scrub.move(to: home, frames: frames)
        #expect(scrub.end(at: home, frames: frames) == nil)
        scrub.begin(at: CGPoint(x: 120, y: 124), frames: frames)
        scrub.move(to: inbox, frames: frames)
        #expect(!scrub.isHolding)
        #expect(scrub.end(at: inbox, frames: frames) == nil)
    }

    @Test func restingFingerAndSmallDriftNeverOpenAPage() {
        var scrub = SidebarScrub<String>()
        scrub.begin(at: home, frames: frames)
        #expect(scrub.target == "home")
        scrub.move(to: CGPoint(x: 123, y: 34), frames: frames)
        #expect(scrub.end(at: home, frames: frames) == nil)
        #expect(!scrub.isHolding)
    }

    @Test func ticksOncePerCrossingAndCommitsOnlyOnLift() {
        var scrub = SidebarScrub<String>()
        scrub.begin(at: home, frames: frames)
        let firstTick = scrub.move(to: inbox, frames: frames)
        let gapTick = scrub.move(to: CGPoint(x: 120, y: 56), frames: frames)
        #expect(firstTick)
        #expect(!gapTick)
        #expect(scrub.target == nil)
        let returnTick = scrub.move(to: inbox, frames: frames)
        let areaTick = scrub.move(to: area, frames: frames)
        #expect(!returnTick)
        #expect(areaTick)
        #expect(scrub.end(at: CGPoint(x: 110, y: 234), frames: frames) == "area")
        #expect(scrub.end(at: area, frames: frames) == nil)
        #expect(scrub.point == nil)
    }

    @Test func leavingTheViewportOrLiftingOffTargetCancels() {
        for lift in [nil, CGPoint(x: 301, y: 78), CGPoint(x: 120, y: 110), home] {
            var scrub = SidebarScrub<String>()
            scrub.begin(at: home, frames: frames)
            scrub.move(to: inbox, frames: frames)
            #expect(scrub.end(at: lift, frames: frames) == nil)
            #expect(!scrub.isHolding)
        }
    }

    @Test func interruptionOrChangingRowsCannotRerouteTheRelease() {
        var scrub = SidebarScrub<String>()
        scrub.begin(at: home, frames: frames)
        scrub.move(to: inbox, frames: frames)
        #expect(scrub.end(at: inbox, frames: ["other": frames["inbox"]!]) == nil)
        scrub.begin(at: inbox, frames: frames)
        scrub.move(to: area, frames: frames)
        scrub.cancel()
        scrub.move(to: inbox, frames: frames)
        #expect(scrub.end(at: inbox, frames: frames) == nil)
    }

    #if os(iOS)
    @MainActor @Test func onlyTheNativeScrollPanMustWaitForTheGlide() {
        let scroll = UIScrollView()
        let glide = SidebarGlideRecognizer()
        let tap = UITapGestureRecognizer()
        let otherPan = UIPanGestureRecognizer()
        scroll.addGestureRecognizer(glide)
        scroll.addGestureRecognizer(tap)
        scroll.addGestureRecognizer(otherPan)
        #expect(glide.shouldBeRequiredToFail(by: scroll.panGestureRecognizer))
        #expect(!glide.shouldBeRequiredToFail(by: tap))
        #expect(!glide.shouldBeRequiredToFail(by: otherPan))
    }

    @Test func selectionUsesTheStableIDAcrossRenamesAndNamespaces() {
        let area = SidebarDestination.area(id: "1", name: "House")
        #expect(area.id == SidebarDestination.area(id: "1", name: "").id)
        #expect(area.id != SidebarDestination.mailLabel(id: "1", name: "House").id)
    }
    #endif
}
