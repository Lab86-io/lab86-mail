import SwiftUI

// Which source-list row reads as selected, and what a row asks the mail
// list for. Pure, so the rules are testable.
enum MacSourceSelection {
    // A primary row is selected while its tab is up. An open Area belongs to
    // its own row, an open Albatross belongs to its row in the Albatrosses
    // section, and a label view or the Snoozed mailbox belongs to its row.
    static func isPrimarySelected(
        _ destination: PrimaryTab,
        selectedTab: PrimaryTab,
        areaID: String?,
        mailLabelID: String?,
        mailbox: MailboxScope = .inbox,
        workOpen: Bool = false
    ) -> Bool {
        guard selectedTab == destination else { return false }
        switch destination {
        case .work: return areaID == nil && !workOpen
        case .mail: return mailLabelID == nil && mailbox != .snoozed
        default: return true
        }
    }

    /// The shell's Create button. Inbox puts the same menu in the toolbar.
    static func showsCreate(_ selectedTab: PrimaryTab) -> Bool {
        selectedTab != .mail
    }

    static func isLabelSelected(_ labelID: String, selectedTab: PrimaryTab, mailLabelID: String?) -> Bool {
        selectedTab == .mail && mailLabelID == labelID
    }

    static func isSnoozedSelected(selectedTab: PrimaryTab, mailbox: MailboxScope) -> Bool {
        selectedTab == .mail && mailbox == .snoozed
    }

    // Where the detail goes when the Files switch changes (round 2, FEATURES
    // item 17). Nil keeps the current destination. Only the Files list gives
    // way when its row leaves; an open document stays, as a link to one does.
    static func destination(afterFilesShown showsFiles: Bool, selectedTab: PrimaryTab, documentOpen: Bool) -> PrimaryTab? {
        guard !showsFiles, selectedTab == .files, !documentOpen else { return nil }
        return .today
    }

    // The Mail row goes back to Main from a label view or the Snoozed
    // mailbox. Other rows ask the mail list for nothing.
    static func mailCategory(
        forPrimary destination: PrimaryTab,
        mailLabelID: String?,
        mailbox: MailboxScope = .inbox
    ) -> String? {
        destination == .mail && (mailLabelID != nil || mailbox == .snoozed) ? MailCategoryScope.main.rawValue : nil
    }

    // A label row opens Mail on that label (NAT-4).
    static func mailCategory(forLabel label: MailLabelSummary) -> String {
        label.rawCategory
    }

    /// The rows under More: Calendar, Files, Work, Needs you, Agents. Files
    /// and Needs you show only while their switch is on.
    static func moreRows(showsFiles: Bool, showsNeedsYou: Bool) -> [PrimaryTab] {
        PrimaryTab.shortcuts(showsFiles: showsFiles) + PrimaryTab.tools(showsNeedsYou: showsNeedsYou)
    }

    /// The Ask row says "Open" while the chat is on screen, in the corner or
    /// in its own window.
    static func isAskOpen(place: MacChatPlace, windowOpen: Bool) -> Bool {
        place == .panel || windowOpen
    }
}

// The Mac sidebar. The three places come first: Home, Inbox, Ask. Everything
// that is one step away stands below them in three sections that fold, with
// quiet glyphs: More, Mail labels, and Your areas.
struct MacSourceList: View {
    @Environment(AppEnvironment.self) private var environment
    @AppStorage("macSidebarMoreExpanded") private var showsMore = true
    @AppStorage("macSidebarLabelsExpanded") private var showsLabels = true
    @AppStorage("macSidebarAreasExpanded") private var showsAreas = true
    @State private var showsNewArea = false
    @State private var newAreaName = ""
    @State private var isCreatingArea = false

    private var needsYouNowCount: Int { environment.needsYou.nowCount() }
    private var labels: [MailLabelSummary] { environment.store.mailLabels }
    private var areas: [AreaSummary] { environment.store.areas }

