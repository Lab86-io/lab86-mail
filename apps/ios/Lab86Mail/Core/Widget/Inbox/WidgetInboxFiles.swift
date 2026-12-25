import Foundation

/// The files that the app and the widget share in the App Group. They hold
/// rows, choices, and colors. The token is not here: it is in the Keychain.
struct WidgetInboxFiles: Sendable {
    let folder: URL?

    static let shared = WidgetInboxFiles(
        folder: FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: TodayWidgetSnapshot.appGroup)?
            .appending(path: "inbox-widget", directoryHint: .isDirectory)
    )

    // MARK: Rows

    func page(for scope: WidgetInboxScope) -> WidgetInboxPage? {
        guard let page: WidgetInboxPage = read(pageName(scope)), page.version == WidgetInboxPage.version else { return nil }
        return page
    }

    func save(_ page: WidgetInboxPage, for scope: WidgetInboxScope) {
        write(page, to: pageName(scope))
        write(Choices(accounts: page.accounts, areas: page.areas), to: "choices.json")
    }

    /// The rows of another person, and the names of that person's accounts.
    func removePage(_ scope: WidgetInboxScope) {
        for name in [pageName(scope), "choices.json"] { remove(name) }
    }

    struct Choices: Codable, Equatable, Sendable {
        var accounts: [WidgetInboxPage.Choice] = []
        var areas: [WidgetInboxPage.Choice] = []
    }

    /// The accounts and Areas that the widget settings list.
    var choices: Choices { read("choices.json") ?? Choices() }

    // MARK: Button presses

    func closes(at now: Date) -> [WidgetInboxClose] {
        let all: [WidgetInboxClose] = read("closes.json") ?? []
        return all.filter { $0.isLive(at: now) }
    }

    func save(_ closes: [WidgetInboxClose]) { write(closes, to: "closes.json") }

    // MARK: Colors

    var palette: WidgetPalette { read("palette.json") ?? WidgetPalette() }

    /// True when the palette changed, so the widget must draw again.
    func save(_ palette: WidgetPalette) -> Bool {
        let old: WidgetPalette? = read("palette.json")
        guard old != palette else { return false }
        write(palette, to: "palette.json")
        return true
    }

    // MARK: Sign-out

    /// Sign-out removes each row, name, and pending press. The palette can stay: it has no mail.
    func removeMail() {
        guard let folder,
              let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
        else { return }
        for name in names where name != "palette.json" { remove(name) }
    }

    // MARK: Plumbing

    /// An account id can have characters that a file name cannot have.
    private func pageName(_ scope: WidgetInboxScope) -> String {
        let safe = Data(scope.key.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "page-\(safe.prefix(180)).json"
    }

    private func remove(_ name: String) {
        guard let folder else { return }
        try? FileManager.default.removeItem(at: folder.appending(path: name))
    }

    private func read<Value: Decodable>(_ name: String) -> Value? {
        guard let folder, let data = try? Data(contentsOf: folder.appending(path: name)) else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    private func write(_ value: some Encodable, to name: String) {
        guard let folder, let data = try? JSONEncoder().encode(value) else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
        let options: Data.WritingOptions = .atomic
        #endif
        try? data.write(to: folder.appending(path: name), options: options)
    }
}
