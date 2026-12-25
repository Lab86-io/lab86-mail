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
