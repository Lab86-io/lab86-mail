import Foundation

struct ProductSnapshot: Codable, Sendable {
    var accounts: [AccountSummary]
    var threads: [MailThreadSummary]
    var events: [CalendarEventSummary]
    var tasks: [TaskSummary]
    var areas: [AreaSummary]
    var approvals: [ApprovalSummary]
    var suggestions: [SuggestionSummary]
    var checkin: CheckinSummary? = nil
    var dailyBrief: String?
    // Optional so pre-typed snapshots (which only carried `dailyBrief`) still
    // decode — the cached artifact edition survives relaunch/offline.
    var dailyReport: DailyReportModel? = nil
    // Optional preserves decoding of snapshots created before Area detail was
    // durable. The dictionary remains scoped by the snapshot owner filename.
    var areaDetails: [String: AreaDetail]? = nil
    // Optional preserves snapshots created before Work plan briefs were cached.
    var workDetails: [String: WorkDetail]? = nil
    // Optional keeps snapshots from before the authoritative Today projection readable.
    var allWork: [WorkListItem]? = nil
    var workExecution: WorkExecutionSnapshot? = nil
    var savedAt: Date
}

protocol ProductCaching: Sendable {
    func load(owner: String) async throws -> ProductSnapshot?
    func save(_ snapshot: ProductSnapshot, owner: String) async throws
    func remove(owner: String) async throws
}

actor ProductCache: ProductCaching {
    static let shared = ProductCache()

    private let directory: URL
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    static let defaultDirectory = FileManager.default
        .urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        .appending(path: "Albatross", directoryHint: .isDirectory)

    init(directory: URL? = nil) {
        self.directory = directory ?? Self.defaultDirectory
        encoder.dateEncodingStrategy = .millisecondsSince1970
        decoder.dateDecodingStrategy = .millisecondsSince1970
    }

    func load(owner: String) throws -> ProductSnapshot? {
        let url = fileURL(owner: owner)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try decoder.decode(ProductSnapshot.self, from: Data(contentsOf: url))
    }

    func save(_ snapshot: ProductSnapshot, owner: String) throws {
        try Self.write(encoder.encode(snapshot), to: fileURL(owner: owner), in: directory)
    }

    /// One private file: protected until the first unlock, and out of the backup.
    static func write(_ data: Data, to url: URL, in directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var mutableDirectory = directory
        try? mutableDirectory.setResourceValues(values)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        var mutableURL = url
        try? mutableURL.setResourceValues(values)
    }

    /// Removes everything this owner has on the device, the Needs you list too.
    func remove(owner: String) throws {
        NeedsYouCache(directory: directory).remove(owner: owner)
        let url = fileURL(owner: owner)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    private func fileURL(owner: String) -> URL {
        Self.snapshotURL(owner: owner, in: directory)
    }

    private static func snapshotURL(owner: String, in directory: URL) -> URL {
        directory.appending(path: "snapshot-\(fileOwner(owner)).json")
    }

    /// True when this owner's last content is on the device, so the app can
    /// open on it.
    static func hasSnapshot(owner: String) -> Bool {
        FileManager.default.fileExists(atPath: snapshotURL(owner: owner, in: defaultDirectory).path)
    }

    /// The owner id as one safe part of a file name.
    static func fileOwner(_ owner: String) -> String {
        String(String(owner.map { character in
            character.isLetter || character.isNumber || character == "_" || character == "-" ? character : "_"
        }).prefix(160))
    }
}
