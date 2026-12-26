#if os(iOS)
import AppIntents
import SwiftUI
import WidgetKit

/// The Inbox widget at each size. The idea is a pile of letters: the top
/// letter is open, with what the person asked, when it is due, and the two
/// buttons. The rest of the pile is below it. When the top letter goes, the
/// next one takes its place.
struct InboxWidgetView: View {
    let board: WidgetInboxBoard
    let family: WidgetFamily

    @Environment(\.redactionReasons) private var redaction
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var rendering

    private var ink: WidgetInk { WidgetInk(board.palette, dark: scheme == .dark) }
    private var type: WidgetType { WidgetType(board.palette) }
    /// The phone is locked, and the person hides widget content on the Lock Screen.
    private var isHidden: Bool { redaction.contains(.privacy) }

    var body: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: circular
        case .accessoryRectangular: rectangular
        default:
            home
                .foregroundStyle(ink.ink)
                // Above this size, two words fill a small widget. A tap opens the conversation.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                .environment(\.widgetInk, ink)
                .environment(\.widgetType, type)
                .containerBackground(ink.paper, for: .widget)
                .widgetURL(isHidden ? InboxWidgetSnapshot.mailLink : tapLink)
        }
    }

    /// A small widget has one place to tap: the letter that it shows.
    private var tapLink: URL? {
        guard family == .systemSmall, let lead = board.lead, lead.phase != .closed else { return board.scope.link }
        return lead.row.link()
    }

    // MARK: - Home Screen

    @ViewBuilder private var home: some View {
        if isHidden {
            WidgetNotice(title: "Inbox", text: "Unlock to see what needs you.", bird: .rest, single: rendering != .fullColor)
                .unredacted()
        } else {
            switch board.status {
            case .items: pile
            case .clear:
                WidgetNotice(title: board.clearTitle, text: clearText, bird: board.isStale ? .rest : .done, single: rendering != .fullColor)
            case .signIn:
                WidgetNotice(title: "Open Albatross", text: "Open the app once, and your inbox shows here.", bird: .rest, single: rendering != .fullColor)
            case .gone:
                WidgetNotice(title: "Choose again", text: "This account or Area is gone. Touch and hold to edit the widget.", bird: .rest, single: rendering != .fullColor)
            case .unreachable:
                WidgetNotice(title: "No connection", text: "Your mail shows here when the phone is online.", bird: .rest, single: rendering != .fullColor)
            }
        }
    }

    /// The time of the check goes away only where there is no room and the check is new.
    private var clearText: String? {
        family == .systemSmall && !board.isStale ? nil : board.checkedText.map { $0 + "." }
    }

    @ViewBuilder private var pile: some View {
        if family == .systemSmall {
            if let lead = board.lead {
                ViewThatFits(in: .vertical) {
                    SmallLetter(item: lead, board: board, lines: 2)
                    SmallLetter(item: lead, board: board, lines: 1)
                    // With large text, the name and the subject say more than the due date.
                    SmallLetter(item: lead, board: board, lines: 1, showsReason: false)
                    // The button matters more than the subject.
                    SmallLetter(item: lead, board: board, lines: 0)
                    SmallLetter(item: lead, board: board, lines: 2, showsButton: false)
                    SmallLetter(item: lead, board: board, lines: 1, showsButton: false)
                }
            }
        } else {
            // The number of letters follows the space and the text size.
            ViewThatFits(in: .vertical) {
                ForEach(steps, id: \.self) { step in
                    VStack(alignment: .leading, spacing: 0) {
                        if step.showsHeading { WidgetHeading(board: board) }
                        LetterPile(board: board, step: step, isTall: family != .systemMedium)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
    }

    /// Three more letters are worth more than a second line of detail.
    private var steps: [PileStep] {
        let all = family == .systemMedium
            ? [(1, 0), (0, 1), (0, 0)]
            : [(7, 2), (6, 2), (5, 2), (4, 2), (3, 2), (3, 1), (2, 2), (2, 1), (1, 2), (1, 1), (0, 2), (0, 0)]
        // A step that asks for more letters than there are is the same as the next one.
        return all.map { PileStep(rows: min($0.0, max(0, board.items.count - 1)), detailLines: $0.1) }
            .reduce(into: [PileStep]()) { if !$0.contains($1) { $0.append($1) } }
            // With very large text, the letter and its buttons matter more than the heading.
            + [PileStep(rows: 0, detailLines: 0, showsHeading: false)]
    }

    // MARK: - Lock Screen

    private var inline: some View {
        Group {
            if isHidden { Text("Albatross").unredacted() } else { Text(board.lockLine) }
        }
        .widgetURL(board.scope.link)
    }

    private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            // An old number looks like a new one, and there is no room for its time.
            if isHidden || board.status != .items || board.count == 0 || board.isStale {
                WidgetBird(pose: board.status == .clear && !board.isStale && !isHidden ? .done : .rest, ink: ink, single: true)
                    .padding(12)
                    .unredacted()
            } else {
                VStack(spacing: -3) {
                    Text(board.countText).font(type.name(23, relativeTo: .title2)).minimumScaleFactor(0.6).widgetAccentable()
                    Text(board.countNoun).font(type.strong(11, relativeTo: .caption2)).lineLimit(1).minimumScaleFactor(0.6)
                }
                .padding(6)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isHidden ? "Albatross" : board.lockLine)
        .widgetURL(board.scope.link)
        .containerBackground(.clear, for: .widget)
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            if isHidden {
                Text("Inbox").font(type.name(15)).unredacted()
                Text("Unlock to see what needs you.").font(type.body(13)).unredacted()
            } else if board.status == .items, let lead = board.items.first(where: { $0.phase != .closed }) {
                if board.isStale, let readText = board.readText {
                    Text("As of \(readText)").font(type.body(12)).lineLimit(1)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(lead.row.sender).font(type.name(15)).widgetAccentable()
                        if let account = board.accountNames[lead.row.accountId] { Text(account).font(type.body(12)) }
                    }
                    Text(lead.row.sender).font(type.name(15)).widgetAccentable()
                        .accessibilityLabel(board.spokenName(of: lead.row))
                }
                .lineLimit(1)
                Group {
                    // The due date starts the line, so a long name stays whole.
                    if let due = lead.row.dueText(at: board.date) {
                        Text("\(Text(due).font(type.strong(13))) \(lead.row.title)")
                    } else {
                        Text(lead.row.title)
                    }
                }
                .font(type.body(13))
                .lineLimit(board.isStale ? 1 : 2)
            } else {
                Text(board.lockLine).font(type.name(15))
            }
        }
        .privacySensitive(!isHidden)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(isHidden ? board.scope.link : board.items.first { $0.phase != .closed }?.row.link() ?? board.scope.link)
        .containerBackground(.clear, for: .widget)
    }
}

