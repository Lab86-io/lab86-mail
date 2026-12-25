#if os(iOS)
import SwiftUI
import WidgetKit

/// The step in the app that shows the Inbox widget and says how to add it. iOS
/// does not let an app add a widget, so the step shows the real widget and the
/// three things to do. It shows nothing after a widget is on the phone, or
/// after the person closes it.
///
/// Mount: `AddInboxWidgetView(theme: environment.theme)` in a list or a stack.
struct AddInboxWidgetView: View {
    let theme: ThemeStore
    @Environment(\.scenePhase) private var phase
    @AppStorage("inboxWidgetStepClosed") private var isClosed = false
    @State private var isAdded: Bool?
    @State private var showsSteps = false

    var body: some View {
        // SwiftUI runs no task on a view with no content, so one empty line stays.
        VStack(spacing: 0) {
            Color.clear.frame(height: 0)
            if isAdded == false, !isClosed { invitation }
        }
        // The person adds the widget outside the app and then comes back.
        .task(id: phase) { isAdded = await Self.widgetIsAdded() }
        .sheet(isPresented: $showsSteps) { AddInboxWidgetSteps(theme: theme) }
    }

    private var invitation: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Your inbox on the Home Screen").font(theme.widgetStepTitle)
                Text("See who needs a reply, and mark it done, without opening the app.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            HStack(spacing: 10) {
                Button("Add the Inbox widget") { showsSteps = true }
                    .buttonStyle(.borderedProminent)
                Button("Hide this") { isClosed = true }
                    .buttonStyle(.borderless)
            }
            .controlSize(.regular)
            .tint(theme.accentColor)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    /// True when any size of the Inbox widget is on this phone.
    nonisolated static func widgetIsAdded() async -> Bool {
        let added = try? await WidgetCenter.shared.currentConfigurations()
        return added?.contains { $0.kind == InboxWidgetSnapshot.kind } ?? false
    }
}

/// The row in Settings. It stays there, also after "Hide this" and after the
/// widget is on the phone, because a person can want it on another page too.
struct AddInboxWidgetRow: View {
    let theme: ThemeStore
    @State private var showsSteps = false

    var body: some View {
        Button("Add the Inbox widget") { showsSteps = true }
            .sheet(isPresented: $showsSteps) { AddInboxWidgetSteps(theme: theme) }
    }
}

/// The widget as it will look, then the three steps.
struct AddInboxWidgetSteps: View {
    enum Place: String, CaseIterable, Identifiable {
        case home = "Home Screen"
        case lock = "Lock Screen"
        var id: String { rawValue }

        var steps: [String] {
            switch self {
            case .home: [
                "Touch and hold an empty part of the Home Screen.",
                "Choose Edit, then Add Widget, and find Albatross.",
                "Choose Inbox, pick a size, and choose Add Widget.",
            ]
            case .lock: [
                "Touch and hold the Lock Screen, then choose Customize.",
                "Choose the Lock Screen, and touch the space below the time.",
                "Find Albatross and choose an Inbox widget.",
            ]
            }
        }
    }

    let theme: ThemeStore
    @Environment(\.dismiss) private var dismiss
    @State private var place: Place

    init(theme: ThemeStore, place: Place = .home) {
        self.theme = theme
        _place = State(initialValue: place)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    InboxWidgetPreview(place: place, palette: WidgetPalette(theme))
                        .frame(maxWidth: .infinity)
                    Picker("Place", selection: $place) {
                        ForEach(Place.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(Array(place.steps.enumerated()), id: \.offset) { index, step in
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text("\(index + 1)").font(theme.widgetStepTitle).foregroundStyle(theme.accentColor)
                                    .frame(minWidth: 18, alignment: .leading)
                                Text(step).font(.body)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    Text("To show one account or one Area, touch and hold the widget and choose Edit Widget.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                .padding(20)
            }
            .background(theme.paperColor)
            .navigationTitle("Add the Inbox widget")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

/// The real widget view with invented mail, at the size that iOS gives it.
struct InboxWidgetPreview: View {
    let place: AddInboxWidgetSteps.Place
    let palette: WidgetPalette
    @Environment(\.colorScheme) private var scheme

    private var board: WidgetInboxBoard { .sample(palette: palette) }

    var body: some View {
        Group {
            switch place {
            case .home:
                InboxWidgetView(board: board, family: .systemMedium)
                    .padding(16)
                    .frame(maxWidth: 338)
                    .frame(height: 158)
                    .background(WidgetInk(palette, dark: scheme == .dark).paper, in: .rect(cornerRadius: 24, style: .continuous))
                    .shadow(color: .black.opacity(0.12), radius: 14, y: 6)
            case .lock:
                HStack(spacing: 14) {
                    InboxWidgetView(board: board, family: .accessoryCircular).frame(width: 64, height: 64)
                    InboxWidgetView(board: board, family: .accessoryRectangular).frame(width: 172, height: 64)
                }
                .padding(18)
                .frame(maxWidth: 338)
                .background(Color(white: 0.16), in: .rect(cornerRadius: 24, style: .continuous))
                .environment(\.colorScheme, .dark)
            }
        }
        .dynamicTypeSize(.large)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("A picture of the Inbox widget with three letters that need a reply")
    }
}

private extension ThemeStore {
    var widgetStepTitle: Font { WidgetType(WidgetPalette(self)).name(20, relativeTo: .title3) }
}
#endif
