import SwiftUI

/// The albatross. It is the identity wherever Albatross speaks, thinks, or
/// finishes. Give it a pose; it moves between poses from where it is now, so
/// a fast change never jumps. With Reduce Motion it draws a still pose.
struct CompanionView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var pose: CompanionPose = .rest
    /// The width in points.
    var size: CGFloat = 28
    /// False draws a still bird. Use it when many birds show at one time.
    var live = true
    /// In `listen`: how far the typed text has run, from 0 to 1.
    var progress: Double = 0
    /// Names the bird for VoiceOver. Without it the bird is decoration.
    var label: String?

    @State private var idle = CompanionIdle()

    private var moves: Bool { live && !reduceMotion }

    var body: some View {
        CompanionFigure(pose: pose, size: size, progress: progress, idle: moves ? idle : CompanionIdle())
            .animation(reduceMotion ? nil : CompanionBird.Motion.pose, value: pose)
            .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: progress)
            .task(id: IdleKey(pose: pose, moves: moves)) { await run() }
            .modifier(CompanionLabel(label: label))
    }

    private struct IdleKey: Equatable {
        let pose: CompanionPose
        let moves: Bool
    }

    // MARK: - The idle movement

    // A few state changes each cycle, and SwiftUI moves between them. No
    // clock redraws the bird on each frame.
    private func run() async {
        guard moves else {
            idle = CompanionIdle()
            return
        }
        switch pose {
        case .rest:
            settle()
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await breathe() }
                group.addTask { await blink() }
                group.addTask { await glance() }
            }
        case .listen:
            settle()
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await breathe() }
                group.addTask { await blink() }
            }
        case .think:
            settle()
            await fly()
        case .done:
            await land()
        }
    }

    private func settle() {
        withAnimation(CompanionBird.Motion.pose) { idle = CompanionIdle() }
    }

    private func breathe() async {
        let half = CompanionBird.Motion.breath / 2
        while !Task.isCancelled {
            withAnimation(.easeInOut(duration: half)) { idle.breath = 1 - idle.breath }
            guard await pause(half) else { return }
        }
    }

    private func blink() async {
        while !Task.isCancelled {
            guard await pause(CompanionBird.Motion.blinkEvery) else { return }
            let half = CompanionBird.Motion.blink / 2
            withAnimation(.easeIn(duration: half)) { idle.lid = 0.08 }
            guard await pause(half) else { return }
            withAnimation(.easeOut(duration: half)) { idle.lid = 1 }
        }
    }

    // It lifts its bill, looks up for a moment, and settles.
    private func glance() async {
        let turn = 0.35
        while !Task.isCancelled {
            guard await pause(CompanionBird.Motion.glanceEvery / 2) else { return }
            withAnimation(.easeInOut(duration: turn)) { idle.look = 1 }
            guard await pause(turn + CompanionBird.Motion.glanceHold) else { return }
            withAnimation(.easeInOut(duration: turn)) { idle.look = 0 }
            guard await pause(CompanionBird.Motion.glanceEvery / 2) else { return }
        }
    }

    // Two beats, then a glide. Each time the wings go down, the body goes up.
    private func fly() async {
        let hold = CompanionBird.Motion.flyHold
        let cycle: [(share: Double, wings: CGFloat, lift: CGFloat, turn: Double)] = [
            (0.14, 0, 1, 1),
            (0.14, 1, -1, 0.6),
            (0.14, 0, 1, 1),
            (0.16, hold, 0, 0.6),
            (0.22, hold, -0.33, 0.4),
            (0.20, 1, -1, 0.6),
        ]
        while !Task.isCancelled {
            for step in cycle {
                let time = CompanionBird.Motion.fly * step.share
                withAnimation(.easeInOut(duration: time)) {
                    idle.wings = step.wings
                    idle.lift = step.lift
                    idle.turn = step.turn
                }
                guard await pause(time) else { return }
            }
        }
    }

    // It drops, flattens on the water, and settles.
    private func land() async {
        let time = CompanionBird.Motion.land
        idle = CompanionIdle(drop: -CompanionBird.Motion.landDrop)
        // One frame in the air, or the two changes become one.
        guard await pause(0.02) else { return }
        withAnimation(.easeIn(duration: time * 0.46)) {
            idle = CompanionIdle(drop: 0, stretch: CGSize(width: 1.05, height: 0.91))
        }
        guard await pause(time * 0.46) else { return }
        withAnimation(.easeOut(duration: time * 0.26)) {
            idle = CompanionIdle(drop: -1.5, stretch: CGSize(width: 0.985, height: 1.03))
        }
        guard await pause(time * 0.26) else { return }
        withAnimation(.easeInOut(duration: time * 0.28)) { idle = CompanionIdle() }
    }

    /// False when another pose took over. The old movement then stops, and it
    /// does not write over the new pose.
    private func pause(_ seconds: Double) async -> Bool {
        do {
            try await Task.sleep(for: .seconds(seconds))
            return !Task.isCancelled
        } catch {
            return false
        }
    }
}

