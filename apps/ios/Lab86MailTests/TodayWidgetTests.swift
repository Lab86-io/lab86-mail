import Foundation
import MobileAPI
import Testing
@testable import Lab86Mail

// The Today widget (round 2, FEATURES item 19): the app maps the summary,
// writes it to the App Group, and the widget reads the same file.
@MainActor
struct TodayWidgetTests {
    private static let summaryJSON = #"""
    {"version":1,"reportID":"r1","kind":"morning","generatedAt":"2026-09-26T11:00:00.000Z",
     "leadLine":"Two replies are owed.",
     "nextMove":{"title":"Venue count","detail":"  ","refKind":"thread","refID":"t1","accountID":"a1"},
     "nextMeeting":{"eventID":"e1","accountID":"a1","title":"Standup","startAt":"2026-09-26T13:00:00.000Z","endAt":"2026-09-26T13:30:00.000Z","location":"Room 2"},
     "sourcesNeedingAttention":2,"serverTime":"2026-09-26T12:00:00.000Z"}
    """#

    private static func decodeSummary(_ json: String) throws -> Components.Schemas.TodaySummary {
        let transcoder = LenientISO8601DateTranscoder()
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            try transcoder.decode(try decoder.singleValueContainer().decode(String.self))
        }
        return try decoder.decode(Components.Schemas.TodaySummary.self, from: Data(json.utf8))
    }

    @Test
    func theSummaryMapsToTheWidgetSnapshot() throws {
        let fetchedAt = Date(timeIntervalSince1970: 1_790_424_000)
        let snapshot = MobileV1Client.todaySnapshot(from: try Self.decodeSummary(Self.summaryJSON), fetchedAt: fetchedAt)
        #expect(snapshot.reportID == "r1")
        #expect(!snapshot.isWeeklyReview)
        #expect(snapshot.leadLine == "Two replies are owed.")
        #expect(snapshot.nextMove == TodayWidgetSnapshot.Move(
            title: "Venue count", detail: nil, kind: .thread, refID: "t1", accountID: "a1"
        ))
        #expect(snapshot.nextMeeting?.title == "Standup")
        #expect(snapshot.nextMeeting?.location == "Room 2")
        #expect(snapshot.nextMeeting?.startAt == Date(timeIntervalSince1970: 1_790_427_600))
        #expect(snapshot.attentionLine == "2 sources need to reconnect")
        #expect(snapshot.fetchedAt == fetchedAt)

        let weekly = MobileV1Client.todaySnapshot(from: try Self.decodeSummary(
            #"{"version":1,"kind":"weekly","leadLine":"This week you finished 3 things.","nextMove":{"title":"Book the tent","refKind":"task","refID":"card-1"},"sourcesNeedingAttention":0,"serverTime":"2026-09-27T09:00:00Z"}"#
        ))
        #expect(weekly.isWeeklyReview)
        #expect(weekly.nextMove?.kind == .task)
        #expect(weekly.nextMeeting == nil)
        #expect(weekly.attentionLine == nil)
    }

    @Test
    func theMeetingLeavesOnceItEnds() {
        let start = Date(timeIntervalSince1970: 1_790_427_600)
        let snapshot = TodayWidgetSnapshot(
            leadLine: "Lead.",
            nextMeeting: .init(eventID: "e1", accountID: "a1", title: "Standup", startAt: start, endAt: start.addingTimeInterval(1_800), location: nil)
        )
        #expect(snapshot.upcomingMeeting(at: start.addingTimeInterval(-60))?.eventID == "e1")
        #expect(snapshot.upcomingMeeting(at: start.addingTimeInterval(600))?.eventID == "e1")
        #expect(snapshot.upcomingMeeting(at: start.addingTimeInterval(1_800)) == nil)
        #expect(TodayWidgetSnapshot(leadLine: "x", sourcesNeedingAttention: 1).attentionLine == "1 source needs to reconnect")
    }

    @Test
    func aTapOpensTheMoveTheMeetingOrToday() {
        let thread = TodayWidgetSnapshot.Move(title: "T", detail: nil, kind: .thread, refID: "t 1", accountID: "a1")
        #expect(TodayWidgetSnapshot.link(for: thread)?.absoluteString == "lab86://thread?account=a1&thread=t%201")
        let orphan = TodayWidgetSnapshot.Move(title: "T", detail: nil, kind: .thread, refID: "t1", accountID: nil)
        #expect(TodayWidgetSnapshot.link(for: orphan) == TodayWidgetSnapshot.todayLink)
        let task = TodayWidgetSnapshot.Move(title: "T", detail: nil, kind: .task, refID: "c1", accountID: nil)
        #expect(TodayWidgetSnapshot.link(for: task)?.absoluteString == "lab86://tasks")
        let meeting = TodayWidgetSnapshot.Meeting(eventID: "e1", accountID: "a1", title: "M", startAt: .now, endAt: .now, location: nil)
        #expect(TodayWidgetSnapshot.link(for: meeting)?.absoluteString == "lab86://event?account=a1&event=e1")
        #expect(TodayWidgetSnapshot.todayLink?.absoluteString == "lab86://today")
    }

    @Test
    func theLinksOpenTheRightPlaceInTheApp() {
        let navigation = NavigationModel()
        navigation.open(URL(string: "lab86://thread?account=a1&thread=t1")!)
        #expect(navigation.threadRoute == ThreadRoute(accountID: "a1", threadID: "t1"))
        navigation.open(URL(string: "lab86://today")!)
        #expect(navigation.selectedTab == .today)
    }

    @Test
    func theAppWritesTheFileTheWidgetReads() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "widget-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: TodayWidgetSnapshot.fileName)
        let snapshot = TodayWidgetSnapshot(
            reportID: "r1",
            isWeeklyReview: true,
            generatedAt: Date(timeIntervalSince1970: 1_790_420_400),
            leadLine: "Lead.",
            nextMove: .init(title: "Move", detail: "Why", kind: .thread, refID: "t1", accountID: "a1"),
            sourcesNeedingAttention: 1,
            fetchedAt: Date(timeIntervalSince1970: 1_790_424_000)
        )
        TodayWidgetBridge.publish(snapshot, to: url)
        #expect(TodayWidgetSnapshot.read(from: url) == snapshot)
        TodayWidgetBridge.clear(at: url)
        #expect(TodayWidgetSnapshot.read(from: url) == nil)
        #expect(TodayWidgetSnapshot.read(from: nil) == nil)
        #expect(TodayWidgetSnapshot.placeholder.leadLine == "Open Albatross to bring in today’s brief.")
    }
}

@MainActor
struct InboxWidgetTests {
    @Test
    func latestUnreadIsBoundedAndMailboxSpecific() throws {
        let now = Date.now
        func thread(_ account: String, _ id: String, _ age: Double, unread: Bool = true) -> MailThreadSummary {
            .init(id: id, accountID: account, subject: "Status", sender: "Robin",
                  snippet: "Private body", date: now.addingTimeInterval(-age), unread: unread, starred: false)
        }
        let snapshot = InboxWidgetSnapshot.make(threads: [
            thread("a", "old", 6), thread("a", "same", 4), thread("a", "same", 3),
            thread("b", "same", 2), thread("a", "a&b /?", 1), thread("a", "read", 0, unread: false),
            thread("disconnected", "new", 0)
        ], accounts: ["a", "b"], fetchedAt: now)
        #expect(snapshot.rows.map(\.accountID) == ["a", "b", "a", "a"])
        #expect(snapshot.rows.map(\.threadID) == ["a&b /?", "same", "same", "old"])
        // The large widget has room for eight rows. The newest ones stay.
        let many = InboxWidgetSnapshot.make(
            threads: (0..<12).map { thread("a", "t\($0)", Double($0)) }, accounts: ["a"], fetchedAt: now
        )
        #expect(many.rows.map(\.threadID) == ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"])
        let navigation = NavigationModel()
        navigation.open(try #require(snapshot.rows.first?.link))
        #expect(navigation.threadRoute == ThreadRoute(accountID: "a", threadID: "a&b /?"))
        navigation.open(try #require(InboxWidgetSnapshot.mailLink))
        #expect(navigation.selectedTab == .mail)
        #expect(navigation.threadRoute == nil)
        navigation.open(try #require(InboxWidgetSnapshot.askLink))
        #expect(navigation.selectedTab == .chat)
        let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { InboxWidgetSnapshot.remove(at: url) }
        let files = WidgetInboxFiles(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        InboxWidgetBridge.update(snapshot, at: url, files: files)
        #expect(InboxWidgetSnapshot.read(from: url, at: now) == snapshot)
        #expect(try !String(contentsOf: url, encoding: .utf8).contains("Private body"))
        #expect(InboxWidgetSnapshot.read(from: url, at: snapshot.expiresAt) == nil)
        InboxWidgetBridge.update(nil, at: url, files: files)
        #expect(InboxWidgetSnapshot.read(from: url, at: now) == nil)
    }

    @Test
    func areaMailStartsFirstAndFiltersTheSameRowsItAttaches() throws {
        #expect(AreaSurface.initial == .inbox)
        let row = try #require(AreaDetail.decodeMail([.object([
            "linkId": .string("link"), "accountId": .string("account"), "threadId": .string("thread"),
            "subject": .string("Project news"), "needsReply": .bool(true), "starred": .bool(true)
        ])]).first)
        #expect(AreaInboxFilter.needsReply.matches(row, search: "NEWS"))
        #expect(!AreaInboxFilter.unread.matches(row, search: ""))
        #expect(AreaInboxFilter.starred.matches(row, search: "Project"))
        #expect(!AreaInboxFilter.all.matches(row, search: "unrelated"))
        let scope = AssistantChatScope(kind: .area, contextID: "area", label: "Project", inboxLinkIDs: ["link"])
        #expect(scope.areaReference?["mode"]?.stringValue == "inbox")
        #expect(scope.areaReference?["linkIds"]?.arrayValue?.first?.stringValue == row.linkID)
        #expect(AssistantChatScope(kind: .area, contextID: "area", label: nil).areaReference?["mode"]?.stringValue == "area")
    }

    @Test
    func historyUsesOnlyTheValidatedSavedMailSelection() throws {
        let session: JSONValue = .object(["scope": .object([
            "kind": .string("area"), "areaId": .string("studio"), "inboxLinkIds": .array([.string("proofs")])
        ])])
        #expect(throws: BackendError.self) { try AssistantChatScope.restored(from: session, inboxName: nil) }
        let restored = try AssistantChatScope.restored(from: session, inboxName: "Studio")
        #expect(restored.contextID == "studio")
        #expect(restored.inboxLinkIDs == ["proofs"])
        #expect(restored.label == "Studio, 1 selected")
        #expect(try AssistantChatScope.restored(from: .object([:]), inboxName: nil) == .global)
    }

    private struct InboxTools: ToolInvoking {
        var outsideArea = false
        func invoke(_ name: String, arguments: [String: JSONValue]) async throws -> JSONValue {
            guard arguments["areaId"]?.stringValue == "studio" else { throw BackendError.invalidResponse }
            switch name {
            case "area_inbox" where arguments["cursor"]?.stringValue == "next":
                return .object(["items": .array([.object([
                    "accountId": .string("personal"), "threadId": .string("proofs"), "linkId": .string("link")
                ])]), "nextCursor": .null])
            case "watch_mail_reply" where arguments["threadId"]?.stringValue == "proofs" && arguments["accountId"]?.stringValue == "personal":
                return .object(["workId": .string("watch"), "outsideArea": .bool(outsideArea),
                                "created": .bool(!outsideArea), "requirement": .string("Confirmation")])
            case "mail_follow_ups":
                return .object(["paused": .bool(true), "items": .array([.object([
                    "accountId": .string("personal"), "threadId": .string("proofs"),
                    "workId": .string("watch"), "title": .string("Proofs"), "requirement": .string("Confirmation")
                ])])])
            case "stop_mail_follow_up" where arguments["workId"]?.stringValue == "watch":
                return .object(["stopped": .bool(true)])
            default: throw BackendError.invalidResponse
            }
        }
    }

    @Test
    func areaPagesAndWatchesKeepTheirOwnerAndThread() async throws {
        let store = ProductStore(tools: InboxTools(), backend: BackendClient(baseURL: nil))
        let page = try await store.areaMailPage("studio", cursor: "next")
        #expect(page.next == nil)
        let row = try #require(page.rows.first)
        let target = ReplyWatchTarget(route: ThreadRoute(accountID: row.accountID, threadID: row.threadID),
                                      subject: row.subject, areaID: "studio")
        let receipt = try await store.watchReply(target, requirement: "")
        #expect(!receipt.outsideArea && receipt.created)
        let outside = ProductStore(tools: InboxTools(outsideArea: true), backend: BackendClient(baseURL: nil))
        let duplicate = try await outside.watchReply(target, requirement: "Different requirement")
        #expect(duplicate.outsideArea && duplicate.workID == "watch" && !duplicate.created)
        #expect(duplicate.requirement == "Confirmation")
        let followUps = try await store.mailFollowUps(areaID: "studio")
        #expect(followUps.paused)
        let watch = try #require(followUps.items.first)
        #expect(watch.title == "Proofs")
        try await store.stopMailFollowUp(workID: watch.id, areaID: "studio")
        #expect(throws: BackendError.self) { try MailFollowUps(.object([:])) }
    }
}
