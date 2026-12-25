import SwiftUI

extension View {
    /// The one shape of a bordered button. A capsule on iPhone and iPad, so a
    /// button nests in any corner around it; the Mac keeps its small radius.
    func actionShape() -> some View {
        #if os(macOS)
        buttonBorderShape(.roundedRectangle(radius: 8))
        #else
        buttonBorderShape(.capsule)
        #endif
    }
}

/// Each page of the phone stands on the same paper. A system list or form
/// brings its own white or lavender ground, so it is taken away first.
private struct PaperPage: ViewModifier {
    @Environment(AppEnvironment.self) private var environment: AppEnvironment?

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .scrollContentBackground(.hidden)
            .background((environment?.theme.paperColor ?? Color(uiColor: .systemBackground)).ignoresSafeArea())
        #else
        content
        #endif
    }
}

extension View {
    func paperPage() -> some View { modifier(PaperPage()) }

    /// Paper under a glass control that floats over words. Glass alone lets
    /// the words of the page mix with the words of the control. The Mac keeps
    /// its plain glass.
    func paperUnderGlass(_ paper: Color, in shape: some Shape) -> some View {
        #if os(iOS)
        background(paper.opacity(0.88), in: shape)
        #else
        self
        #endif
    }
}

/// The words of a solid button on the phone. The dark accent is light, and the
/// white words of the system have a contrast of 2.3 to 1 on it. A button that
/// is off has a grey ground, so there the words stay with the system.
private struct SolidAccentWords: ViewModifier {
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content.foregroundStyle(isEnabled ? AnyShapeStyle(ThemeStore.onAccentColor) : AnyShapeStyle(.secondary))
    }
}

extension View {
    /// The Mac keeps the system colour: it is also right in a window that is
    /// not in front.
    @ViewBuilder func onSolidAccent() -> some View {
        #if os(iOS)
        modifier(SolidAccentWords())
        #else
        self
        #endif
    }
}

/// A button that is only a word. The words stay as they are, and the touch is
/// 44 points in each direction. A frame outside a plain button does not take a
/// tap, so the frame is part of the label.
struct WordButtonStyle: ButtonStyle {
    var alignment: Alignment = .center
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            #if os(iOS)
            .frame(minWidth: 44, minHeight: 44, alignment: alignment)
            #endif
            .contentShape(.rect)
            .opacity(configuration.isPressed ? 0.55 : isEnabled ? 1 : 0.5)
    }
}