// MARK: - Parts

private struct PileStep: Hashable {
    let rows: Int
    let detailLines: Int
    var showsHeading = true
}

private struct WidgetHeading: View {
    let board: WidgetInboxBoard
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    /// Without a reply, the pile is new mail, and the heading must say that.
    private var title: String {
        board.scope == .needsReply && !board.hasReplies ? "New in Main" : board.title
    }

    private var number: String? {
        guard board.count > 0 else { return nil }
        switch board.scope {
        case .needsReply: return board.countText
        case .main: return "\(board.countText) unread"
        case .account, .area: return board.count == 1 && !board.more ? "1 reply" : "\(board.countText) replies"
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title).font(type.strong(13)).foregroundStyle(ink.accent).widgetAccentable()
            if board.isStale, let readText = board.readText {
                Text("as of \(readText)").font(type.body(12, relativeTo: .caption)).foregroundStyle(ink.soft)
            } else if let number {
                Text(number).font(type.body(13, relativeTo: .footnote)).foregroundStyle(ink.soft)
                    .contentTransition(.numericText())
            }
            Spacer(minLength: 4)
            if let ask = InboxWidgetSnapshot.askLink {
                Link(destination: ask) { Text("Ask Albatross").font(type.strong(13)).foregroundStyle(ink.accent).padding(.vertical, 6) }
                    .padding(.vertical, -6)
                    // A long account name gets shorter first.
                    .layoutPriority(1)
            }
        }
        .lineLimit(1)
        .accessibilityElement(children: .contain)
    }
}

/// The only letter of the small widget. The line above the name says why this
/// letter is the first one.
private struct SmallLetter: View {
    let item: WidgetInboxBoard.Item
    let board: WidgetInboxBoard
    let lines: Int
    var showsReason = true
    var showsButton = true
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type
    @Environment(\.dynamicTypeSize) private var textSize

