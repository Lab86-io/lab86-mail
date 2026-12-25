import Foundation

extension WidgetInboxBoard {
    /// Invented letters for the widget gallery, the placeholder, and the step in
    /// the app that shows the widget. No real person or company is here.
    static func sample(at now: Date = .now, palette: WidgetPalette? = nil, calendar: Calendar = .current) -> WidgetInboxBoard {
        let day = calendar.startOfDay(for: now)
        let millis = { (date: Date) in date.timeIntervalSince1970 * 1000 }
        let friday = calendar.date(byAdding: .day, value: 2, to: day) ?? now
        let rows = [
            WidgetInboxRow(
                id: "sample-1", accountId: "work", threadId: "sample-1", group: .reply, sender: "Nadia Fields",
                title: "Confirm the tile delivery for Friday morning",
                detail: "The fitter needs your yes today to keep the slot.",
                date: millis(now.addingTimeInterval(-3_000)), unread: true, due: .today, action: .done, obligationId: "sample-1"
            ),
            WidgetInboxRow(
                id: "sample-2", accountId: "home", threadId: "sample-2", group: .reply, sender: "Owen Marsh",
                title: "Pick a time for the walkthrough", date: millis(now.addingTimeInterval(-9_000)),
                due: .soon, dueAt: millis(friday), action: .done, obligationId: "sample-2"
            ),
            WidgetInboxRow(
                id: "sample-3", accountId: "work", threadId: "sample-3", group: .reply, sender: "Priya Raman",
                title: "Which photo goes on the cover?", date: millis(day.addingTimeInterval(-50_000)),
                action: .done, obligationId: "sample-3"
            ),
            WidgetInboxRow(
                id: "sample-4", accountId: "home", threadId: "sample-4", group: .new, sender: "Harbor Library",
                title: "Your two holds are ready", date: millis(now.addingTimeInterval(-1_200)), unread: true, action: .archive
            ),
        ]
        return WidgetInboxBoard(
            date: now, scope: .needsReply, title: "Needs reply", status: .items,
            items: rows.map { Item(row: $0) }, count: 3,
            accountNames: ["work": "Studio", "home": "Personal"], readAt: now, palette: palette ?? WidgetInboxFiles.shared.palette
        )
    }
}
