import CoreGraphics
import Foundation
import Testing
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
    @Test func selectionUsesTheStableIDAcrossRenamesAndNamespaces() {
        let area = SidebarDestination.area(id: "1", name: "House")
        #expect(area.id == SidebarDestination.area(id: "1", name: "").id)
        #expect(area.id != SidebarDestination.mailLabel(id: "1", name: "House").id)
    }
    #endif
}