/// Where the idle movement is now.
nonisolated struct CompanionIdle: Equatable, Sendable {
    var breath: CGFloat = 0
    var lid: CGFloat = 1
    /// 1 is the head at its highest look.
    var look: Double = 0
    /// The height of the wings in flight: 1 is raised, 0 is down.
    var wings: CGFloat = 1
    /// 1 is the top of the flight, -1 is the bottom.
    var lift: CGFloat = 0
    /// 1 is the largest tip of the body.
    var turn: Double = 0
    var drop: CGFloat = 0
    var stretch = CGSize(width: 1, height: 1)
}

private struct CompanionLabel: ViewModifier {
    let label: String?

    func body(content: Content) -> some View {
        if let label {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
                .accessibilityAddTraits(.isImage)
        } else {
            content.accessibilityHidden(true)
        }
    }
}

/// One still frame of the bird: a pose, and where the idle movement is.
private struct CompanionFigure: View {
    @Environment(AppEnvironment.self) private var environment
    let pose: CompanionPose
    let size: CGFloat
    let progress: Double
    let idle: CompanionIdle

    private var unit: CGFloat { size / CompanionBird.box.width }
    private var spec: CompanionPoseSpec { CompanionBird.spec(pose) }
    private var headTurn: Double {
        pose == .listen ? CompanionBird.listenTurn(progress: progress) : spec.headTurn
    }

    var body: some View {
        let ink = environment.theme.companionInk
        torso(ink)
            .frame(width: size, height: size * CompanionBird.box.height / CompanionBird.box.width)
            .rotationEffect(
                .degrees(-CompanionBird.Motion.flyTurn * idle.turn),
                anchor: anchor(CompanionBird.flyAxis)
            )
            .offset(y: -0.5 * CompanionBird.Motion.flyRise * idle.lift * unit)
    }

    private func anchor(_ point: CGPoint) -> UnitPoint {
        UnitPoint(x: point.x / CompanionBird.box.width, y: point.y / CompanionBird.box.height)
    }

    private func raised(_ source: String, _ color: Color) -> some View {
        CompanionPart(source: source)
            .fill(color)
            .scaleEffect(
                1 - CompanionBird.Motion.flyFold * (1 - idle.wings),
                anchor: anchor(CompanionBird.wingRoot)
            )
            .rotationEffect(
                .degrees(CompanionBird.Motion.flySweep * Double(idle.wings - 1)),
                anchor: anchor(CompanionBird.wingRoot)
            )
            .scaleEffect(max(spec.open, 0.4), anchor: anchor(CompanionBird.wingRoot))
            .opacity(Double(spec.open))
    }

    private func torso(_ ink: CompanionInk) -> some View {
        ZStack {
            raised(CompanionBird.wingFar, ink.far)
            CompanionPart(source: CompanionBird.feet)
                .stroke(ink.bill, style: line(CompanionBird.feetLine))
                .opacity(spec.feet)
            // The outlines go under both fills, so the neck has no seam.
            breathing(CompanionPart(source: CompanionBird.body).stroke(ink.coat, style: outline))
            turning(CompanionPart(source: CompanionBird.head).stroke(ink.coat, style: outline))
            breathing(CompanionPart(source: CompanionBird.body).fill(ink.down))
            turning(face(ink))
            breathing(foldedWing(ink))
            raised(CompanionBird.wingNear, ink.coat)
        }
        .scaleEffect(spec.scale, anchor: .topLeading)
        .offset(x: spec.x * unit, y: spec.y * unit)
        .scaleEffect(idle.stretch, anchor: anchor(CompanionBird.keel))
        .offset(y: idle.drop * unit)
    }

    private func foldedWing(_ ink: CompanionInk) -> some View {
        CompanionPart(source: CompanionBird.wing)
            .fill(ink.coat)
            .scaleEffect(max(spec.folded, 0.4), anchor: anchor(CompanionBird.shoulder))
            .opacity(Double(spec.folded))
    }

    private func face(_ ink: CompanionInk) -> some View {
        ZStack {
            CompanionPart(source: CompanionBird.head).fill(ink.down)
            CompanionPart(source: CompanionBird.bill).fill(ink.bill)
            CompanionPart(source: CompanionBird.mouth).stroke(ink.mouth, style: line(CompanionBird.mouthLine))
            CompanionPart(source: CompanionBird.brow).fill(ink.brow)
            CompanionPart(source: CompanionBird.eyeShut)
                .stroke(ink.eye, style: line(CompanionBird.eyeShutLine))
                .opacity(spec.eyeShut ? 1 : 0)
            CompanionEye()
                .fill(ink.eye)
                .scaleEffect(x: 1, y: idle.lid, anchor: anchor(CompanionBird.eyeCenter))
                .opacity(spec.eyeShut ? 0 : 1)
        }
    }

    private func breathing(_ part: some View) -> some View {
        part.scaleEffect(
            x: 1,
            y: 1 + CompanionBird.Motion.breathScale * idle.breath,
            anchor: anchor(CompanionBird.keel)
        )
    }

