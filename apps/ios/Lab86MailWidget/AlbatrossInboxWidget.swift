import ActivityKit
import SwiftUI
import WidgetKit

@main
struct AlbatrossWidgets: WidgetBundle {
    var body: some Widget {
        AlbatrossInboxWidget()
        AlbatrossTodayWidget()
        DecisionWidget()
        WorkLiveActivity()
    }
}

private struct InboxEntry: TimelineEntry {
    let board: WidgetInboxBoard
    var date: Date { board.date }
    var relevance: TimelineEntryRelevance? { TimelineEntryRelevance(score: board.relevance) }
}

/// Each timeline reads the server, so the rows are new when the app is closed.
private struct InboxProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> InboxEntry { InboxEntry(board: .sample()) }

    func snapshot(for settings: InboxWidgetSettings, in context: Context) async -> InboxEntry {
        if context.isPreview { return InboxEntry(board: .sample()) }
        if let board = await WidgetInboxService.shared.snapshot(for: settings.scope) { return InboxEntry(board: board) }
        return InboxEntry(board: await WidgetInboxService.shared.plan(for: settings.scope).boards[0])
    }

    func timeline(for settings: InboxWidgetSettings, in context: Context) async -> Timeline<InboxEntry> {
        let plan = await WidgetInboxService.shared.plan(for: settings.scope)
        return Timeline(entries: plan.boards.map(InboxEntry.init), policy: .after(plan.reloadAt))
    }
}

private struct AlbatrossInboxWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: InboxWidgetSnapshot.kind, intent: InboxWidgetSettings.self, provider: InboxProvider()
        ) { entry in
            InboxWidgetEntryView(board: entry.board)
        }
        .configurationDisplayName("Inbox")
        .description("The mail that needs you, with Reply and Done. Choose all mail, one account, or one Area.")
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge,
            .accessoryCircular, .accessoryRectangular, .accessoryInline,
        ])
        // Mail text is not for the screen of a car.
        .disfavoredLocations([.carPlay], for: [.systemSmall])
    }
}

private struct InboxWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let board: WidgetInboxBoard

    var body: some View { InboxWidgetView(board: board, family: family) }
}

private struct DecisionEntry: TimelineEntry {
    let date: Date
    let state: WorkPulse?
}

private struct DecisionProvider: TimelineProvider {
    func placeholder(in context: Context) -> DecisionEntry {
        DecisionEntry(date: .now, state: WorkPulse(needsReview: true, isWorking: false, hasResult: false))
    }
    func getSnapshot(in context: Context, completion: @escaping (DecisionEntry) -> Void) {
        completion(DecisionEntry(date: .now, state: TimedWorkPulse.read()?.state))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<DecisionEntry>) -> Void) {
        let entry = TimedWorkPulse.read()
        var entries = [DecisionEntry(date: .now, state: entry?.state)]
        if let entry { entries.append(DecisionEntry(date: entry.expires, state: nil)) }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

private struct DecisionWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WorkPulse.kind, provider: DecisionProvider()) { entry in
            VStack(alignment: .leading, spacing: 4) {
                Label("Albatross", systemImage: "tray").font(.caption)
                Text(entry.state?.label ?? "Check decisions").font(.headline).privacySensitive()
            }
            .widgetURL(WorkPulse.agents)
            .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Decisions")
        .description("See when your work needs a decision without showing mail on the Lock Screen.")
        .supportedFamilies([.systemSmall, .accessoryRectangular])
    }
}

private struct WorkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkActivity.self) { context in
            HStack {
                Label("Albatross", systemImage: "tray")
                Spacer()
                Text(context.isStale ? "Check status" : context.state.label).fontWeight(.medium)
            }.padding().widgetURL(WorkPulse.agents)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Text("Albatross") }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.isStale ? "Check status" : context.state.label)
                }
            } compactLeading: {
                Image(systemName: "tray")
            } compactTrailing: {
                Text(context.isStale ? "Open" : context.state.needsReview ? "Review" : context.state.isWorking ? "Active" : "Open")
            } minimal: {
                Image(systemName: context.state.needsReview && !context.isStale ? "tray.full" : "tray")
            }
            .widgetURL(WorkPulse.agents)
        }
    }
}
