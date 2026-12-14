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
    static func make(threads: [MailThreadSummary], accounts: Set<String>, fetchedAt: Date) -> Self {
        var seen = Set<URL>()
        var rows: [Row] = []
        for thread in threads.sorted(by: { $0.date > $1.date }) {
            guard thread.unread, accounts.contains(thread.accountID),
                  !thread.id.isEmpty, !thread.accountID.isEmpty else { continue }
            let row = Row(
                accountID: thread.accountID, threadID: thread.id,
                sender: String(thread.senderDisplayName.prefix(80)),
                subject: String(thread.subject.prefix(160)), date: thread.date
            )
            guard let link = row.link, seen.insert(link).inserted else { continue }
            rows.append(row)
            if rows.count == 3 { break }
        }
        return Self(rows: rows, fetchedAt: fetchedAt)
    }
}

@MainActor
enum InboxWidgetBridge {
    static func update(_ snapshot: InboxWidgetSnapshot?, at url: URL? = InboxWidgetSnapshot.containerURL()) {
        guard let url else { return }
        if let snapshot {
            let old = InboxWidgetSnapshot.read(from: url, at: .now)
            if old?.rows == snapshot.rows, let old, abs(old.fetchedAt.timeIntervalSince(snapshot.fetchedAt)) < 900 {
                return
            }
            do { try snapshot.write(to: url) } catch { InboxWidgetSnapshot.remove(at: url) }
        } else {
            InboxWidgetSnapshot.remove(at: url)
        }
        #if os(iOS) && canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: InboxWidgetSnapshot.kind)
        #endif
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
