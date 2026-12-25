import Foundation
import Observation

// The composer draft of each Albatross thread (docs/albatross-threads.md,
// T4): the text and the pending files a person left in a thread when they
// pressed Back. Memory only: a draft can hold a password or an ID number the
// person is about to send, so it never goes to disk, and sign-out clears it.
// A draft also belongs to the person who wrote it: another account on the same
// device reads nothing, also when the sign-out did not come from Settings.

@MainActor
@Observable
final class ComposerDraftStore {
    private var texts: [String: String] = [:]
    private var files: [String: [ComposeAttachment]] = [:]
    /// The person who wrote the drafts.
    private var writer: String?
    private let owner: @MainActor () -> String?

    init(owner: @escaping @MainActor () -> String? = { nil }) {
        self.owner = owner
    }

    func draft(for workID: String) -> String {
        writer == owner() ? texts[workID] ?? "" : ""
    }

    func files(for workID: String) -> [ComposeAttachment] {
        writer == owner() ? files[workID] ?? [] : []
    }

    /// The first write of another person drops the drafts of the one before. A
    /// page that closes during a sign-out has no person: its words stay with
    /// the one who wrote them.
    private func claim() {
        guard let now = owner(), now != writer else { return }
        removeAll()
        writer = now
    }

    private static func storedText(_ text: String) -> String? {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
    }

    /// A late voice recovery can replace only the text we previously stored.
    static func recoveredText(_ next: String, replacing old: String, in draft: String) -> String {
        guard !next.isEmpty, (storedText(draft) ?? "") == old else { return draft }
        return next
    }

    /// Keeps the draft. An empty draft with no files removes the entry.
    func set(_ text: String, files pending: [ComposeAttachment], for workID: String) {
        claim()
        texts[workID] = Self.storedText(text)
        if pending.isEmpty {
            files[workID] = nil
        } else {
            files[workID] = pending
        }
    }

    /// A voice redirect may finish after the sheet or the Work page has closed.
    /// Keep newer text and attachments in place for the next send.
    func restoreUnsentNote(_ note: String, for workID: String) {
        claim()
        texts[workID] = HoldUndo.restoredDraft(current: draft(for: workID), held: note)
    }

    /// The draft went out, or the person cleared it.
    func clear(for workID: String) {
        texts[workID] = nil
        files[workID] = nil
    }

    /// A send ended after the person left the thread. What went out leaves
    /// the stored draft; edits made during the upload stay: changed text,
    /// and files added after the send.
    func remove(sent text: String, files sent: [ComposeAttachment], for workID: String) {
        let sentIDs = Set(sent.map(\.id))
        let keptFiles = files(for: workID).filter { !sentIDs.contains($0.id) }
        let storedText = draft(for: workID)
        set(storedText == text ? "" : storedText, files: keptFiles, for: workID)
    }

    /// Sign-out: every draft goes.
    func removeAll() {
        texts = [:]
        files = [:]
        writer = nil
    }

    var count: Int { texts.count }
}
