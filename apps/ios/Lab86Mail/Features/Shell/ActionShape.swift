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

/// The words of a solid button. The dark accent is light, and the white words
/// of the system have a contrast of 2.3 to 1 on it. A button is grey while it
/// is off, and on the Mac also while its window is not in front. On grey the
/// words stay with the system.
private struct SolidAccentWords: ViewModifier {
    let color: Color
    @Environment(\.isEnabled) private var isEnabled
    #if os(macOS)
    @Environment(\.appearsActive) private var appearsActive
    private var isSolid: Bool { isEnabled && appearsActive }
    #else
    private var isSolid: Bool { isEnabled }
    #endif

    func body(content: Content) -> some View {
        if isSolid {
            content.foregroundStyle(color)
        } else {
            content
        }
    }
}

extension View {
    /// For the label of a `.borderedProminent` button. A destructive button is
    /// red, and its words are white.
    func onSolidAccent(destructive: Bool = false) -> some View {
        modifier(SolidAccentWords(color: destructive ? .white : ThemeStore.onAccentColor))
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
