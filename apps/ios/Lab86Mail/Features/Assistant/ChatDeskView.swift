import SwiftUI

/// The desk as drawn: the bird, the dateline in display italic, the question
/// in the display face, and three offers. The block stands on the composer,
/// so the offers are under the thumb and the page above stays quiet.
struct ChatDeskView: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    // The question grows with the text, to a ceiling: uncapped, it filled the
    // whole screen at the largest sizes and hid the offers under the composer.
    @ScaledMetric(relativeTo: .title) private var scaledQuestion: CGFloat = 30
    private var questionSize: CGFloat { min(scaledQuestion, 40) }
    let desk: ChatDesk
    /// The bird bends to the words while the person types.
    var listening = false
    var progress: Double = 0
    let onStart: (ChatDesk.Offer) -> Void

    private var birdSize: CGFloat { dynamicTypeSize.isAccessibilitySize ? 64 : 92 }

    var body: some View {
        GeometryReader { page in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    CompanionView(pose: listening ? .listen : .rest, size: birdSize, progress: progress)
                        .padding(.leading, 2)
                    heading
                        .padding(.top, 14)
                    offers
                        .padding(.top, 18)
                }
                .padding(.horizontal, 24)
                .padding(.top, 20)
                .padding(.bottom, 6)
                .frame(maxWidth: ChatLayout.measure, alignment: .leading)
                .frame(maxWidth: .infinity)
                .frame(minHeight: page.size.height, alignment: .bottom)
            }
            // The largest text reads from the top. Other sizes keep the
            // offers over the composer when the keyboard takes the room.
            .defaultScrollAnchor(dynamicTypeSize.isAccessibilitySize ? .top : .bottom)
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(desk.dateline)
                .font(environment.theme.displayType.displayItalicFont(size: 17))
                .foregroundStyle(.secondary)
            // The metric already scaled the size; a fixed font keeps it once.
            Text(desk.question)
                .font(environment.theme.displayType.fixedDisplayFont(size: questionSize))
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var offers: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(desk.offers) { offer in
                Divider().overlay(environment.theme.hairlineColor)
                Button {
                    onStart(offer)
                } label: {
                    DeskOfferLabel(offer: offer, keepsColumn: desk.offers.contains { $0.mark != .none })
                }
                .buttonStyle(DeskOfferStyle())
                .accessibilityHint(offer.sends ? ChatDesk.sendHint : ChatDesk.openHint)
            }
        }
    }
}

/// The row answers the finger: the words stay, and a soft field shows.
private struct DeskOfferStyle: ButtonStyle {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(environment.theme.accentSoftColor)
                    .padding(.horizontal, -10)
                    .opacity(configuration.isPressed ? 1 : 0)
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct DeskOfferLabel: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let offer: ChatDesk.Offer
    /// Another offer has a mark, so the words of each offer start in one column.
    let keepsColumn: Bool

    private var large: Bool { dynamicTypeSize.isAccessibilitySize }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            if !large, keepsColumn { DeskOfferMark(mark: offer.mark) }
            VStack(alignment: .leading, spacing: 2) {
                Text(offer.title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(large ? nil : 2)
                if let detail = offer.detail {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(large ? 3 : 1)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            // The same arrow as the send control: this row is a message. A row
            // that opens a page points to it.
            Image(systemName: offer.sends ? "arrow.up" : "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(environment.theme.accentColor)
                .frame(width: 28, height: 28)
                .background(environment.theme.accentSoftColor, in: Circle())
                .accessibilityHidden(true)
        }
        // The room is around the words, so a title of two lines has it too.
        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
        .padding(.vertical, 12)
        .contentShape(.rect)
    }
}

/// The identity of an offer: a person, a start time, a count, an
/// area, or the Albatross that waits.
private struct DeskOfferMark: View {
    @Environment(AppEnvironment.self) private var environment
    @ScaledMetric(relativeTo: .body) private var scaled: CGFloat = 36
    let mark: ChatDesk.Mark

    private var size: CGFloat { min(scaled, 50) }

    var body: some View {
        content
            .accessibilityHidden(!speaks)
    }

    /// A time and a count are facts that the words do not repeat.
    private var speaks: Bool {
        switch mark {
        case .time, .count: true
        case .person, .area, .albatross, .none: false
        }
    }

    @ViewBuilder private var content: some View {
        switch mark {
        case .person(let name, let email):
            SenderAvatar(name: name, email: email, baseSize: 36)
        case .time(let start), .count(let start):
            Text(start)
                .font(.caption.weight(.semibold))
                .monospacedDigit()
                .minimumScaleFactor(0.7)
                .lineLimit(1)
                .foregroundStyle(environment.theme.accent3Color)
                .frame(width: size, height: size)
                .background(environment.theme.accent3Color.opacity(0.13), in: Circle())
        case .area(let id, let name):
            AreaIdentityMark(name: name, seed: id, imageURL: nil, faviconURL: nil, size: size)
        case .albatross:
            CompanionView(size: size * 0.92, live: false)
                .frame(width: size, height: size)
        case .none:
            Color.clear.frame(width: size, height: 1)
        }
    }
}
