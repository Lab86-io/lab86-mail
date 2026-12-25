import SwiftUI
import Testing
@testable import Lab86Mail

// The companion's poses and its drawing. tests/companion-native-parity.test.ts
// compares the numbers with the web file.
@MainActor
struct CompanionTests {
    @Test func workWinsThenWordsThenTheLanding() {
        #expect(CompanionPose.pose(working: false, listening: false, landed: false) == .rest)
        #expect(CompanionPose.pose(working: false, listening: true, landed: false) == .listen)
        #expect(CompanionPose.pose(working: true, listening: true, landed: true) == .think)
        #expect(CompanionPose.pose(working: false, listening: true, landed: true) == .listen)
        #expect(CompanionPose.pose(working: false, listening: false, landed: true) == .done)
    }

    @Test func eachPoseHasOneClearShape() {
        #expect(CompanionBird.spec(.rest).folded == 1 && CompanionBird.spec(.rest).open == 0)
        #expect(CompanionBird.spec(.think).open == 1 && CompanionBird.spec(.think).folded == 0)
        #expect(CompanionBird.spec(.done).eyeShut && CompanionBird.spec(.done).feet == 1)
        #expect(CompanionBird.spec(.listen).headTurn > 0)
        #expect(Set(CompanionPose.allCases.map { "\(CompanionBird.spec($0))" }).count == CompanionPose.allCases.count)
    }

    @Test func theHeadFollowsTheTextAndStopsAtItsLimit() {
        let start = CompanionBird.spec(.listen).headTurn
        #expect(CompanionBird.listenTurn(progress: 0) == start)
        #expect(CompanionBird.listenTurn(progress: 1) == CompanionBird.listenMax)
        #expect(CompanionBird.listenTurn(progress: 0.5) == (start + CompanionBird.listenMax) / 2)
        #expect(CompanionBird.listenTurn(progress: 40) == CompanionBird.listenMax)
        #expect(CompanionBird.listenTurn(progress: -1) == start)
        #expect(CompanionBird.listenTurn(progress: .nan) == start)
    }

    @Test func eachPartIsAWholePathInItsBox() {
        // The raised wings reach past the box on purpose.
        let sitting = [
            CompanionBird.body, CompanionBird.head, CompanionBird.bill, CompanionBird.mouth,
            CompanionBird.brow, CompanionBird.eyeShut, CompanionBird.wing, CompanionBird.feet,
        ]
        let box = CGRect(origin: .zero, size: CompanionBird.box)
        for source in sitting {
            let bounds = CompanionBird.path(source).boundingRect
            #expect(bounds.width > 0)
            #expect(box.insetBy(dx: -1, dy: -1).contains(bounds), "\(source)")
        }
        // In flight the wings stand over the body and stay close to the box.
        let flying = CompanionBird.spec(.think)
        for source in [CompanionBird.wingNear, CompanionBird.wingFar] {
            let wing = CompanionBird.path(source).boundingRect
            #expect(wing.minY < CompanionBird.path(CompanionBird.body).boundingRect.minY - 20)
            #expect(wing.minX * flying.scale + flying.x > -4)
            #expect(wing.minY * flying.scale + flying.y > 0)
        }
        #expect(CompanionBird.path("Q1 2").isEmpty)
        #expect(CompanionBird.path("M1").isEmpty)
    }

    @Test func aSmallBirdHasAHeavierOutline() {
        #expect(CompanionBird.outline(size: 20) > CompanionBird.outline(size: 34))
        #expect(CompanionBird.outline(size: 34) > CompanionBird.outline(size: 92))
    }

    @Test func theVoicePageUsesTheSamePoses() {
        #expect(VoiceTurn.listening.companionPose == .listen)
        #expect(VoiceTurn.waiting.companionPose == .think)
        #expect(VoiceTurn.ready.companionPose == .rest)
        #expect(VoiceTurn.speaking.companionPose == .rest)
    }
}