    private func turning(_ part: some View) -> some View {
        part
            .rotationEffect(
                .degrees(-CompanionBird.Motion.glanceTurn * idle.look),
                anchor: anchor(CompanionBird.neck)
            )
            .offset(y: -CompanionBird.Motion.nod * idle.breath * unit)
            .rotationEffect(.degrees(headTurn), anchor: anchor(CompanionBird.neck))
    }

    private var outline: StrokeStyle { line(CompanionBird.outline(size: size)) }

    private func line(_ width: CGFloat) -> StrokeStyle {
        StrokeStyle(lineWidth: width * unit, lineCap: .round, lineJoin: .round)
    }
}

/// One part of the drawing, scaled from the box to the frame.
private struct CompanionPart: Shape {
    let source: String

    nonisolated func path(in rect: CGRect) -> Path {
        let scale = rect.width / CompanionBird.box.width
        return CompanionBird.path(source)
            .applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale))
    }
}

private struct CompanionEye: Shape {
    nonisolated func path(in rect: CGRect) -> Path {
        let scale = rect.width / CompanionBird.box.width
        return Path(ellipseIn: CompanionBird.eye)
            .applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale))
    }
}

/// The colors of the bird. They come from the palette of the user.
struct CompanionInk {
    let coat: Color
    /// The wing behind the body is lighter, so the two wings stay two.
    let far: Color
    let down: Color
    let eye: Color
    let brow: Color
    let bill: Color
    let mouth: Color
}

extension ThemeStore {
    var companionInk: CompanionInk {
        let hue = accentHue
        let chroma = accentChroma
        let billHue = accent2Hue
        let billChroma = accent2Chroma
        func color(_ parts: @Sendable @escaping (Bool) -> (l: Double, c: Double), hue: Double) -> Color {
            Self.dynamicColor { isDark in
                let part = parts(isDark)
                return Self.oklch(l: part.l, c: part.c, h: hue)
            }
        }
        return CompanionInk(
            coat: accentColor,
            far: color({ CompanionTone.far(chroma: chroma, isDark: $0) }, hue: hue),
            down: color({ CompanionTone.down(chroma: chroma, isDark: $0) }, hue: hue),
            eye: color({ CompanionTone.ink(chroma: chroma, isDark: $0) }, hue: hue),
            brow: color({ CompanionTone.brow(chroma: chroma, isDark: $0) }, hue: hue),
            bill: color({ CompanionTone.bill(chroma: billChroma, isDark: $0) }, hue: billHue),
            mouth: color({ CompanionTone.mouth(chroma: billChroma, isDark: $0) }, hue: billHue)
        )
    }
}

/// The web mixes these in OKLab. Each mix has one hue, so lightness and
/// chroma are enough.
nonisolated enum CompanionTone {
    typealias Tone = (l: Double, c: Double)

    static func accent(chroma: Double, isDark: Bool) -> Tone {
        isDark ? (0.73, chroma * 0.78) : (0.45, chroma)
    }

    static func down(chroma: Double, isDark: Bool) -> Tone {
        mix(accent(chroma: chroma, isDark: isDark), into: (1, 0), share: isDark ? 0.10 : 0.03)
    }

    static func far(chroma: Double, isDark: Bool) -> Tone {
        mix(accent(chroma: chroma, isDark: isDark), into: down(chroma: chroma, isDark: isDark), share: 0.6)
    }

    static func ink(chroma: Double, isDark: Bool) -> Tone {
        mix(accent(chroma: chroma, isDark: isDark), into: (0.177, 0.008), share: isDark ? 0.22 : 0.45)
    }

    static func brow(chroma: Double, isDark: Bool) -> Tone {
        mix(ink(chroma: chroma, isDark: isDark), into: down(chroma: chroma, isDark: isDark), share: 0.62)
    }

    static func bill(chroma: Double, isDark: Bool) -> Tone {
        let base = accent(chroma: chroma, isDark: isDark)
        return isDark ? (max(base.l, 0.76), base.c * 1.2) : (max(base.l, 0.61), base.c * 1.12)
    }

    static func mouth(chroma: Double, isDark: Bool) -> Tone {
        mix(bill(chroma: chroma, isDark: isDark), into: (0, 0), share: 0.62)
    }

    private static func mix(_ first: Tone, into second: Tone, share: Double) -> Tone {
        (first.l * share + second.l * (1 - share), first.c * share + second.c * (1 - share))
    }
}

/// The bird of a conversation: it thinks while Albatross works, lands when the
/// work ends, and then it rests.
struct ConversationCompanion: View {
    let working: Bool
    var listening = false
    var progress: Double = 0
    var size: CGFloat = 28
    var label: String?
    @State private var landed = false
    @State private var wasWorking = false

    var body: some View {
        CompanionView(
            pose: .pose(working: working, listening: listening, landed: landed),
            size: size,
            progress: progress,
            label: label
        )
        .task(id: working) {
            if working {
                wasWorking = true
                landed = false
                return
            }
            guard wasWorking else { return }
            wasWorking = false
            landed = true
            try? await Task.sleep(for: .seconds(CompanionBird.Motion.landHold))
            landed = false
        }
    }
}
