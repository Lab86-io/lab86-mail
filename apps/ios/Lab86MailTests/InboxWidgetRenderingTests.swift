#if os(iOS)
import SwiftUI
import UIKit
import WidgetKit
import XCTest
@testable import Lab86Mail

/// Draws the real widget view at the sizes that a 393 point iPhone gives it,
/// from invented mail, and keeps each image. When `EVIDENCE_DIR` is set (CI
/// exports `TEST_RUNNER_EVIDENCE_DIR`), the images are also written as PNG files.
///
/// iOS draws the wallpaper, the tinted Home Screen, and the Lock Screen
/// material itself, so these images show the layout and the words, not those.
@MainActor
final class InboxWidgetRenderingTests: XCTestCase {
    /// Friday, 10:05 in the time zone of the test machine.
    private let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 10, minute: 5))!

    // MARK: - Home Screen

    func testEachHomeScreenSizeShowsTheTopLetter() async throws {
        for scheme in [ColorScheme.light, .dark] {
            try await draw(scheme == .dark ? "inbox-widget-home-dark" : "inbox-widget-home-light", scheme: scheme) {
                VStack(spacing: 20) {
                    HStack(spacing: 22) {
                        tile(board(), .systemSmall)
                        tile(board(closing: ["nadia"]), .systemSmall)
                    }
                    tile(board(), .systemMedium)
                    tile(board(), .systemLarge)
                }
            }
        }
    }

    func testAPressShowsUndoAndARefusalSaysSo() async throws {
        try await draw("inbox-widget-after-a-press") {
            VStack(spacing: 20) {
                HStack(spacing: 22) {
                    tile(board(closing: ["nadia"]), .systemSmall)
                    tile(board(refusing: ["nadia"]), .systemSmall)
                }
                tile(board(closing: ["nadia"]), .systemMedium)
                tile(board(closing: ["priya"], refusing: ["nadia"], waiting: ["owen"]), .systemLarge)
            }
        }
    }

    func testEachStateWithNoLetterSaysWhatToDo() async throws {
        try await draw("inbox-widget-no-letters") {
            VStack(spacing: 20) {
                HStack(spacing: 22) {
                    tile(message(.clear), .systemSmall)
                    tile(message(.signIn), .systemSmall)
                }
                HStack(spacing: 22) {
                    tile(message(.unreachable), .systemSmall)
                    tile(message(.gone), .systemSmall)
                }
                tile(message(.clear), .systemMedium)
                tile(message(.signIn), .systemMedium)
            }
        }
        try await draw("inbox-widget-hidden-and-old") {
            VStack(spacing: 20) {
                HStack(spacing: 22) {
                    tile(board(), .systemSmall).environment(\.redactionReasons, .privacy)
                    tile(board(age: 5 * 3_600), .systemSmall)
                }
                tile(board(), .systemMedium).environment(\.redactionReasons, .privacy)
                tile(board(age: 5 * 3_600), .systemMedium)
                tile(message(.gone), .systemMedium)
            }
        }
    }

    func testEachChoiceHasItsOwnHeading() async throws {
        try await draw("inbox-widget-choices") {
            VStack(spacing: 18) {
                tile(board(scope: .main), .systemMedium)
                tile(board(scope: .account("work")), .systemMedium)
                tile(board(scope: .area("kitchen")), .systemMedium)
                tile(board(only: ["library", "ferry"]), .systemMedium)
            }
        }
    }

    func testLargeTextAndOtherColorsKeepTheLayout() async throws {
        for (name, size) in [("inbox-widget-text-xxxl", DynamicTypeSize.xxxLarge), ("inbox-widget-text-accessibility", .accessibility2)] {
            try await draw(name) {
                VStack(spacing: 20) {
                    HStack(spacing: 22) {
                        tile(board(), .systemSmall)
                        tile(message(.signIn), .systemSmall)
                    }
                    tile(board(), .systemMedium)
                    tile(board(), .systemLarge)
                }
                .dynamicTypeSize(size)
            }
        }
        var blue = WidgetPalette()
        blue.accentHue = 262
        blue.accentChroma = 0.13
        blue.paperHue = 250
        blue.display = "sans"
        try await draw("inbox-widget-other-palette") {
            VStack(spacing: 20) {
                HStack(spacing: 22) {
                    tile(board(palette: blue), .systemSmall)
                    tile(message(.clear, palette: blue), .systemSmall)
                }
                tile(board(palette: blue), .systemMedium)
                tile(board(palette: blue), .systemLarge)
            }
        }
    }

    /// The content stays inside the tile, so iOS does not cut a button.
    func testEachSizeFitsItsTile() {
        let states: [(String, WidgetInboxBoard)] = [
            ("letters", board()), ("closed", board(closing: ["nadia"])), ("refused", board(refusing: ["nadia"])),
            ("clear", message(.clear)), ("sign in", message(.signIn)), ("gone", message(.gone)), ("offline", message(.unreachable)),
            ("waiting", board(waiting: ["nadia"])), ("old", board(age: 30 * 3_600)),
        ]
        for (family, size) in Self.sizes {
            for text in [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5] {
                for (name, board) in states {
                    let room = CGSize(width: size.width - 32, height: size.height - 32)
                    let host = UIHostingController(rootView: InboxWidgetView(board: board, family: family).dynamicTypeSize(text))
                    let needed = host.sizeThatFits(in: room)
                    XCTAssertLessThanOrEqual(needed.height, room.height + 0.5, "\(family) \(name) at \(text)")
                    XCTAssertLessThanOrEqual(needed.width, room.width + 0.5, "\(family) \(name) at \(text)")
                }
            }
        }
    }

    // MARK: - Lock Screen

    func testTheLockScreenSizes() async throws {
        let rows: [(String, WidgetInboxBoard, Bool)] = [
            ("Letters", board(), false), ("One reply", board(only: ["owen"]), false),
            ("Only new mail", board(only: ["library"]), false), ("Old rows", board(age: 30 * 3_600), false), ("Nothing", message(.clear), false),
            ("No token", message(.signIn), false), ("Content hidden", board(), true),
        ]
        try await draw("inbox-widget-lock-screen", scheme: .dark, wall: Color(white: 0.2)) {
            VStack(alignment: .leading, spacing: 16) {
                ForEach(rows.indices, id: \.self) { index in
                    let (name, board, hidden) = rows[index]
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text(name).font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            InboxWidgetView(board: board, family: .accessoryInline).font(.subheadline)
                        }
                        HStack(spacing: 14) {
                            InboxWidgetView(board: board, family: .accessoryRectangular).frame(width: 160, height: 72)
                            InboxWidgetView(board: board, family: .accessoryCircular).frame(width: 72, height: 72)
                        }
                    }
                    .environment(\.redactionReasons, hidden ? .privacy : [])
                }
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 28)
        }
    }

    // MARK: - The step in the app

    func testTheAddStepShowsTheRealWidget() async throws {
        let theme = try makeTheme()
        try await draw("inbox-widget-add-home", wall: nil) { AddInboxWidgetSteps(theme: theme, place: .home) }
        try await draw("inbox-widget-add-lock", wall: nil) { AddInboxWidgetSteps(theme: theme, place: .lock) }
        try await draw("inbox-widget-add-dark", scheme: .dark, wall: nil) { AddInboxWidgetSteps(theme: theme, place: .home) }
        let key = "inboxWidgetStepClosed"
        let saved = UserDefaults.standard.object(forKey: key)
        UserDefaults.standard.removeObject(forKey: key)
        defer { UserDefaults.standard.set(saved, forKey: key) }
        // Home has the card in the margin of the page, on the paper.
        try await draw("inbox-widget-add-invitation", wall: theme.paperColor) {
            AddInboxWidgetView(theme: theme)
                .padding(.horizontal, TodayLiveMasthead.pageMargin)
                .padding(.top, 20)
                .frame(maxHeight: .infinity, alignment: .top)
        }
    }

    // MARK: - Invented mail

    private func board(
        only: Set<String>? = nil, scope: WidgetInboxScope = .needsReply, closing: Set<String> = [], refusing: Set<String> = [],
        waiting: Set<String> = [], age: TimeInterval = 0, palette: WidgetPalette = WidgetPalette()
    ) -> WidgetInboxBoard {
        var rows = letters
        if let only { rows = rows.filter { only.contains($0.threadId) } }
        switch scope {
        case .main: rows = rows.filter { $0.group == .new }
        case .account(let id): rows = rows.filter { $0.accountId == id }
        case .area: rows = rows.filter { ["nadia", "ferry"].contains($0.threadId) }
        case .needsReply: break
        }
        let page = WidgetInboxPage(
            version: 1, scope: scope.key, available: true, generatedAt: now.addingTimeInterval(-age).timeIntervalSince1970 * 1000,
            count: scope == .main ? 14 : rows.count { $0.group == .reply }, more: false, rows: rows,
            accounts: [.init(id: "work", name: "Studio"), .init(id: "home", name: "Personal")], areas: [.init(id: "kitchen", name: "Kitchen")]
        )
        let closes = rows.compactMap { row -> WidgetInboxClose? in
            guard closing.union(refusing).union(waiting).contains(row.threadId) else { return nil }
            var close = WidgetInboxClose(row: row, scope: scope, startedAt: waiting.contains(row.threadId) ? now.addingTimeInterval(-60) : now)
            if refusing.contains(row.threadId) { close.state = .refused }
            return close
        }
        return WidgetInboxBoard.boards(page: page, scope: scope, closes: closes, palette: palette, now: now)[0]
    }

    private func message(_ status: WidgetInboxBoard.Status, palette: WidgetPalette = WidgetPalette()) -> WidgetInboxBoard {
        var board = WidgetInboxBoard.message(status, scope: .needsReply, palette: palette, date: now)
        if status == .clear { board.readAt = now }
        return board
    }

    private var letters: [WidgetInboxRow] {
        func letter(
            _ id: String, _ sender: String, _ title: String, detail: String? = nil, account: String = "work",
            group: WidgetInboxRow.Group = .reply, hoursAgo: Double, due: WidgetInboxRow.Due? = nil, dueInHours: Double? = nil
        ) -> WidgetInboxRow {
            WidgetInboxRow(
                id: "\(account):\(id)", accountId: account, threadId: id, group: group, sender: sender, title: title, detail: detail,
                date: now.addingTimeInterval(-hoursAgo * 3_600).timeIntervalSince1970 * 1000, unread: group == .new, due: due,
                dueAt: dueInHours.map { now.addingTimeInterval($0 * 3_600).timeIntervalSince1970 * 1000 },
                action: group == .reply ? .done : .archive, obligationId: group == .reply ? id : nil
            )
        }
        return [
            letter("nadia", "Nadia Fields", "Confirm the tile delivery for Friday morning",
                   detail: "The fitter needs a yes before noon to keep the slot.", hoursAgo: 1, due: .today, dueInHours: 1.916_67),
            letter("owen", "Owen Marsh", "Pick a time for the walkthrough", account: "home", hoursAgo: 3, dueInHours: 26),
            letter("priya", "Priya Raman", "Which photo goes on the cover?", hoursAgo: 20),
            letter("bea", "Beatriz Lindqvist-Okonkwo", "Send the signed lease back to the building office", account: "home", hoursAgo: 52),
            letter("library", "Harbor Library", "Your two holds are ready", account: "home", group: .new, hoursAgo: 0.4),
            letter("ferry", "Tomas Reyes", "Photos from the ferry", group: .new, hoursAgo: 2),
        ]
    }

    // MARK: - Drawing

    private static let sizes: [(WidgetFamily, CGSize)] = [
        (.systemSmall, CGSize(width: 158, height: 158)), (.systemMedium, CGSize(width: 338, height: 158)),
        (.systemLarge, CGSize(width: 338, height: 354)),
    ]

    /// One widget on the Home Screen: the paper, the margin, and the corner of iOS.
    private func tile(_ board: WidgetInboxBoard, _ family: WidgetFamily) -> some View {
        Tile(board: board, family: family, size: Self.sizes.first { $0.0 == family }?.1 ?? .zero)
    }

    private struct Tile: View {
        let board: WidgetInboxBoard
        let family: WidgetFamily
        let size: CGSize
        @Environment(\.colorScheme) private var scheme

        var body: some View {
            InboxWidgetView(board: board, family: family)
                .padding(16)
                .frame(width: size.width, height: size.height)
                .background(WidgetInk(board.palette, dark: scheme == .dark).paper)
                .clipShape(.rect(cornerRadius: 24, style: .continuous))
        }
    }

    private func makeTheme() throws -> ThemeStore {
        let suite = "InboxWidgetRenderingTests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: suite) }
        return ThemeStore(defaults: defaults)
    }

    private func draw(
        _ name: String, scheme: ColorScheme = .light, wall: Color? = Color(red: 0.62, green: 0.68, blue: 0.70),
        @ViewBuilder content: () -> some View
    ) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.windowLevel = .normal + 1
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        let appeared = expectation(description: "Rendered: \(name)")
        let inner = content()
        let controller = UIHostingController(rootView: ZStack {
            if let wall { (scheme == .dark ? Color(white: 0.24) : wall).ignoresSafeArea() }
            inner
        }
        .environment(\.locale, Locale(identifier: "en_US"))
        .environment(\.colorScheme, scheme)
        .onAppear { appeared.fulfill() })
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        await fulfillment(of: [appeared], timeout: 5)
        try await Task.sleep(for: .milliseconds(350))
        controller.view.layoutIfNeeded()

        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            XCTAssertTrue(window.drawHierarchy(in: window.bounds, afterScreenUpdates: true), "The window must render")
        }
        if let pixels = image.cgImage?.dataProvider?.data as Data? {
            XCTAssertGreaterThan(Set(pixels).count, 16, "A blank image is not evidence")
        } else {
            XCTFail("Missing image pixels")
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let path = ProcessInfo.processInfo.environment["EVIDENCE_DIR"], !path.isEmpty else { return }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try XCTUnwrap(image.pngData()).write(to: folder.appending(path: "\(name).png"))
    }
}
#endif
