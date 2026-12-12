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
