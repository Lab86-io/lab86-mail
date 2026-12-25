import Foundation
#if os(iOS) && canImport(WidgetKit)
import WidgetKit
#endif

/// The app side of the Today widget: it writes the latest summary to the
/// shared App Group and asks WidgetKit to reload. Signing out removes the
/// file, so the widget never shows the last account's day.
@MainActor
enum TodayWidgetBridge {
    static func publish(_ snapshot: TodayWidgetSnapshot, to url: URL? = TodayWidgetSnapshot.containerURL()) {
        guard let url else { return }
        do {
            try snapshot.write(to: url)
            reload()
        } catch {
            // The widget keeps its last good snapshot.
        }
    }

    static func clear(at url: URL? = TodayWidgetSnapshot.containerURL()) {
        TodayWidgetSnapshot.remove(at: url)
        reload()
    }

    static func reload() {
        #if os(iOS) && canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: TodayWidgetSnapshot.widgetKind)
        #endif
    }
}

extension InboxWidgetSnapshot {
    /// Enough rows for a large widget.
    static let maxRows = 8

    /// The app's own unread mail, for a widget that has no token yet. Noise and
    /// one-time codes stay out. `hidden` names the conversations that the app
    /// archived or deleted a moment ago.
    static func make(
        threads: [MailThreadSummary], accounts: Set<String>, fetchedAt: Date, hidden: Set<String> = []
    ) -> Self {
        var seen = Set<URL>()
        var rows: [Row] = []
        for thread in threads.sorted(by: { $0.date > $1.date }) {
            guard thread.unread, accounts.contains(thread.accountID),
                  !thread.id.isEmpty, !thread.accountID.isEmpty,
                  !["noise", "codes"].contains(thread.category ?? ""),
                  thread.secondaryCategories?.contains("codes") != true,
                  !OneTimeCodeText.hasCode(thread.senderDisplayName, thread.subject, thread.snippet) else { continue }
            let row = Row(
                accountID: thread.accountID, threadID: thread.id,
                sender: String(thread.senderDisplayName.prefix(80)),
                subject: String(thread.subject.prefix(160)), date: thread.date
            )
            guard let link = row.link, seen.insert(link).inserted else { continue }
            rows.append(row)
            if rows.count == maxRows { break }
        }
        return Self(rows: rows, fetchedAt: fetchedAt, hidden: hidden.isEmpty ? nil : hidden.sorted().suffix(200))
    }
}

/// The app side of the Inbox widget: it writes the newest unread mail and the
/// palette, and asks WidgetKit to draw again when something changed.
@MainActor
enum InboxWidgetBridge {
    /// A push can come many times in a minute, and iOS counts each reload.
    static let pushInterval: TimeInterval = 4 * 60
    private static var lastPushReload = Date.distantPast

    static func update(
        _ snapshot: InboxWidgetSnapshot?, at url: URL? = InboxWidgetSnapshot.containerURL(),
        files: WidgetInboxFiles = .shared, palette: WidgetPalette? = nil
    ) {
        guard let url else { return }
        let repainted = files.save(palette ?? WidgetPalette(ThemeStore()))
        if let snapshot {
            let old = InboxWidgetSnapshot.read(from: url, at: .now)
            if !repainted, old?.rows == snapshot.rows, old?.hidden == snapshot.hidden,
               let old, abs(old.fetchedAt.timeIntervalSince(snapshot.fetchedAt)) < 900 {
                return
            }
            do { try snapshot.write(to: url) } catch { InboxWidgetSnapshot.remove(at: url) }
        } else {
            InboxWidgetSnapshot.remove(at: url)
        }
        reload()
    }

    /// The app shows no mail after a sign-out, and also after the sign-in
    /// service refuses the session. The widget follows it in both cases. A
    /// phone with no network keeps its session, and so its widget.
    static func ends(_ state: SessionStore.State) -> Bool {
        switch state {
        case .signedOut, .failed: true
        case .loading, .activating, .validating, .ready: false
        }
    }

    /// Each way that a session ends: no row, no token, and no name stays.
    static func signedOut() {
        update(nil)
        WidgetSignIn.shared.clear()
    }

    /// A push woke the app, also when no screen is open. The widget reads the
    /// server itself, so it needs only the signal. True when it was sent. A
    /// push for a sign-in code or for another part of the app does not count.
    @discardableResult
    static func woke(by payload: RemoteWakePayload, at now: Date = .now) -> Bool {
        let plan = RemoteRefreshPlan.make(payload)
        guard !payload.codeAvailable, plan.isUnspecific || plan.domains.contains(.mail),
              now.timeIntervalSince(lastPushReload) >= pushInterval else { return false }
        lastPushReload = now
        reload()
        return true
    }

    static func reload() {
        #if os(iOS) && canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: InboxWidgetSnapshot.kind)
        #endif
    }
}

extension WidgetPalette {
    @MainActor
    init(_ theme: ThemeStore) {
        self.init(
            accentHue: theme.accentHue, accentChroma: theme.accentChroma,
            billHue: theme.accent2Hue, billChroma: theme.accent2Chroma,
            paperHue: theme.paperHue, tint: theme.surfaceTint, depth: theme.depthSpread,
            display: theme.displayType.rawValue
        )
    }
}


#if os(iOS)
import ActivityKit

extension MailAgentDesk {
    var pulse: WorkPulse {
        let states = Set((recentWork ?? []).map(\.status))
        return WorkPulse(needsReview: items.contains(where: { $0.needsReview }),
                         isWorking: !states.isDisjoint(with: ["Working", "Queued"]),
                         hasResult: !states.isDisjoint(with: ["Ready for you", "Needs retry"]))
    }
}

@MainActor enum WorkWidgetBridge {
    static func start(_ pulse: WorkPulse) throws {
        guard Activity<WorkActivity>.activities.isEmpty else { return }
        _ = try Activity.request(attributes: WorkActivity(),
                                 content: ActivityContent(state: pulse, staleDate: .now.addingTimeInterval(900)),
                                 pushType: nil)
    }

    static func update(_ desk: MailAgentDesk) async {
        let value = TimedWorkPulse(state: desk.pulse, date: .now)
        if let url = WorkPulse.file {
            let old = TimedWorkPulse.read()
            if old?.state != value.state || (old?.date.timeIntervalSinceNow ?? 0) < -600 {
                do {
                    try JSONEncoder().encode(value).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                } catch { try? FileManager.default.removeItem(at: url) }
                WidgetCenter.shared.reloadTimelines(ofKind: WorkPulse.kind)
            }
        }
        let content = ActivityContent(state: value.state, staleDate: Date.now.addingTimeInterval(900))
        for activity in Activity<WorkActivity>.activities {
            if value.state.isWorking { await activity.update(content) }
            else { await activity.end(content, dismissalPolicy: .after(Date.now.addingTimeInterval(300))) }
        }
    }

    static func clear() {
        if let url = WorkPulse.file { try? FileManager.default.removeItem(at: url) }
        WidgetCenter.shared.reloadTimelines(ofKind: WorkPulse.kind)
        // Capture only IDs across the task boundary. A later sign-in may start a new activity.
        let ids = Set(Activity<WorkActivity>.activities.map(\.id))
        guard !ids.isEmpty else { return }
        Task {
            for activity in Activity<WorkActivity>.activities where ids.contains(activity.id) {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
#endif
