import Foundation
import Testing
@testable import Lab86Mail

// The composer draft of each thread (docs/albatross-threads.md, T4): kept
// by Work id in memory only, and cleared at sign-out.
@MainActor
struct ComposerDraftStoreTests {
    @Test("A draft is kept by Work id and never goes to UserDefaults")
    func keeps() {
        let store = ComposerDraftStore()
        store.set("My passport number is X1234567", files: [], for: "w-car")
        #expect(store.draft(for: "w-car") == "My passport number is X1234567")
        #expect(store.draft(for: "w-water") == "")
        #expect(store.count == 1)
        #expect(UserDefaults.standard.dictionary(forKey: "albatross.threadDrafts") == nil)
        #expect(ComposerDraftStore().draft(for: "w-car") == "")
    }

    @Test("An empty draft removes the entry; sign-out removes every draft")
    func clears() {
        let store = ComposerDraftStore()
        let file = ComposeAttachment(filename: "bill.pdf", contentType: "application/pdf", data: Data([1, 2, 3]))
        store.set("Pay it", files: [file], for: "w-water")
        #expect(store.files(for: "w-water").map(\.filename) == ["bill.pdf"])
        store.set("   ", files: [], for: "w-water")
        #expect(store.draft(for: "w-water") == "")
        #expect(store.count == 0)
        store.set("Again", files: [file], for: "w-water")
        store.clear(for: "w-water")
        #expect(store.draft(for: "w-water") == "")
        #expect(store.files(for: "w-water").isEmpty)
        store.set("One", files: [file], for: "w-a")
        store.set("Two", files: [], for: "w-b")
        store.removeAll()
        #expect(store.count == 0)
        #expect(store.files(for: "w-a").isEmpty)
    }

    @Test("An unsent voice note returns to its Work without replacing newer typing or attachments")
    func restoreVoiceNote() {
        let store = ComposerDraftStore()
        store.restoreUnsentNote("Try Friday", for: "a")
        #expect(store.draft(for: "a") == "Try Friday")
        let attachment = ComposeAttachment(filename: "invoice.pdf", contentType: "application/pdf", data: Data([1]))
        store.set("New draft", files: [attachment], for: "b")
        store.restoreUnsentNote("Check totals", for: "b")
        store.restoreUnsentNote("Check totals", for: "b")
        #expect(store.draft(for: "b") == "New draft\n\nCheck totals")
        #expect(store.files(for: "b").map(\.id) == [attachment.id])
        #expect(store.draft(for: "a") == "Try Friday")
    }

    @Test("Voice recovery accepts blank draft changes and protects every nonblank edit")
    func voiceRecoveryMatchesStoredText() {
        let store = ComposerDraftStore()
        let blank = "  \n\t"
        store.set(blank, files: [], for: "w")
        let old = store.draft(for: "w")
        store.restoreUnsentNote("Try Friday", for: "w")
        let note = store.draft(for: "w")
        #expect(ComposerDraftStore.recoveredText(note, replacing: old, in: blank) == "Try Friday")
        #expect(ComposerDraftStore.recoveredText(note, replacing: old, in: "New") == "New")
        #expect(ComposerDraftStore.recoveredText(note, replacing: "New", in: "New ") == "New ")
        #expect(ComposerDraftStore.recoveredText("", replacing: "New", in: "New") == "New")
    }

    @Test("A late send removes only what went out; edits made during the upload stay")
    func removesOnlyTheSend() {
        let store = ComposerDraftStore()
        let bill = ComposeAttachment(filename: "bill.pdf", contentType: "application/pdf", data: Data([1]))
        let form = ComposeAttachment(filename: "w9.pdf", contentType: "application/pdf", data: Data([2]))
        store.set("Pay it", files: [bill], for: "w-water")
        store.remove(sent: "Pay it", files: [bill], for: "w-water")
        #expect(store.draft(for: "w-water") == "")
        #expect(store.files(for: "w-water").isEmpty)
        #expect(store.count == 0)

        store.set("Pay it today", files: [bill, form], for: "w-water")
        store.remove(sent: "Pay it", files: [bill], for: "w-water")
        #expect(store.draft(for: "w-water") == "Pay it today")
        #expect(store.files(for: "w-water").map(\.filename) == ["w9.pdf"])
    }

    @Test("The words and the files of one person never show to the next one")
    func eachPersonHasTheirOwnDrafts() {
        var person: String? = "ada"
        let store = ComposerDraftStore { person }
        let file = ComposeAttachment(filename: "lease.pdf", contentType: "application/pdf", data: Data([1]))
        store.set("My passport number is X1234567", files: [file], for: "ask")
        #expect(store.draft(for: "ask").hasPrefix("My passport"))
        // The session ends, and the open page keeps its words when it closes.
        person = nil
        #expect(store.draft(for: "ask").isEmpty)
        store.set("My passport number is X7654321", files: [file], for: "ask")
        // The next person reads nothing, and their first word removes the rest.
        person = "ben"
        #expect(store.draft(for: "ask").isEmpty)
        #expect(store.files(for: "ask").isEmpty)
        store.set("Hello", files: [], for: "other")
        #expect(store.count == 1)
        person = "ada"
        #expect(store.draft(for: "ask").isEmpty)
        #expect(store.draft(for: "other").isEmpty)
    }
}
