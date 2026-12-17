#if os(iOS)
import SwiftUI
import UIKit

private enum SidebarSpace {
    static let content = "sidebar.content"
    static let viewport = "sidebar.viewport"
}

private struct SidebarFrames: PreferenceKey {
    static let defaultValue: [SidebarDestination: CGRect] = [:]

    static func reduce(value: inout [SidebarDestination: CGRect], nextValue: () -> [SidebarDestination: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

@Observable @MainActor
final class SidebarLight {
    var scrub = SidebarScrub<SidebarDestination>()
    var frames: [SidebarDestination: CGRect] = [:]
    private(set) var flash: SidebarDestination?
    private(set) var consumesTouch = false
    private var fade: Task<Void, Never>?
    private let tick = UISelectionFeedbackGenerator()

    func begin(at point: CGPoint) {
        scrub.begin(at: point, frames: frames)
        guard scrub.isHolding else { return }
        consumesTouch = true
        UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.65)
        tick.prepare()
    }

    func move(to point: CGPoint?) {
        if scrub.move(to: point, frames: frames) {
            tick.selectionChanged()
            tick.prepare()
        }
    }

    func finishTouch() {
        guard consumesTouch else { return }
        // The originating Button may receive touch-up in the same event as
        // the long press. Only the recognizer can commit this particular lift.
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.scrub.isHolding else { return }
            self.consumesTouch = false
        }
    }

    func cancel() {
        scrub.cancel()
        finishTouch()
    }

    func confirm(_ row: SidebarDestination) {
        // A fast tap can finish before a scroll view displays its pressed state.
        // Keep the light briefly visible as the drawer closes.
        UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.45)
        fade?.cancel()
        flash = row
        fade = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(145))
            if !Task.isCancelled { self?.flash = nil }
        }
    }
}

// The scroll view owns flicks and deceleration. The only extra recognizer
// waits for a stationary finger, then tracks that touch until it lifts.
private struct SidebarHold: UIGestureRecognizerRepresentable {
    let light: SidebarLight
    let enabled: Bool
    let viewport: CGRect
    let open: (SidebarDestination) -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = 0.48
        press.allowableMovement = 8
        press.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        press.isEnabled = enabled
        return press
    }

    func updateUIGestureRecognizer(_ press: UILongPressGestureRecognizer, context: Context) {
        if press.isEnabled != enabled { press.isEnabled = enabled }
    }

    func handleUIGestureRecognizerAction(_ press: UILongPressGestureRecognizer, context: Context) {
        let visible = viewport.contains(context.converter.location(in: .named(SidebarSpace.viewport)))
        let point = visible ? context.converter.localLocation : nil
        switch press.state {
        case .began:
            if let point, enabled { light.begin(at: point) }
        case .changed:
            light.move(to: point)
        case .ended:
            let row = light.scrub.end(at: point, frames: light.frames)
            light.finishTouch()
            if let row, enabled { open(row) }
        default:
            light.cancel()
        }
    }
}

struct SidebarScroll<Content: View>: View {
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var scenePhase
    let light: SidebarLight
    let active: Bool
    let open: (SidebarDestination) -> Void
    @ViewBuilder let content: () -> Content

    var body: some View {
        let enabled = active && !voiceOver && scenePhase == .active
        GeometryReader { viewport in
            ScrollView {
                VStack(alignment: .leading, spacing: 4) { content() }
                    .padding(.horizontal, 8)
                    .padding(.top, 10)
                    .padding(.bottom, 28)
                    .background { SidebarReflection(light: light) }
                    .coordinateSpace(name: SidebarSpace.content)
                    .onPreferenceChange(SidebarFrames.self) { frames in
                        light.cancel()
                        light.frames = frames
                    }
                    .gesture(SidebarHold(
                        light: light, enabled: enabled,
                        viewport: CGRect(origin: .zero, size: viewport.size), open: open
                    ))
            }
            .scrollBounceBehavior(.basedOnSize)
            .coordinateSpace(name: SidebarSpace.viewport)
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                        .frame(height: 10)
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: 22)
                }
            }
        }
        .onChange(of: enabled) { _, _ in light.cancel() }
        .onDisappear { light.cancel() }
    }
}

