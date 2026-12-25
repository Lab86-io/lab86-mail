import SwiftUI

// The three places of the phone: Home to decide, Inbox to read, Ask to talk.
// They were two taps away behind the navigation button. The switch stands in
// the middle of the bar on the root of each place, so the way back is always
// one tap. The sidebar still holds every page.

extension EnvironmentValues {
    /// True on a page whose bar carries the place switch. The page then shows
    /// no title of its own in the middle.
    @Entry var showsPlaceSwitch = false
}

enum PlaceSwitchPolicy {
    /// The switch shows on the root of a place, on a narrow screen. A pushed
    /// page has a back button and its own title.
    static func shows(selectedTab: PrimaryTab, hasNestedDestination: Bool, isCompact: Bool) -> Bool {
        isCompact && !hasNestedDestination && PrimaryTab.sourceList.contains(selectedTab)
    }

    /// Home has a mark while a decision waits and another place is open.
    static func marks(_ place: PrimaryTab, selected: PrimaryTab, needsAttention: Bool) -> Bool {
        place == .today && selected != .today && needsAttention
    }

    /// The mark promises something to decide on Home. The live page shows
    /// approvals and questions. Suggestions stand in Activity, so they do not
    /// count there.
    static func homeNeedsAttention(approvals: Int, suggestions: Int, questions: Int, showsLiveList: Bool) -> Bool {
        ActivityInbox.needsAttention(
            approvals: approvals, suggestions: showsLiveList ? 0 : suggestions, questions: questions
        )
    }

    /// A tap on the open place does nothing, with one exception: Inbox leaves
    /// a label for Main, as in the sidebar.
    static func answersTap(_ place: PrimaryTab, selected: PrimaryTab, mailLabelID: String?) -> Bool {
        place != selected || (place == .mail && mailLabelID != nil)
    }
}

#if os(iOS)
struct PlaceSwitch: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var glide
    let selected: PrimaryTab
    let needsAttention: Bool
    let onSelect: (PrimaryTab) -> Void

    /// The selected place is one gap smaller than the capsule around it.
    private static let height: CGFloat = 44
    private static let gap: CGFloat = 4

    var body: some View {
        HStack(spacing: 0) {
            ForEach(PrimaryTab.sourceList) { place in
                segment(place)
            }
        }
        .padding(Self.gap)
        .frame(height: Self.height)
        .glassEffect(.regular.interactive(), in: .capsule)
        .animation(reduceMotion ? nil : .snappy(duration: 0.26), value: selected)
        .sensoryFeedback(.selection, trigger: selected)
        // The bar keeps its height and its width at every text size, or the
        // controls beside it have no room on a small phone. The large content
        // viewer shows the words to a person who holds a place.
        .dynamicTypeSize(...DynamicTypeSize.large)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Places")
    }

    private func segment(_ place: PrimaryTab) -> some View {
        let isSelected = place == selected
        let isMarked = PlaceSwitchPolicy.marks(place, selected: selected, needsAttention: needsAttention)
        return Button {
            guard PlaceSwitchPolicy.answersTap(
                place, selected: selected, mailLabelID: environment.navigation.mailLabelID
            ) else { return }
            onSelect(place)
        } label: {
            Text(place.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(isSelected ? environment.theme.accentColor : Color.primary.opacity(0.72))
                .padding(.horizontal, 11)
                .frame(minWidth: 44, maxHeight: .infinity)
                .overlay(alignment: .topTrailing) {
                    if isMarked {
                        Circle()
                            .fill(environment.theme.accent2Color)
                            .frame(width: 7, height: 7)
                            .offset(x: -3, y: 7)
                    }
                }
                .background {
                    if isSelected {
                        Capsule()
                            .fill(environment.theme.accentSoftColor)
                            .matchedGeometryEffect(id: "place", in: glide)
                    }
                }
                // The touch has the full height of the bar. Each place keeps its
                // own width.
                .padding(.vertical, Self.gap)
                .contentShape(.rect)
                .padding(.vertical, -Self.gap)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(place.title)
        .accessibilityValue(isMarked ? "A decision waits" : "")
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
        .accessibilityIdentifier("place.\(place.rawValue)")
        .accessibilityShowsLargeContentViewer {
            Label(place.title, systemImage: place.symbol)
        }
    }
}

/// The foot of Home: the bird and one line to write to it, then the create
/// menu. A tap opens Ask with the keyboard up.
struct HomeAskBar: View {
    @Environment(AppEnvironment.self) private var environment

    static let height: CGFloat = 52

    var body: some View {
        HStack(spacing: 10) {
            Button {
                environment.navigation.requestComposerFocus()
                environment.showAssistantChat()
            } label: {
                HStack(spacing: 10) {
                    CompanionView(size: 32)
                    Text(ComposerCopy.askPlaceholder)
                        .font(.body)
                        .foregroundStyle(environment.theme.quietTextColor)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 14)
                .padding(.trailing, 16)
                .frame(height: Self.height)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .capsule)
            .accessibilityLabel(ComposerCopy.askPlaceholder)
            .accessibilityHint("Opens Ask and the keyboard")
            GlobalCreateMenu(includesAsk: false) {
                Image(systemName: "plus")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: Self.height, height: Self.height)
                    .contentShape(Circle())
            }
            .glassEffect(.regular.interactive(), in: .circle)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 16)
        .padding(.top, Self.fade)
        .padding(.bottom, 24)
        .background { ground }
    }

    private static let fade: CGFloat = 32

    /// The page fades into its own paper behind the foot. Glass alone lets the
    /// words of a row show through the words of the bar.
    private var ground: some View {
        let paper = environment.theme.paperColor
        return LinearGradient(
            stops: [
                .init(color: paper.opacity(0), location: 0),
                .init(color: paper.opacity(0.94), location: 0.32),
                .init(color: paper, location: 0.6),
            ],
            startPoint: .top, endPoint: .bottom
        )
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
#endif
