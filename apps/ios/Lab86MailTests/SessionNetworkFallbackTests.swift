import Foundation
import Testing
@testable import Lab86Mail

// Cold launch without network (K5): an active local session mounts the shell
// from the cache; only an auth failure keeps it down.
@MainActor
struct SessionNetworkFallbackTests {
    private let snapshot = SessionSnapshot(isLoaded: true, userID: "user-1", sessionID: "sess-1", isActive: true)

    private actor Attempts {
        private(set) var count = 0
        func next() -> Int {
            count += 1
            return count
        }
    }

    @Test
    func failuresAreClassified() {
        #expect(SessionValidationFailure.classify(URLError(.notConnectedToInternet)) == .network)
        #expect(SessionValidationFailure.classify(URLError(.timedOut)) == .network)
        #expect(SessionValidationFailure.classify(NSError(domain: NSPOSIXErrorDomain, code: 50)) == .network)
        #expect(SessionValidationFailure.classify(URLError(.userAuthenticationRequired)) == .auth)
        #expect(SessionValidationFailure.classify(SessionAuthenticationError.tokenUnavailable) == .auth)
        #expect(SessionValidationFailure.classify(NSError(domain: "clerk", code: 401)) == .auth)
        let wrapped = NSError(
            domain: "clerk",
            code: 1,
            userInfo: [NSUnderlyingErrorKey: URLError(.cannotFindHost) as NSError]
        )
        #expect(SessionValidationFailure.classify(wrapped) == .network)
    }

    @Test
    func aNetworkFailureMountsTheShellAndKeepsValidationPending() async {
        let store = SessionStore()
        store.revalidationDelays = [.seconds(60)]
        await store.synchronize(snapshot: snapshot) { throw URLError(.notConnectedToInternet) }
        #expect(store.state == .ready(ownerID: "user-1"))
        #expect(store.ownerID == "user-1")
        #expect(store.isValidationPending)
        store.clear()
        #expect(!store.isValidationPending)
        #expect(store.state == .signedOut)
    }

    @Test
    func anAuthFailureKeepsTheShellDown() async {
        let store = SessionStore()
        await store.synchronize(snapshot: snapshot) { throw SessionAuthenticationError.tokenUnavailable }
        #expect(store.ownerID == nil)
        #expect(store.failureMessage == SessionAuthenticationError.tokenUnavailable.errorDescription)
        #expect(!store.isValidationPending)
    }

    @Test
    func theBackgroundReadClearsThePendingMarkWhenTheNetworkReturns() async {
        let store = SessionStore()
        store.revalidationDelays = [.milliseconds(5)]
        let attempts = Attempts()
        await store.synchronize(snapshot: snapshot) {
            let attempt = await attempts.next()
            if attempt < 3 { throw URLError(.notConnectedToInternet) }
            return "token"
        }
        #expect(store.state == .ready(ownerID: "user-1"))
        for _ in 0 ..< 200 where store.isValidationPending {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(!store.isValidationPending)
        #expect(store.state == .ready(ownerID: "user-1"))
        let tries = await attempts.count
        #expect(tries >= 3)
    }

    @Test
    func theBackgroundReadBringsTheShellDownOnAnAuthFailure() async {
        let store = SessionStore()
        store.revalidationDelays = [.milliseconds(5)]
        let attempts = Attempts()
        await store.synchronize(snapshot: snapshot) {
            let attempt = await attempts.next()
            if attempt == 1 { throw URLError(.notConnectedToInternet) }
            throw SessionAuthenticationError.sessionNotActive
        }
        #expect(store.state == .ready(ownerID: "user-1"))
        for _ in 0 ..< 200 where store.failureMessage == nil {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(store.failureMessage == SessionAuthenticationError.sessionNotActive.errorDescription)
        #expect(!store.isValidationPending)
    }

    @Test
    func aStoredCopyOpensTheShellBeforeTheTokenArrives() async {
        let store = SessionStore(hasStoredCopy: { $0 == "user-1" })
        var stateDuringRead: SessionStore.State?
        await store.synchronize(snapshot: snapshot) {
            stateDuringRead = store.state
            return "token"
        }
        #expect(stateDuringRead == .ready(ownerID: "user-1"))
        #expect(store.state == .ready(ownerID: "user-1"))
        #expect(!store.isValidationPending)

        // Another owner has nothing on this device, so the shell waits.
        let other = SessionSnapshot(isLoaded: true, userID: "user-2", sessionID: "sess-2", isActive: true)
        await store.synchronize(snapshot: other) {
            stateDuringRead = store.state
            return "token"
        }
        #expect(stateDuringRead == .validating(ownerID: "user-2"))
        #expect(store.state == .ready(ownerID: "user-2"))
    }

    @Test
    func aRefusedTokenTakesAStoredCopyDown() async {
        let store = SessionStore(hasStoredCopy: { _ in true })
        await store.synchronize(snapshot: snapshot) { throw SessionAuthenticationError.sessionNotActive }
        #expect(store.ownerID == nil)
        #expect(store.failureMessage != nil)
        #expect(!store.isValidationPending)
    }

    @Test
    func aSignedOutSessionNeverOpensAStoredCopy() async {
        let store = SessionStore(hasStoredCopy: { _ in true })
        let signedOut = SessionSnapshot(isLoaded: true, userID: nil, sessionID: nil, isActive: false)
        await store.synchronize(snapshot: signedOut) { "token" }
        #expect(store.state == .signedOut)
    }
}