    private var isClosed: Bool { item.phase == .closed }
    /// The result of a press, and the time of old rows, always stay.
    private var hidesReason: Bool { !showsReason && item.phase == .open && !board.isStale }

    /// VoiceOver says the parts that have no room.
    private var spokenName: String {
        var parts = [board.spokenName(of: item.row)]
        if hidesReason, let due = item.row.dueText(at: board.date) { parts.append(due) }
        if lines == 0 { parts.append(item.row.title) }
        return parts.joined(separator: ". ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !hidesReason {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) { reason; Spacer(minLength: 4); place }
                    // The account says more than the second half of "New in Main".
                    if item.phase == .open, item.row.group == .new, item.row.dueText(at: board.date) == nil {
                        HStack(alignment: .firstTextBaseline, spacing: 4) { heading("New"); Spacer(minLength: 4); place }
                    }
                    reason
                }
                .lineLimit(1)
            }
            Spacer(minLength: 0)
            // Large text gets smaller before the family name is cut.
            Text(item.row.sender).font(type.name(18)).lineLimit(1).shrinksToWidth(textSize > .large ? 0.7 : 1)
                .privacySensitive()
                .accessibilityLabel(spokenName)
            if lines > 0 {
                Text(item.row.title).font(type.body(14)).lineLimit(lines).padding(.top, 2).privacySensitive()
            }
            if showsButton || isClosed {
                Group {
                    if isClosed { UndoButton(rowID: item.id, fills: true) } else { CloseButton(item: item, scope: board.scope, fills: true) }
                }
                .padding(.top, lines == 2 ? 7 : 5)
            }
        }
        .foregroundStyle(isClosed ? ink.soft : ink.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var reason: some View {
        if isClosed {
            heading(item.closedWord)
        } else if item.note != nil || item.row.dueText(at: board.date) != nil {
            WhenLine(item: item, board: board)
        } else if item.row.group == .new {
            heading("New in \(board.newMailPlace)")
        } else {
            heading(board.title)
        }
    }

    private func heading(_ text: String) -> some View {
        Text(text).font(type.strong(13)).foregroundStyle(ink.accent).widgetAccentable()
    }

    /// The account when there are several, or the place in the pile.
    @ViewBuilder private var place: some View {
        Group {
            if board.isStale, let readText = board.readText {
                Text("as of \(readText)")
            } else if isClosed {
                if board.count > 0 { Text("\(board.countText) left") }
            } else if let name = board.accountNames[item.row.accountId] {
                Text(name)
            } else if board.count > 1, item.row.group == .reply || board.scope == .main {
                Text("1 of \(board.countText)")
            }
        }
        .font(type.body(12, relativeTo: .caption)).foregroundStyle(ink.soft)
    }
}

/// The open top letter and the closed ones below it.
private struct LetterPile: View {
    let board: WidgetInboxBoard
    let step: PileStep
    let isTall: Bool
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    private var rest: ArraySlice<WidgetInboxBoard.Item> { board.items.dropFirst().prefix(step.rows) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let lead = board.lead {
                TopLetter(item: lead, board: board, isTall: isTall, detailLines: step.detailLines)
                    .padding(.top, isTall ? 10 : 3)
                    .id(lead.id)
                    .transition(.push(from: .bottom))
            }
            ForEach(rest) { item in
                if isTall, item.id == firstNew {
                    newHeading
                } else {
                    Rectangle().fill(ink.line).frame(height: 1).padding(.vertical, isTall ? 7 : 5)
                }
                PileLetter(item: item, board: board, isTall: isTall)
            }
        }
    }

    /// The first new mail after the replies gets its own heading.
    private var firstNew: String? {
        guard board.lead?.row.group == .reply else { return nil }
        return board.items.dropFirst().first { $0.row.group == .new }?.id
    }

    private var newHeading: some View {
        Text("New in \(board.newMailPlace)").font(type.heading(15)).foregroundStyle(ink.soft)
            .padding(.top, 12)
            .padding(.bottom, 4)
    }
}

