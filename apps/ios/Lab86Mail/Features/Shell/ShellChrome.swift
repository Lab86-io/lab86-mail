import SwiftUI

// Shell pieces shared by the iOS shell (AppShellView) and the Mac shell
// (MacShellView): the root destination switch, the pending-send/undo status
// overlays, the common toolbar, and notification-action consumption. Kept
// platform-neutral so the two shells stay thin presentations over one model.

// What an empty Areas list should say. A failed first load must surface its
// retry rather than hide behind "loading" because `didLoad` never flipped.
enum AreaListState: Equatable {
    case loading
    case failed
    case empty

    nonisolated static func resolve(isLoading: Bool, didLoad: Bool, hasError: Bool) -> AreaListState {
        if isLoading { return .loading }
        if hasError { return .failed }
        return didLoad ? .empty : .loading
    }
}

struct RootDestinationView: View {
    @Environment(AppEnvironment.self) private var environment

    var body: some View {
        switch environment.navigation.selectedTab {
        case .today:
            TodayView()
                .toolbar { ToolbarItem(placement: .secondaryAction) {
                    Button("Agents and decisions") { environment.navigation.selectPrimary(.agents) }
                } }
        case .agents:
            MailAgentsView().id(environment.sessionStore.ownerID)
        case .needsYou:
            NeedsYouView()
        case .tasks:
            if let route = environment.navigation.projectRoute {
                ProjectDetailView(project: route.project)
            } else {
                TasksView()
            }
        case .calendar:
            CalendarView()
        case .work:
            if let route = environment.navigation.areaRoute {
                AreaDetailView(route: route)
            } else {
                WorkView()
                    .toolbar { ToolbarItem(placement: .primaryAction) {
                        Button("Agents", systemImage: "gauge.with.dots.needle.50percent") { environment.navigation.selectPrimary(.agents) }
                    } }
            }
        case .files:
            if let route = environment.navigation.documentRoute {
                switch route.source {
                case .albatross(let documentID):
                    DocumentEditorView(documentID: documentID)
                case .google(let google):
                    GoogleDocumentEditorView(route: google)
                }
            } else {
                FilesView()
            }
        case .mail:
            #if os(macOS)
            MacMailSplitView()
            #else
            MailView()
            #endif
        case .chat:
            if let chat = environment.assistantChat {
                AssistantChatView(model: chat)
            } else {
                // A widget or a link can open Ask first.
                environment.theme.paperColor
                    .ignoresSafeArea()
                    .task { environment.openAskIfNeeded() }
            }
        }
    }
}

// The floating footer: queued sends counting down their undo window, plus the
// undo notice for the last applied operation.
struct ShellStatusOverlay: View {
    @Environment(AppEnvironment.self) private var environment

    var body: some View {
        if !environment.pendingSends.records.isEmpty || environment.store.undoNotice != nil {
            VStack(spacing: 8) {
                ForEach(environment.pendingSends.records) { record in
                    PendingSendToast(record: record)
                }
                if let notice = environment.store.undoNotice {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.uturn.backward.circle")
                            .foregroundStyle(environment.theme.accentColor)
                        Text(notice.summary)
                            .font(.subheadline)
                            .lineLimit(2)
                        Spacer()
                        Button("Undo") {
                            Task { await environment.store.undoLatestOperation() }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(environment.theme.accentColor)
                        #if os(macOS)
                        // Edit > Undo holds the same change (MacUndoBridge).
                        .help("Undo (Command-Z)")
                        #endif
                        Button("Dismiss") {
                            environment.store.dismissUndoNotice()
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                    }
                    .padding(12)
                    .background(.regularMaterial, in: .rect(cornerRadius: 18))
                }
            }
            .frame(maxWidth: 520)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }
}

// The wake nudge host: one glass capsule under the navigation bar, anchored
// top trailing. Both shells apply it; the Mac window uses the same anchor.
struct ShellWakeNudgeModifier: ViewModifier {
    let topInset: CGFloat

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .topTrailing) {
                WakeNudgeOverlay()
                    .padding(.horizontal, 16)
                    .padding(.top, topInset)
            }
    }
}

extension View {
    func shellWakeNudge(topInset: CGFloat = 8) -> some View {
        modifier(ShellWakeNudgeModifier(topInset: topInset))
    }
}

