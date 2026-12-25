import SwiftUI

// The companion: one small albatross. The web owns the drawing
// (components/companion/bird.ts); this file holds the same paths, poses, and
// times, and tests/companion-native-parity.test.ts proves that they agree.
// Everything here is plain data, so a test can read it without a view.

/// What the bird does now.
enum CompanionPose: String, CaseIterable, Hashable, Sendable {
    /// It sits on the water and breathes.
    case rest
    /// It bends to read the words that the person types.
    case listen
    /// It flies while the work runs.
    case think
    /// It has landed. Its feet show and its eye is shut.
    case done

    /// The pose for a state. Work wins, then the typed words, then the landing.
    nonisolated static func pose(working: Bool, listening: Bool, landed: Bool) -> CompanionPose {
        if working { return .think }
        if listening { return .listen }
        return landed ? .done : .rest
    }
}

/// One pose as numbers, in units of the 66 by 64 box.
nonisolated struct CompanionPoseSpec: Equatable, Sendable {
    /// The body, the head, and the folded wing: scale about the origin, then move.
    var x: CGFloat = 0
    var y: CGFloat = 0
    var scale: CGFloat = 1
    /// Degrees about the neck. A positive value points the bill down.
    var headTurn: Double = 0
    /// 1 is folded over the body, 0 is gone.
    var folded: CGFloat = 1
    /// 1 is fully raised, 0 is gone. Both wings grow from `wingRoot`.
    var open: CGFloat = 0
    var feet: Double = 0
    var eyeShut = false
}

nonisolated enum CompanionBird {
    static let box = CGSize(width: 66, height: 64)

    static let body = "M4 43.5C12 41 20 36 27 33C36 29.5 48.5 30.5 49.5 40C50.5 50 41 57 28.5 57C16.5 57 8.5 51.5 4 43.5Z"
    static let head = "M23.5 38C26.5 33 25 28.5 24.6 22.5C24 13.5 30 7 38 7C46 7 51.6 12.6 51.4 20C51.2 27 48.4 31 49.4 40C44 47 28 46 23.5 38Z"
    static let bill = "M49.6 13.8C53.6 15.4 57 15 60 15.4C63.8 16 65.4 19.4 64.8 23C64.5 25.4 63.4 27.2 61.8 28C62 25.8 61.2 24.8 59 24.6C55.6 24.4 52 25 49 24.4C50.6 21 50.6 17.2 49.6 13.8Z"
    static let mouth = "M50.4 20.6C53.4 21.2 56.4 20.8 59.6 20.4"
    static let brow = "M32.4 15.2C36.6 12.4 43.6 12.6 48.8 16.4C48.4 18 47 18.2 45 18C41 17.6 37.4 18.4 34.4 18.6C31.8 18.8 30.6 16.6 32.4 15.2Z"
    static let eyeShut = "M40.8 20.2C42 21.8 44.4 21.8 45.6 20.2"
    static let wing = "M0 39.5C9 36.5 19 32.5 29 33C38.5 33.5 42 38.5 38.5 43.5C34 50 22.5 50.5 12.5 46C15 45.4 17.4 44.4 19 43C12.5 43.8 5.5 42.6 0 39.5Z"
    /// The raised wings of flight, from the side: one over the body, one behind it.
    static let wingNear = "M33 42C31 34 27 27 21 20C13 10.5 1 4 -13 -4C-11 5 -5 13 2 20.5C7 26 8.5 36 14 42.5C20 48.5 31 48 33 42Z"
    static let wingFar = "M36 36C35 26 32 17 27 9C22 1 14 -7 3 -13C5.5 -4 9.5 5 14 13C18 20.5 18 30 24 37Z"
    static let feet = "M22.5 56L22.5 61.5L29 61.5M33.5 56L33.5 61.5L40 61.5"

    static let eye = CGRect(x: 43.2 - 2.1, y: 20.4 - 2.4, width: 4.2, height: 4.8)

    /// Where each part turns or grows.
    static let neck = CGPoint(x: 34, y: 36)
    static let shoulder = CGPoint(x: 33, y: 33)
    /// The raised wings beat about this point.
    static let wingRoot = CGPoint(x: 24, y: 41)
    static let keel = CGPoint(x: 29, y: 57)
    /// The whole bird tips about this point when it flies.
    static let flyAxis = CGPoint(x: 33, y: 40)
    static let eyeCenter = CGPoint(x: 43.2, y: 20.4)

    static let mouthLine: CGFloat = 1.1
    static let eyeShutLine: CGFloat = 1.9
    static let feetLine: CGFloat = 3

    /// The outline sits under the fill, so half of it shows. A small bird has
    /// a heavier one.
    static func outline(size: CGFloat) -> CGFloat {
        if size <= 22 { return 6.6 }
        if size <= 36 { return 5.8 }
        return 4.6
    }

    static func spec(_ pose: CompanionPose) -> CompanionPoseSpec {
        switch pose {
        case .rest: CompanionPoseSpec()
        case .listen: CompanionPoseSpec(headTurn: 10)
        case .think: CompanionPoseSpec(x: 8, y: 13, scale: 0.82, folded: 0, open: 1)
        case .done: CompanionPoseSpec(y: -1, feet: 1, eyeShut: true)
        }
    }

    static let listenMax: Double = 20

    /// The head angle of `listen` for how far the text has run, from 0 to 1.
    static func listenTurn(progress: Double) -> Double {
        let step = progress.isFinite ? min(1, max(0, progress)) : 0
        let start = spec(.listen).headTurn
        return start + (listenMax - start) * step
    }

    /// Times in seconds, distances in units of the box, turns in degrees.
    enum Motion {
        static let pose = Animation.timingCurve(0.3, 1.35, 0.5, 1, duration: 0.42)
        static let breath: Double = 4.6
        static let breathScale: CGFloat = 0.02
        static let nod: CGFloat = 0.7
        static let blinkEvery: Double = 6.4
        static let blink: Double = 0.17
        static let glanceEvery: Double = 27
        static let glanceHold: Double = 1.1
        /// It lifts its bill by this turn. The head never mirrors.
        static let glanceTurn: Double = 11
        /// Two beats of the wings, then a glide. A wing has a height: 1 is
        /// raised, 0 is down. It turns by `flySweep` on the way down and gets
        /// smaller by `flyFold`, so it never goes thin.
        static let fly: Double = 2.4
        static let flySweep: Double = 85
        static let flyFold: CGFloat = 0.4
        static let flyHold: CGFloat = 0.8
        static let flyRise: CGFloat = 2.4
        static let flyTurn: Double = 5
        static let land: Double = 0.62
        static let landDrop: CGFloat = 9
        static let landHold: Double = 1.9
    }

    /// The path of one part. The drawing uses absolute M, L, C, and Z only.
    static func path(_ source: String) -> Path {
        var path = Path()
        let scanner = Scanner(string: source)
        scanner.charactersToBeSkipped = CharacterSet(charactersIn: " ,\n")
        func point() -> CGPoint? {
            guard let x = scanner.scanDouble(), let y = scanner.scanDouble() else { return nil }
            return CGPoint(x: x, y: y)
        }
        while let command = scanner.scanCharacter() {
            switch command {
            case "M":
                guard let to = point() else { return path }
                path.move(to: to)
            case "L":
                guard let to = point() else { return path }
                path.addLine(to: to)
            case "C":
                guard let first = point(), let second = point(), let to = point() else { return path }
                path.addCurve(to: to, control1: first, control2: second)
            case "Z":
                path.closeSubpath()
            default:
                return path
            }
        }
        return path
    }
}
