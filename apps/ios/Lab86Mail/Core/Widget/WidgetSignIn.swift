import Foundation

/// The app side of the Inbox widget's sign-in. The signed-in app asks the
/// server for a widget token and puts it in the shared Keychain. Sign-out ends
/// the token on the server and removes the token and the rows from the phone.
@MainActor
final class WidgetSignIn {
    static let shared = WidgetSignIn()

    private let credentials: any WidgetCredentialStoring
    private let files: WidgetInboxFiles
    private let client: @Sendable (WidgetCredential) -> WidgetInboxClient
    private var asking: Task<Void, Never>?
    private var owner: String?
    /// A sign-out starts a new turn, so an answer from the last turn is not kept.
    private var turn = 0
    private var nextTry = Date.distantPast

    init(
        credentials: any WidgetCredentialStoring = WidgetKeychain(),
        files: WidgetInboxFiles = .shared,
        client: @escaping @Sendable (WidgetCredential) -> WidgetInboxClient = { WidgetInboxClient(credential: $0) }
    ) {
        self.credentials = credentials
        self.files = files
        self.client = client
    }

    /// The one call that the app makes: with the signed-in owner after each mail
    /// load, and with nil at sign-out.
    func follow(owner: String?, baseURL: URL?, backend: BackendClient) {
        guard let owner else { clear(); return }
        keep(owner: owner, baseURL: baseURL, deviceID: NotificationCoordinator.deviceIdentifier) { path, body in
            try await backend.post(path: path, body: body)
        }
    }

    /// Called each time the app has new mail for `owner`. It asks the server
    /// only when there is no token, or when the token is some days old.
    @discardableResult
    func keep(
        owner: String, baseURL: URL?, deviceID: String, now: Date = .now,
        post: @escaping @Sendable (String, JSONValue) async throws -> JSONValue
    ) -> Task<Void, Never>? {
        guard let baseURL else { return nil }
        let current = credentials.read()
        if let known = self.owner ?? current?.ownerID, known != owner { clear() }
        self.owner = owner
        if let current, current.isFresh(for: owner, baseURL: baseURL, at: now) { return nil }
        guard asking == nil, now >= nextTry else { return asking }
        nextTry = now.addingTimeInterval(10 * 60)
        let turn = turn
        let task = Task { [weak self] in
            let answer = try? await post("/api/mobile/widget/session", .object(["deviceID": .string(deviceID)]))
            guard let self else { return }
            if self.turn == turn { asking = nil }
            guard let token = answer?["token"]?.stringValue, let end = answer?["expiresAt"]?.doubleValue else { return }
            let credential = WidgetCredential(
                token: token, expiresAt: Date(timeIntervalSince1970: end / 1000), issuedAt: now,
                baseURL: baseURL, ownerID: owner
            )
            // The person signed out while the server answered, so this token ends now.
            guard self.turn == turn, !Task.isCancelled else {
                try? await client(credential).end()
                return
            }
            if credentials.save(credential) { InboxWidgetBridge.reload() }
        }
        asking = task
        return task
    }

    @discardableResult
    func clear() -> Task<Void, Never>? {
        // A request that is still out ends its own token. The next person can ask at once.
        turn += 1
        asking = nil
        owner = nil
        nextTry = .distantPast
        let old = credentials.read()
        credentials.remove()
        files.removeMail()
        guard let old else { return nil }
        InboxWidgetBridge.reload()
        let client = client(old)
        return Task { try? await client.end() }
    }
}
