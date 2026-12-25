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
