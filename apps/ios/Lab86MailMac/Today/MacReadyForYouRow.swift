import SwiftUI

// One "Ready for you" row on the Mac Brief: the text at the left, one button
// at the trailing edge, a quiet fill under the pointer, and a context menu
// with the same verbs. A click on the text opens the Work. Design note:
// docs/research/step-runner-macos-design-2026-10-07.md. A handoff that names
// blanks shows the blank sentence in place of its line
// (docs/albatross-blank-design.md).

struct MacReadyForYouRow: View {
    let item: StepHandoffItem
    let busy: Bool
    let onOpen: () -> Void
    let onAct: () -> Void
    let onDismiss: () -> Void

    private var next: StepRunView.Next? { item.run.isHandoff ? item.run.next : nil }

    /// The fields the user fills in, for a handoff that is not at work.
    private var blanks: [String] { item.run.state.isOpen ? [] : (next?.blanks ?? []) }

    /// The point size of the blank sentence in a Brief row.
    static let sentenceSize: CGFloat = 16

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.workTitle)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if item.run.state.isOpen {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Text(StepRunCopy.readyRowTitle(item.run))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if blanks.isEmpty {
                        Text(StepRunCopy.readyRowLine(item.run))
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        BlankSentence(blanks: blanks, size: Self.sentenceSize)
                            .padding(.top, 2)
                    }
                    // The package of a goal run (docs/albatross-goal-runs.md, G3).
                    if let package = StepRunCopy.readyRowPackageLine(item.run) {
                        Text(package)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Open work")
            if let next {
                Button(action: onAct) {
                    Text(busy ? "Opening…" : next.label).onSolidAccent()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(busy)
                .help(next.detail ?? next.label)
            }
        }
        .padding(.vertical, 12)
        .hoverHighlight(cornerRadius: MacCorner.control, inset: 10)
        .contextMenu {
            Button("Open work", action: onOpen)
            if let next {
                Button(next.label, action: onAct)
                Divider()
                Button("Dismiss", action: onDismiss)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Open work", onOpen)
    }
}