    var body: some View {
        List {
            Section {
                searchRow
            }
            Section {
                ForEach(PrimaryTab.sourceList) { destination in
                    placeRow(destination, isMain: true)
                }
            }
            Section("More", isExpanded: $showsMore) {
                // Files shows only while Settings, Advanced turns it on
                // (round 2). Needs you shows only while the snapshot says the
                // feature is on (phase 5).
                ForEach(MacSourceSelection.moreRows(
                    showsFiles: environment.trust.showsFiles,
                    showsNeedsYou: environment.needsYou.isEnabled
                )) { destination in
                    if destination == .work {
                        MacThreadRows { placeRow(.work) }
                    } else {
                        placeRow(destination)
                    }
                }
            }
            .listItemTint(.monochrome)
            // Snoozed mail is archived until its time, so no other view shows
            // it. Mail that a label-move rule files leaves Main, so the label
            // view must be reachable from here (NAT-4).
            Section("Mail labels", isExpanded: $showsLabels) {
                snoozedRow
                ForEach(labels) { label in
                    labelRow(label)
                }
            }
            .listItemTint(.monochrome)
            Section("Your areas", isExpanded: $showsAreas) {
                if areas.isEmpty {
                    areaState
                } else {
                    ForEach(areas) { area in
                        areaRow(area)
                    }
                }
                newAreaRow
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) { settingsRow }
        .navigationTitle("Albatross")
    }

    private var settingsRow: some View {
        VStack(spacing: 0) {
            Divider()
            Button {
                environment.navigation.sheet = .settings
            } label: {
                Label("Settings", systemImage: "gearshape")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .hoverHighlight(cornerRadius: MacCorner.control, inset: 8)
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
            .help("Settings (Command-Comma)")
            .accessibilityHint("Opens account and app settings")
        }
        // The rows of the list scroll below this foot. Without a ground, the
        // last row shows through the line and the word.
        .background(.bar)
    }

    private var searchRow: some View {
        Button {
            environment.navigation.requestMailSearch()
            NotificationCenter.default.post(name: .albatrossFocusMailSearch, object: nil)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                Text("Search mail")
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Text("⌘F")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .background(environment.theme.paperColor.opacity(0.72), in: RoundedRectangle(cornerRadius: MacCorner.control, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: MacCorner.control, style: .continuous)
                    .strokeBorder(environment.theme.hairlineColor, lineWidth: 1)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help("Search mail (Command-F)")
        .accessibilityLabel("Search mail")
        .accessibilityHint("Opens Inbox and places keyboard focus in search. Shortcut: Command-F.")
        .accessibilityIdentifier("mac-search-mail")
    }

    // MARK: - The places

    private func placeRow(_ destination: PrimaryTab, isMain: Bool = false) -> some View {
        let navigation = environment.navigation
        let asks = destination == .chat
        let chatOnScreen = asks && MacSourceSelection.isAskOpen(
            place: MacChatPlace.current(environment),
            windowOpen: MacRequests.shared.chatWindowOpen
        )
        // Ask opens over the current place, so it never takes the selection
        // from it. One row is selected at a time.
        let selected = !asks && MacSourceSelection.isPrimarySelected(
            destination,
            selectedTab: navigation.selectedTab,
            areaID: navigation.areaRoute?.areaID,
            mailLabelID: navigation.mailLabelID,
            mailbox: navigation.mailbox,
            workOpen: navigation.workRoute != nil
        )
        return MacSourceRow(selected: selected) {
            open(destination)
        } label: {
            HStack(spacing: 8) {
                Label(destination.title, systemImage: destination.symbol)
                    .fontWeight(selected || chatOnScreen ? .semibold : isMain ? .medium : .regular)
                    .padding(.vertical, isMain ? 3 : 0)
                Spacer(minLength: 0)
                if destination == .agents { MailAgentBadge().id(environment.sessionStore.ownerID) }
                // The Now count beside the Needs you row, as the web rail's
                // bell count and the iOS sidebar show it.
                if destination == .needsYou, needsYouNowCount > 0 {
                    Text("\(needsYouNowCount) now")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .lineLimit(1)
                        .fixedSize()
                }
            }
        }
        .help(asks ? MacChatCopy.askHelp : "")
        .accessibilityValue(chatOnScreen ? "Open" : "")
    }

    private func open(_ destination: PrimaryTab) {
        let navigation = environment.navigation
        guard destination != .chat else {
            // The same rule as Command-K: an open Albatross thread is the
            // conversation, so its composer takes the keyboard.
            if navigation.showsWorkThread {
                MacRequests.shared.requestComposerFocus()
            } else {
                environment.showAssistantChat()
            }
            return
        }
        let category = MacSourceSelection.mailCategory(
            forPrimary: destination,
            mailLabelID: navigation.mailLabelID,
            mailbox: navigation.mailbox
        )
        navigation.selectPrimary(destination)
        if let category {
            navigation.pendingMailCategory = category
        }
    }

    // MARK: - Mail labels

    private var snoozedRow: some View {
        let navigation = environment.navigation
        return MacSourceRow(selected: MacSourceSelection.isSnoozedSelected(
            selectedTab: navigation.selectedTab,
            mailbox: navigation.mailbox
        )) {
            navigation.selectPrimary(.mail)
            navigation.pendingMailbox = .snoozed
        } label: {
            Label(MailboxScope.snoozed.title, systemImage: MailboxScope.snoozed.symbol)
        }
        .accessibilityHint("Shows mail that comes back to the inbox later")
    }

    private func labelRow(_ label: MailLabelSummary) -> some View {
        let navigation = environment.navigation
        return MacSourceRow(selected: MacSourceSelection.isLabelSelected(
            label.id,
            selectedTab: navigation.selectedTab,
            mailLabelID: navigation.mailLabelID
        )) {
            navigation.selectPrimary(.mail)
            navigation.pendingMailCategory = MacSourceSelection.mailCategory(forLabel: label)
        } label: {
            Label(label.name, systemImage: "tag")
                .lineLimit(1)
        }
        .accessibilityLabel("\(label.name) label")
    }

    // MARK: - Areas

    // NAT-9: an Area can be created from the source list, as on the web and
    // the iOS sidebar. Text only, in the secondary color, under the areas.
    private var newAreaRow: some View {
        MacSourceRow(selected: false) {
            newAreaName = ""
            showsNewArea = true
        } label: {
            Text(isCreatingArea ? "Creating area…" : "New Area")
                .foregroundStyle(.secondary)
        }
        .disabled(isCreatingArea)
        .popover(isPresented: $showsNewArea, arrowEdge: .trailing) {
            MacNewAreaPopover(
                name: $newAreaName,
                onCancel: { showsNewArea = false },
                onCreate: createArea
            )
        }
        .accessibilityHint("Names a new area and opens it")
        .accessibilityIdentifier("mac-new-area")
    }

    private func createArea() {
        guard let name = MacNewArea.cleanName(newAreaName) else { return }
        showsNewArea = false
        isCreatingArea = true
        Task {
            defer { isCreatingArea = false }
            // A failure sets the store error, and the shell's alert shows it.
            if let areaID = await environment.store.createArea(name: name) {
                environment.navigation.openArea(id: areaID, name: name)
            }
        }
    }

    /// The name and its mark. The status line is in the tooltip: the row says
    /// only that the area needs attention.
    private func areaRow(_ area: AreaSummary) -> some View {
        let needsAttention = area.overview?.needsAttention == true
        return MacSourceRow(selected: environment.navigation.selectedTab == .work
            && environment.navigation.areaRoute?.areaID == area.id) {
            environment.navigation.openArea(id: area.id, name: area.name)
        } label: {
            HStack(spacing: 8) {
                AreaIdentityMark(
                    name: area.name,
                    seed: area.id,
                    imageURL: area.imageURL,
                    faviconURL: area.faviconURL,
                    size: 20
                )
                Text(area.name)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if needsAttention {
                    Circle()
                        .fill(environment.theme.accent2Color)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
            }
        }
        .help((area.overview?.statusLine ?? area.detail)?.nilIfBlank ?? area.name)
        .accessibilityLabel(area.name)
        .accessibilityValue(needsAttention ? "Needs attention" : "")
    }

    @ViewBuilder private var areaState: some View {
        switch AreaListState.resolve(
            isLoading: environment.store.isLoadingWork,
            didLoad: environment.store.workDidLoad,
            hasError: environment.store.workError != nil
        ) {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Loading areas…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        case .failed:
            Button("Load areas again") {
                Task { await environment.store.refreshWork() }
            }
        case .empty:
            Text("No active areas")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}

/// One row of the source list: the full width is the target, the pointer gets
/// a light fill, and the selected row gets the stronger one.
struct MacSourceRow<RowLabel: View>: View {
    let selected: Bool
    let action: () -> Void
    @ViewBuilder let label: () -> RowLabel
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            label()
                .fontWeight(selected ? .semibold : nil)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .listRowBackground(MacSourceRowFill(selected: selected, hovering: hovering))
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// The fill behind a row of the source list.
struct MacSourceRowFill: View {
    let selected: Bool
    var hovering = false

    var body: some View {
        RoundedRectangle(cornerRadius: MacCorner.control, style: .continuous)
            .fill(Color.primary.opacity(selected ? 0.08 : hovering ? 0.04 : 0))
    }
}