struct PendingSendToast: View {
    @Environment(AppEnvironment.self) private var environment
    let record: PendingSendRecord

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let phase = environment.pendingSends.phase(for: record, at: context.date)
            HStack(spacing: 12) {
                Image(systemName: "paperplane")
                    .foregroundStyle(environment.theme.accentColor)
                VStack(alignment: .leading, spacing: 2) {
                    Text(phase.title)
                        .font(.subheadline.weight(.semibold))
                    Text(record.snapshot.subject.isEmpty ? "Message held by the server" : record.snapshot.subject)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                Button("Undo Send") {
                    Task {
                        guard let prefill = await environment.pendingSends.undo(record) else { return }
                        // A draft born in a conversation returns to that
                        // artifact, not to the global composer.
                        if let storageID = record.snapshot.assistantDraftKey,
                           let key = AssistantDraftKey(storageID: storageID) {
                            await environment.assistantDrafts.syncPendingDelivery(
                                key,
                                ownerID: environment.sessionStore.ownerID,
                                pendingSends: environment.pendingSends
                            )
                            await environment.revealAssistantChat(sessionID: key.sessionID)
                            return
                        }
                        environment.navigation.pendingCompose = prefill
                        environment.navigation.sheet = .compose
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(environment.theme.accentColor)
                .disabled(phase == .sending)
            }
            .padding(12)
            .background(.regularMaterial, in: .rect(cornerRadius: 18))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(Color.primary.opacity(0.1))
            }
        }
        .task(id: record.id) {
            // The server starts the send at the fire time. The toast follows
            // it with backoff until the server settles it, so it never sits
            // on "0s" (K7).
            if await environment.pendingSends.follow(record) {
                await environment.store.refreshMail()
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// Applies a mail notification action (mark read / archive) that a banner wrote
// down while the shell was away. Shared verbatim between the shells.
enum ShellNotificationActions {
    @MainActor
    static func consumePendingMailAction(
        environment: AppEnvironment,
        defaults: UserDefaults = .standard
    ) async {
        guard let action = defaults.string(forKey: "pendingAlbatrossMailNotificationAction"),
              let accountID = defaults.string(forKey: "pendingAlbatrossMailNotificationAccount"),
              let threadID = defaults.string(forKey: "pendingAlbatrossMailNotificationThread") else { return }
        defaults.removeObject(forKey: "pendingAlbatrossMailNotificationAction")
        defaults.removeObject(forKey: "pendingAlbatrossMailNotificationAccount")
        defaults.removeObject(forKey: "pendingAlbatrossMailNotificationThread")
        await environment.store.performMailNotificationAction(
            action: action,
            accountID: accountID,
            threadID: threadID
        )
    }
}

struct ShellToolbarModifier: ViewModifier {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    let includesCompose: Bool

    func body(content: Content) -> some View {
        content
            .toolbar {
                // No button here opens the web copy of the screen you are on.
                // Native screens do their own work; the web sheet is only for
                // surfaces with no native form (see NativeWorkspaceDestination).
                if includesCompose {
                    ToolbarItem(placement: composePlacement) {
                        Button {
                            environment.navigation.sheet = .compose
                        } label: {
                            Label("Compose", systemImage: "square.and.pencil")
                        }
                    }
                    .visibilityPriority(.high)
                }
                #if os(iOS)
                if horizontalSizeClass == .regular {
                    ToolbarOverflowMenu {
                        activityButton
                    }
                }
                // On the phone, Activity is in the menu of Home and in "More
                // tools" of the sidebar. A bell on each page took a place in
                // the bar and said nothing most of the time.
                #else
                ToolbarItem(placement: .primaryAction) {
                    activityButton
                }
                #endif
            }
    }

    private var composePlacement: ToolbarItemPlacement {
        #if os(iOS)
        .topBarPinnedTrailing
        #else
        .primaryAction
        #endif
    }

    private var activityButton: some View {
        Button {
            environment.navigation.sheet = .activity
        } label: {
            Label("Activity", systemImage: activityNeedsAttention ? "bell.badge" : "bell")
        }
        .accessibilityLabel(activityNeedsAttention ? "Activity, decisions waiting" : "Activity")
    }

    private var activityNeedsAttention: Bool { environment.decisionsWait }
}

extension AppEnvironment {
    /// An approval, a suggestion, or a question waits for the user.
    var decisionsWait: Bool {
        ActivityInbox.needsAttention(
            approvals: store.approvals.count,
            suggestions: store.suggestions.count,
            questions: store.pendingQuestions.count
        )
    }

    /// Something on Home waits for a decision.
    var homeNeedsAttention: Bool {
        PlaceSwitchPolicy.homeNeedsAttention(
            approvals: store.approvals.count,
            suggestions: store.suggestions.count,
            questions: store.pendingQuestions.count,
            showsLiveList: needsYou.isEnabled
        )
    }
}

extension View {
    func shellToolbar(includesCompose: Bool = false) -> some View {
        modifier(ShellToolbarModifier(includesCompose: includesCompose))
    }
}