private struct TopLetter: View {
    let item: WidgetInboxBoard.Item
    let board: WidgetInboxBoard
    let isTall: Bool
    let detailLines: Int
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    var body: some View {
        if item.phase == .closed {
            HStack(alignment: .center, spacing: 10) {
                ClosedLine(item: item, lines: 2)
                Spacer(minLength: 4)
                UndoButton(rowID: item.id)
            }
            .frame(minHeight: isTall ? 84 : 72)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                LetterLink(item.row.link()) {
                    VStack(alignment: .leading, spacing: isTall ? 3 : 1) {
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text(item.row.sender).font(type.name(isTall ? 21 : 18))
                            AccountName(row: item.row, board: board)
                            Spacer(minLength: 0)
                        }
                        .lineLimit(1)
                        Text(item.row.title).font(type.body(isTall ? 16 : 15)).lineLimit(isTall ? 2 : 1)
                        if detailLines > 0, let detail = item.row.detail {
                            Text(detail).font(type.body(14)).foregroundStyle(ink.soft).lineLimit(detailLines)
                        }
                    }
                }
                .privacySensitive()
                HStack(alignment: .center, spacing: 7) {
                    WhenLine(item: item, board: board).lineLimit(1).shrinksToWidth(0.6)
                        .layoutPriority(1)
                    Spacer(minLength: 0)
                    if item.row.group == .reply, let reply = item.row.link(reply: true) {
                        Link(destination: reply) { WidgetButtonLabel("Reply", isMain: true) }
                            .accessibilityLabel("Reply to \(item.row.sender)")
                    }
                    CloseButton(item: item, scope: board.scope)
                }
                .padding(.top, isTall ? 8 : 3)
            }
        }
    }
}

private struct PileLetter: View {
    let item: WidgetInboxBoard.Item
    let board: WidgetInboxBoard
    let isTall: Bool
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    var body: some View {
        if item.phase == .closed {
            HStack(spacing: 8) {
                ClosedLine(item: item, lines: 1)
                Spacer(minLength: 4)
                UndoButton(rowID: item.id)
            }
            .frame(minHeight: isTall ? 36 : 20)
        } else if isTall {
            HStack(alignment: .center, spacing: 8) {
                LetterLink(item.row.link()) {
                    VStack(alignment: .leading, spacing: 1) {
                        // The due date stays when the account does not fit.
                        ViewThatFits(in: .horizontal) {
                            nameLine(withAccount: true)
                            nameLine(withAccount: false)
                        }
                        Text(item.row.title).font(type.body(14)).foregroundStyle(ink.soft)
                    }
                    .lineLimit(1)
                }
                .privacySensitive()
                CloseButton(item: item, scope: board.scope)
            }
        } else {
            LetterLink(item.row.link()) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(item.row.sender).font(type.name(14)).layoutPriority(1)
                        .accessibilityLabel(showsAccount ? item.row.sender : board.spokenName(of: item.row))
                    Text(item.row.title).font(type.body(14)).foregroundStyle(ink.soft)
                    Spacer(minLength: 4)
                    Group {
                        // One word group fits here: the due date, or the account, or the age.
                        if showsAccount {
                            AccountName(row: item.row, board: board)
                        } else {
                            WhenLine(item: item, board: board)
                        }
                    }
                    .layoutPriority(2)
                }
                .lineLimit(1)
            }
            .privacySensitive()
        }
    }

    private var showsAccount: Bool {
        item.phase == .open && item.row.dueText(at: board.date) == nil && board.accountNames[item.row.accountId] != nil
    }

    private func nameLine(withAccount: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(item.row.sender).font(type.name(15))
                .accessibilityLabel(withAccount ? item.row.sender : board.spokenName(of: item.row))
            if withAccount { AccountName(row: item.row, board: board) }
            WhenLine(item: item, board: board, showsAge: false).layoutPriority(1)
        }
    }
}

/// "Due 11 AM" in the accent. Without a due date, the age of the mail.
private struct WhenLine: View {
    let item: WidgetInboxBoard.Item
    let board: WidgetInboxBoard
    var showsAge = true
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    var body: some View {
        if let note = item.note {
            Text(note).font(type.strong(13)).foregroundStyle(ink.late)
        } else if let due = item.row.dueText(at: board.date) {
            Text(due).font(type.strong(13)).widgetAccentable()
                .foregroundStyle(item.row.isLate(at: board.date) ? ink.late : ink.accent)
        } else if showsAge {
            Text(item.row.sentText(at: board.date)).font(type.body(13, relativeTo: .footnote)).foregroundStyle(ink.soft)
        }
    }
}

