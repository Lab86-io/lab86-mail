import ActivityKit
import SwiftUI
import WidgetKit

@main
struct AlbatrossWidgets: WidgetBundle {
    var body: some Widget {
        AlbatrossTodayWidget()
        AlbatrossInboxWidget()
        DecisionWidget()
        WorkLiveActivity()
    }
}

private struct InboxEntry: TimelineEntry {
    let date: Date
    let snapshot: InboxWidgetSnapshot?
}

private struct InboxProvider: TimelineProvider {
    func placeholder(in context: Context) -> InboxEntry {
        InboxEntry(date: .now, snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (InboxEntry) -> Void) {
        completion(current())
    }

    private func current() -> InboxEntry {
        let now = Date.now
        return InboxEntry(date: now, snapshot: .read(from: InboxWidgetSnapshot.containerURL(), at: now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<InboxEntry>) -> Void) {
        let entry = current()
        var entries = [entry]
        if let snapshot = entry.snapshot {
            entries.append(InboxEntry(date: snapshot.expiresAt, snapshot: nil))
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

private struct AlbatrossInboxWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: InboxWidgetSnapshot.kind, provider: InboxProvider()) { entry in
            InboxWidgetView(entry: entry)
        }
        .configurationDisplayName("Inbox")
        .description("Your latest unread conversations and a shortcut to ask Albatross.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

private struct InboxWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.dynamicTypeSize) private var typeSize
    let entry: InboxEntry

    private var first: InboxWidgetSnapshot.Row? { entry.snapshot?.rows.first }
    private var emptyText: String {
        entry.snapshot == nil ? "Open Albatross to refresh mail." : "No unread mail in recent threads."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Label("Inbox", systemImage: "tray.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 2)
                if family == .systemMedium, let url = InboxWidgetSnapshot.askLink {
                    Link(destination: url) {
                        Label("Ask Albatross", systemImage: "bubble.left").font(.caption.weight(.medium))
                    }
                }
            }
            if let snapshot = entry.snapshot, let first {
                if family == .systemMedium {
                    ForEach(snapshot.rows.prefix(typeSize.isAccessibilitySize ? 1 : 3), id: \.link) { row in
                        if let link = row.link {
                            Link(destination: link) {
                                HStack(spacing: 6) {
                                    Text(row.sender).fontWeight(.semibold).frame(maxWidth: 100, alignment: .leading)
                                    Text(row.subject).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                                    Text(row.date, style: .time).font(.caption2).foregroundStyle(.secondary)
                                }
                                .font(.subheadline)
                                .lineLimit(1)
                                .frame(maxHeight: .infinity, alignment: .leading)
                                .privacySensitive()
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                } else {
                    Text(first.sender).font(.subheadline.weight(.semibold)).lineLimit(1).privacySensitive()
                    Text(first.subject).font(.footnote).lineLimit(family == .systemSmall ? 3 : 1).privacySensitive()
                }
            } else {
                Text(emptyText).font(.footnote).foregroundStyle(.secondary)
            }
            if family != .accessoryRectangular {
                Spacer(minLength: 0)
                if let snapshot = entry.snapshot {
                    Text("Updated \(snapshot.fetchedAt, style: .relative) ago")
                        .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(family == .systemMedium ? InboxWidgetSnapshot.mailLink : first?.link ?? InboxWidgetSnapshot.mailLink)
        .containerBackground(.fill.tertiary, for: .widget)
    }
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
