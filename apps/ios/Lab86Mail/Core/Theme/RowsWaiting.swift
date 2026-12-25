import SwiftUI

/// A list that has no stored rows yet. The first 300 ms show nothing, so a fast
/// answer never flashes a placeholder. A longer wait shows the shape of the rows.
/// It is the native form of components/loading-ui/waiting.tsx.
struct RowsWaiting: View {
    /// For VoiceOver only.
    let label: LocalizedStringKey
    var count = 6

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isShown = false

    static let silence: Duration = .milliseconds(300)
    /// Different lengths, so the lines read as text and not as a table.
    private static let titleWidths: [CGFloat] = [190, 240, 160, 215, 175, 250]

    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<count, id: \.self) { index in
                row(titleWidth: Self.titleWidths[index % Self.titleWidths.count])
                Divider()
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .opacity(isShown ? 1 : 0)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(label))
        .task {
            try? await Task.sleep(for: Self.silence)
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { isShown = true }
        }
    }

    private func row(titleWidth: CGFloat) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Circle()
                .frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 10) {
                Capsule()
                    .frame(width: 112, height: 10)
                Capsule()
                    .frame(width: titleWidth, height: 12)
            }
            .padding(.top, 4)
            Spacer(minLength: 0)
        }
        .foregroundStyle(.quaternary)
        .padding(.vertical, 14)
    }
}