private struct AccountName: View {
    let row: WidgetInboxRow
    let board: WidgetInboxBoard
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    var body: some View {
        if let name = board.accountNames[row.accountId] {
            Text(name).font(type.body(12, relativeTo: .caption)).foregroundStyle(ink.soft)
                .accessibilityLabel("in \(name)")
        }
    }
}

private struct ClosedLine: View {
    let item: WidgetInboxBoard.Item
    let lines: Int
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type

    var body: some View {
        Text("\(Text(item.closedWord).font(type.strong(13))) \(Text(item.row.sender).font(type.name(15)))")
            .font(type.body(14))
            .foregroundStyle(ink.soft)
            .lineLimit(lines)
            .privacySensitive()
    }
}

private struct CloseButton: View {
    let item: WidgetInboxBoard.Item
    let scope: WidgetInboxScope
    var fills = false

    var body: some View {
        if let action = item.row.action {
            let word = action == .done ? "Done" : "Archive"
            Button(intent: CloseInboxRowIntent(row: item.row, scope: scope)) { WidgetButtonLabel(word, fills: fills) }
                .buttonStyle(.plain)
                .accessibilityLabel("\(word), \(item.row.sender)")
        }
    }
}

private struct UndoButton: View {
    let rowID: String
    var fills = false

    var body: some View {
        Button(intent: UndoInboxRowIntent(rowID: rowID)) { WidgetButtonLabel("Undo", isMain: true, fills: fills) }
            .buttonStyle(.plain)
    }
}

private struct WidgetButtonLabel: View {
    let word: String
    var isMain = false
    var fills = false
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type
    @Environment(\.widgetRenderingMode) private var rendering

    init(_ word: String, isMain: Bool = false, fills: Bool = false) {
        self.word = word
        self.isMain = isMain
        self.fills = fills
    }

    /// The tinted Home Screen draws each color as one tone, so a filled button would hide its word.
    private var isFilled: Bool { isMain && rendering == .fullColor }

    var body: some View {
        Text(word)
            .font(type.strong(13))
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(isFilled ? ink.onAccent : ink.accent)
            .padding(.horizontal, 13)
            .padding(.vertical, 6)
            .frame(maxWidth: fills ? .infinity : nil)
            .background(isFilled ? ink.accent : ink.tint, in: .capsule)
            .contentShape(.capsule)
    }
}

/// One bird and one or two lines, when there is no letter to show.
private struct WidgetNotice: View {
    let title: String
    let text: String?
    let bird: WidgetBird.Pose
    let single: Bool
    @Environment(\.widgetInk) private var ink
    @Environment(\.widgetType) private var type
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        // With large text, the words stay and the bird goes.
        ViewThatFits(in: .vertical) {
            notice(withBird: true, withText: true)
            notice(withBird: false, withText: true)
            notice(withBird: false, withText: false)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func notice(withBird: Bool, withText: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if withBird {
                WidgetBird(pose: bird, ink: ink, dark: scheme == .dark, single: single)
                    .frame(maxWidth: 74, minHeight: 36, maxHeight: 72, alignment: .leading)
                Spacer(minLength: 0)
            }
            Text(title).font(type.name(18)).lineLimit(WidgetInboxBoard.titleLines(title)).shrinksToWidth(0.7)
            if withText, let text {
                Text(text).font(type.body(13)).foregroundStyle(ink.soft).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The part of a letter that opens it. The buttons stay outside.
private struct LetterLink<Label: View>: View {
    let url: URL?
    @ViewBuilder let label: Label

    init(_ url: URL?, @ViewBuilder label: () -> Label) {
        self.url = url
        self.label = label()
    }

    var body: some View {
        if let url {
            Link(destination: url) { wide }.accessibilityElement(children: .combine)
        } else {
            wide
        }
    }

    /// A link centers its lines and is only as wide as its words. Here the lines start
    /// at the left, and the letter fills the row, so each button is at the right edge.
    private var wide: some View {
        label
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension View {
    /// Makes text smaller only when it is too wide. A stack that is almost full offers a
    /// line less height than it needs, and `minimumScaleFactor` alone also follows that.
    fileprivate func shrinksToWidth(_ factor: CGFloat) -> some View {
        minimumScaleFactor(factor).fixedSize(horizontal: false, vertical: true)
    }
}

extension EnvironmentValues {
    @Entry fileprivate var widgetInk = WidgetInk(WidgetPalette(), dark: false)
    @Entry fileprivate var widgetType = WidgetType(WidgetPalette())
}
#endif