// Two overlapping pools follow at different speeds. Only the light lags.
// The finger and the rows always share the same, unanimated hit geometry.
private struct SidebarReflection: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var scheme
    let light: SidebarLight

    var body: some View {
        if !reduceMotion, !reduceTransparency {
            reflection
                .animation(.easeOut(duration: 0.19), value: light.scrub.point != nil)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private var reflection: some View {
        if let point = light.scrub.point {
            let theme = environment.theme
            let tint = if case .area(let id, _) = light.scrub.lastRow {
                theme.avatarColor(seed: id)
            } else {
                theme.accentColor
            }
            ZStack {
                EllipticalGradient(colors: [theme.accent2Color.opacity(0.20), .clear])
                    .frame(width: 290, height: 198)
                    .position(x: point.x - 32, y: point.y + 8)
                    .animation(.spring(response: 0.29, dampingFraction: 0.83), value: point)
                EllipticalGradient(stops: [
                    .init(color: .white.opacity(scheme == .dark ? 0.13 : 0.65), location: 0),
                    .init(color: tint.opacity(0.24), location: 0.43),
                    .init(color: tint.opacity(0), location: 1),
                ])
                .frame(width: 245, height: 132)
                .position(x: point.x + 12, y: point.y - 7)
                .animation(.spring(response: 0.14, dampingFraction: 0.91), value: point)
            }
            .animation(.easeOut(duration: 0.20), value: tint)
            .transition(.opacity)
        }
    }
}

struct SidebarRowStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    let light: SidebarLight
    let row: SidebarDestination
    let tint: Color
    let selected: Bool

    func makeBody(configuration: Configuration) -> some View {
        let held = light.scrub.target == row
        let lit = held || light.flash == row || (configuration.isPressed && !light.consumesTouch)
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        configuration.label
            .background {
                if selected { shape.fill(Color.primary.opacity(0.065)) }
                if lit {
                    let plain = reduceTransparency || contrast == .increased
                    let x = highlightPosition(held: held)
                    shape.fill(tint.opacity(held ? 0.15 : 0.10))
                    if !plain {
                        // A reflection at the leading edge on tap. During a hold
                        // the highlight travels along the rim under the thumb.
                        shape.fill(RadialGradient(
                            colors: [.white.opacity(scheme == .dark ? 0.14 : 0.75), tint.opacity(0.12), .clear],
                            center: UnitPoint(x: x, y: 0.12), startRadius: 0, endRadius: 85
                        ))
                        shape.strokeBorder(LinearGradient(
                            stops: [
                                .init(color: tint.opacity(0.18), location: 0),
                                .init(color: tint.opacity(0.52), location: x - 0.11),
                                .init(color: .white.opacity(0.92), location: x),
                                .init(color: tint.opacity(0.35), location: x + 0.11),
                                .init(color: tint.opacity(0.04), location: 1),
                            ], startPoint: .topLeading, endPoint: .bottomTrailing
                        ), lineWidth: 1)
                    } else {
                        shape.strokeBorder(tint, lineWidth: 2)
                    }
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: lit ? 0.08 : 0.21), value: lit)
            .background {
                GeometryReader { proxy in
                    Color.clear.preference(
                        key: SidebarFrames.self,
                        value: [row: proxy.frame(in: .named(SidebarSpace.content))]
                    )
                }
            }
    }

    private func highlightPosition(held: Bool) -> CGFloat {
        guard held, !reduceMotion, let point = light.scrub.point,
              let frame = light.frames[row], frame.width > 0 else { return 0.12 }
        return min(0.88, max(0.12, (point.x - frame.minX) / frame.width))
    }
}

struct SidebarIconLight: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let light: SidebarLight
    let row: SidebarDestination
    let tint: Color

    func body(content: Content) -> some View {
        let intensity = proximity
        content
            .scaleEffect(reduceMotion ? 1 : 1 + 0.10 * intensity)
            .shadow(color: tint.opacity(reduceTransparency ? 0 : intensity * 0.45), radius: 5 * intensity)
            .animation(reduceMotion ? nil : .spring(response: 0.23, dampingFraction: 0.77), value: intensity)
    }

    private var proximity: CGFloat {
        if light.flash == row { return 0.65 }
        guard let point = light.scrub.point, let frame = light.frames[row] else { return 0 }
        let distance = abs(point.y - frame.midY) / max(frame.height, 1)
        return exp(-distance * distance * 0.9)
    }
}
#endif
