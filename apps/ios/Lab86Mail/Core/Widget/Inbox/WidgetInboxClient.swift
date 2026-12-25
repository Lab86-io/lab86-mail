import Foundation

/// The three calls that the widget can make. Each one carries the widget token
/// and nothing else from the person's session.
struct WidgetInboxClient: Sendable {
    enum Failure: Error, Equatable {
        /// The token ended. The person opens the app once.
        case signIn
        /// No network, a slow server, or a server fault. Try again later.
        case unreachable
        /// The server understood the request and refused it.
        case refused
    }

    struct Closed: Equatable, Sendable {
        /// False for mail that was archived before.
        var canUndo = false
        var undoFor: TimeInterval?
    }

    /// WidgetKit gives a widget a short time, so a slow server must not use all of it.
    static let timeout: TimeInterval = 12

    let credential: WidgetCredential
    var send: @Sendable (URLRequest) async throws -> (Data, URLResponse) = { request in
        try await URLSession.shared.data(for: request)
    }

    func page(_ scope: WidgetInboxScope, limit: Int = 8) async throws(Failure) -> WidgetInboxPage {
        let data = try await call("GET", "/api/mobile/widget/inbox", query: [
            URLQueryItem(name: "scope", value: scope.key),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
        guard let page = try? JSONDecoder().decode(WidgetInboxPage.self, from: data),
              page.version == WidgetInboxPage.version else { throw .unreachable }
        return page
    }

    func close(_ press: WidgetInboxClose) async throws(Failure) -> Closed {
        let row = press.row
        var body: [String: String]
        if row.action == .done, let obligationId = row.obligationId {
            body = ["action": "done", "obligationId": obligationId]
            // The row can be some minutes old. When a newer mail came, the server
            // refuses, and the row comes back with the new question.
            body["messageId"] = row.messageId
        } else {
            body = ["action": "archive", "accountId": row.accountId, "threadId": row.threadId, "pressId": press.id.uuidString]
        }
        let data = try await act(body)
        let answer = try? JSONDecoder().decode(Answer.self, from: data)
        return Closed(canUndo: answer?.undo != nil, undoFor: answer?.undoForMs.map { $0 / 1000 })
    }

    func undo(_ press: WidgetInboxClose) async throws(Failure) {
        if press.row.action == .done, let obligationId = press.row.obligationId {
            _ = try await act(["action": "undo", "obligationId": obligationId])
        } else {
            _ = try await act(["action": "undo", "pressId": press.id.uuidString])
        }
    }

    /// Sign-out ends the token on the server too.
    func end() async throws(Failure) {
        _ = try await call("DELETE", "/api/mobile/widget/inbox")
    }

    private struct Answer: Decodable {
        struct Undo: Decodable {}
        let undo: Undo?
        let undoForMs: Double?
    }

    private func act(_ body: [String: String]) async throws(Failure) -> Data {
        try await call("POST", "/api/mobile/widget/inbox/action", body: body)
    }

    private func call(
        _ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: String]? = nil
    ) async throws(Failure) -> Data {
        guard var components = URLComponents(url: credential.baseURL, resolvingAgainstBaseURL: true) else { throw .signIn }
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        // A plus sign in an account id is a real plus sign.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = components.url else { throw .signIn }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        request.httpMethod = method
        request.setValue(credential.token, forHTTPHeaderField: "x-lab86-widget-token")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(body)
        }
        let status: Int
        let data: Data
        do {
            let (received, response) = try await send(request)
            data = received
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
        } catch {
            throw .unreachable
        }
        switch status {
        case 200..<300: return data
        case 401: throw .signIn
        case 400, 403, 404, 409, 410, 422: throw .refused
        default: throw .unreachable
        }
    }
}
