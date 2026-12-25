import Kingfisher
import SwiftUI
import QuickLook
import UniformTypeIdentifiers

/// The key that starts a drive read. It includes the connection ids, so the
/// first read runs again when the connections arrive after the page (F1).
enum FilesCloudLoadKey {
    static func make(locationID: String, folderID: String?, query: String, connectionIDs: [String]) -> String {
        "\(locationID)|\(folderID ?? "root")|\(query)|\(connectionIDs.joined(separator: ","))"
    }
}

struct FilesView: View {
    @Environment(AppEnvironment.self) private var environment
    @Environment(\.openURL) private var openURL
    @State private var query = ""
    @State private var locationID = "all"
    @State private var cloudItems: [CloudFileItem] = []
    @State private var folderStack: [CloudFolderRoute] = []
    @State private var isLoadingCloud = false
    // Each drive read takes a number. Only the newest read may clear the
    // spinner, so an older or cancelled read cannot end a newer one early.
    @State private var cloudLoadGeneration = 0
    @State private var isConnecting = false
    @State private var showsDriveMenu = false
    @State private var showsFileImporter = false
    @State private var showsGrid = false
    @State private var previewURL: URL?
    @State private var securityScopedPreviewURL: URL?
    @State private var errorMessage: String?

    private var store: DocumentStore { environment.documents }

    var body: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            locationPicker
            #endif
            page
        }
        .paperPage()
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search files")
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Full file library", systemImage: "rectangle.expand.vertical") {
                    environment.navigation.sheet = .workspace(.files)
                }
                .accessibilityIdentifier("files.fullLibrary")
                Button {
                    showsDriveMenu = true
                } label: {
                    Label("Drives", systemImage: "externaldrive")
                }
                Button {
                    showsGrid.toggle()
                } label: {
                    Label(
                        showsGrid ? "List view" : "Grid view",
                        systemImage: showsGrid ? "list.bullet" : "square.grid.2x2"
                    )
                }
                Menu {
                    creationButtons
                } label: {
                    Label("New file", systemImage: "plus")
                }
            }
        }
        #if os(macOS)
        .safeAreaInset(edge: .top, spacing: 0) {
            locationPicker
        }
        #endif
        .task {
            await store.loadFiles()
        }
        .task(id: cloudLoadKey) {
            await loadCloudItems(debounceSearch: true)
        }
        .refreshable {
            await store.loadFiles()
            await loadCloudItems()
        }
        .confirmationDialog("Drives", isPresented: $showsDriveMenu, titleVisibility: .visible) {
            Button("Connect Google Drive") {
                Task { await connect(provider: "google_drive") }
            }
            Button("Connect OneDrive") {
                Task { await connect(provider: "onedrive") }
            }
            Button("Choose from iCloud Drive") {
                showsFileImporter = true
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("An edit here changes the original file in your drive.")
        }
        #if os(iOS)
        .sheet(isPresented: $showsFileImporter) {
            OpenInPlaceDocumentPicker { urls in
                showsFileImporter = false
                openLocalFile(urls.first)
            }
        }
        #else
        .fileImporter(isPresented: $showsFileImporter, allowedContentTypes: [.item]) { result in
            openLocalFile(try? result.get())
        }
        #endif
        .quickLookPreview($previewURL)
        .onChange(of: previewURL) { oldValue, newValue in
            if oldValue != newValue,
               let scoped = securityScopedPreviewURL,
               newValue != scoped {
                scoped.stopAccessingSecurityScopedResource()
                securityScopedPreviewURL = nil
            }
        }
        .onDisappear {
            securityScopedPreviewURL?.stopAccessingSecurityScopedResource()
            securityScopedPreviewURL = nil
            previewURL = nil
        }
        .alert("Files", isPresented: Binding(
            get: { errorMessage != nil || store.errorMessage != nil },
            set: {
                if !$0 {
                    errorMessage = nil
                    store.clearError()
                }
            }
        )) {
            Button("OK") {
                errorMessage = nil
                store.clearError()
            }
        } message: {
            Text(errorMessage ?? store.errorMessage ?? "Try again.")
        }
        .overlay {
            if isConnecting {
                ZStack {
                    Color.black.opacity(0.08).ignoresSafeArea()
                    ProgressView("Connecting…")
                        .padding(20)
                        .background(.regularMaterial, in: .rect(cornerRadius: 18))
                }
            }
        }
    }

    private var page: some View {
        Group {
            if store.isLoading && store.documents.isEmpty && store.uploads.isEmpty {
                ProgressView("Loading files…")
            } else if isLoadingCloud && visibleDocuments.isEmpty && visibleUploads.isEmpty && visibleCloudItems.isEmpty {
                // A drive that is still reading shows its spinner, not an
                // empty state (F3).
                ProgressView(locationID == "all" ? "Loading your drives…" : "Loading \(locationTitle)…")
            } else if visibleDocuments.isEmpty && visibleUploads.isEmpty && visibleCloudItems.isEmpty {
                ContentUnavailableView {
                    Label(emptyTitle, systemImage: "folder")
                } description: {
                    Text(emptyDetail)
                } actions: {
                    Menu("New file", systemImage: "plus") {
                        creationButtons
                    }
                    .buttonStyle(.borderedProminent)
                    Button("Add a drive", systemImage: "externaldrive.badge.plus") {
                        showsDriveMenu = true
                    }
                    .buttonStyle(.bordered)
                }
            } else {
                fileList
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var fileList: some View {
        Group {
            if showsGrid {
                fileGrid
            } else {
                fileListRows
            }
        }
    }

    private var fileListRows: some View {
        List {
            Group {
                if folderStack.count > 1 {
                    Button {
                        folderStack.removeLast()
                    } label: {
                        Label("Back to \(folderStack.dropLast().last?.name ?? "Drive")", systemImage: "chevron.left")
                    }
                }

                if !visibleDocuments.isEmpty {
                    Section("Albatross") {
                        ForEach(visibleDocuments) { document in
                            Button {
                                environment.navigation.openDocument(id: document.id)
                            } label: {
                                FileRow(
                                    symbol: document.kind.symbol,
                                    title: document.title,
                                    detail: documentDetail(document),
                                    tint: tint(document.kind)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Opens the editable \(document.kind.title.lowercased())")
                        }
                    }
                }

                if !visibleUploads.isEmpty {
                    Section("Uploads") {
                        ForEach(visibleUploads) { item in
                            Button {
                                if let url = item.webURL { openURL(url) }
                            } label: {
                                FileRow(
                                    symbol: "doc",
                                    title: item.name,
                                    detail: fileDetail(item),
                                    tint: .secondary
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                if !visibleCloudItems.isEmpty {
                    Section(locationTitle) {
                        ForEach(visibleCloudItems) { item in
                            Button {
                                Task { await openCloudItem(item) }
                            } label: {
                                FileRow(
                                    symbol: item.isFolder ? "folder.fill" : cloudSymbol(item),
                                    title: item.name,
                                    detail: fileDetail(item),
                                    tint: item.provider == "google_drive" ? .blue : .cyan
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            // The rows stand on the paper of the page.
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
    }

    private var fileGrid: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if folderStack.count > 1 {
                    Button {
                        folderStack.removeLast()
                    } label: {
                        Label(
                            "Back to \(folderStack.dropLast().last?.name ?? "Drive")",
                            systemImage: "chevron.left"
                        )
                    }
                    .buttonStyle(.bordered)
                }
                if !visibleDocuments.isEmpty {
                    FileGridSection(title: "Albatross") {
                        ForEach(visibleDocuments) { document in
                            Button {
                                environment.navigation.openDocument(id: document.id)
                            } label: {
                                FileGridTile(
                                    symbol: document.kind.symbol,
                                    title: document.title,
                                    detail: documentDetail(document),
                                    tint: tint(document.kind),
                                    isFolder: false
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                if !visibleUploads.isEmpty {
                    FileGridSection(title: "Uploads") {
                        ForEach(visibleUploads) { item in
                            Button {
                                if let url = item.webURL { openURL(url) }
                            } label: {
                                FileGridTile(
                                    symbol: "doc",
                                    title: item.name,
                                    detail: fileDetail(item),
                                    tint: .secondary,
                                    isFolder: false
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                if !visibleCloudItems.isEmpty {
                    FileGridSection(title: locationTitle) {
                        ForEach(visibleCloudItems) { item in
                            Button {
                                Task { await openCloudItem(item) }
                            } label: {
                                FileGridTile(
                                    symbol: item.isFolder ? "folder.fill" : cloudSymbol(item),
                                    title: item.name,
                                    detail: fileDetail(item),
                                    tint: item.provider == "google_drive" ? .blue : .cyan,
                                    isFolder: item.isFolder,
                                    thumbnailURL: item.thumbnailURL
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(16)
        }
    }

    private func chipTitle(for connection: CloudFileConnection) -> String {
        Self.chipTitle(for: connection, among: store.connections)
    }

    // One drive per provider reads by provider name; a second account of the
    // same provider needs its own label (the account email) to tell them apart.
    nonisolated static func chipTitle(for connection: CloudFileConnection, among connections: [CloudFileConnection]) -> String {
        let providerName = connection.provider == "google_drive" ? "Google Drive" : "OneDrive"
        let sameProvider = connections.filter { $0.provider == connection.provider }
        return sameProvider.count > 1 ? connection.label : providerName
    }

    private var locationPicker: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                LocationChip(title: "All", symbol: "folder", selected: locationID == "all") {
                    selectLocation("all")
                }
                LocationChip(title: "Albatross", symbol: "bird", selected: locationID == "albatross") {
                    selectLocation("albatross")
                }
                ForEach(store.connections) { connection in
                    // Two drives from one provider are indistinguishable by
                    // provider name alone; repeats fall back to the account
                    // label the server already supplies.
                    LocationChip(
                        title: chipTitle(for: connection),
                        symbol: connection.provider == "google_drive" ? "triangle" : "cloud",
                        selected: locationID == connection.id,
                        warning: connection.status == "error"
                    ) {
                        selectLocation(connection.id)
                    }
                }
                LocationChip(title: "iCloud", symbol: "icloud", selected: false) {
                    showsFileImporter = true
                }
            }
            .padding(.horizontal)
            .padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
        // On the phone the row stands on the paper, as in Mail. A bar there
        // was a second colour, and it covered its own words.
        #if os(macOS)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        #endif
    }

    @ViewBuilder private var creationButtons: some View {
        ForEach(AlbatrossDocumentKind.allCases) { kind in
            Button("New \(kind.title.lowercased())", systemImage: kind.symbol) {
                Task { await create(kind) }
            }
        }
    }

    private var selectedConnection: CloudFileConnection? {
        store.connections.first { $0.id == locationID }
    }

    private var cloudLoadKey: String {
        FilesCloudLoadKey.make(
            locationID: locationID,
            folderID: folderStack.last?.id,
            query: query,
            connectionIDs: store.connections.map(\.id)
        )
    }

    private var visibleDocuments: [AlbatrossDocument] {
        guard locationID == "all" || locationID == "albatross" else { return [] }
        return store.documents.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
    }

    private var visibleUploads: [CloudFileItem] {
        guard locationID == "all" || locationID == "albatross" else { return [] }
        return store.uploads.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
    }

    private var visibleCloudItems: [CloudFileItem] {
        cloudItems
            .filter { query.isEmpty || selectedConnection != nil || $0.name.localizedCaseInsensitiveContains(query) }
            .sorted {
                if $0.isFolder != $1.isFolder { return $0.isFolder }
                return $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
    }

    private var locationTitle: String {
        if locationID == "all" { return "Connected drives" }
        return selectedConnection?.provider == "google_drive" ? "Google Drive" : "OneDrive"
    }

    private var emptyTitle: String {
        query.isEmpty ? "Your files belong here" : "No matching files"
    }

    private var emptyDetail: String {
        if !query.isEmpty { return "Try another name or location." }
        return "Create a file Albatross can edit, connect a drive, or choose a file from iCloud Drive."
    }

    private func selectLocation(_ id: String) {
        locationID = id
        folderStack = []
        cloudItems = []
    }

    private func create(_ kind: AlbatrossDocumentKind) async {
        do {
            try await environment.createAndOpenDocument(kind: kind)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func connect(provider: String) async {
        isConnecting = true
        defer { isConnecting = false }
        do {
            try await environment.webAuthentication.connectCloudFiles(provider: provider)
            await store.loadFiles()
            if let connection = store.connections.first(where: { $0.provider == provider }) {
                selectLocation(connection.id)
            }
        } catch {
            // A closed sign-in sheet is the person's choice, not a failure.
            guard !error.isCancellation else { return }
            errorMessage = error.localizedDescription
        }
    }

    private func loadCloudItems(debounceSearch: Bool = false) async {
        cloudLoadGeneration += 1
        let generation = cloudLoadGeneration
        isLoadingCloud = true
        defer {
            if generation == cloudLoadGeneration { isLoadingCloud = false }
        }
        do {
            if debounceSearch, !query.isEmpty {
                try await Task.sleep(for: .milliseconds(350))
                try Task.checkCancellation()
            }
            if let connection = selectedConnection {
                cloudItems = try await store.browse(
                    connectionID: connection.id,
                    query: query,
                    folderID: folderStack.last?.id
                )
                errorMessage = nil
            } else if locationID == "all" {
                let connections = store.connections
                let documentStore = store
                let searchQuery = query
                let outcomes = await withTaskGroup(of: CloudBrowseOutcome.self) { group in
                    for (index, connection) in connections.enumerated() {
                        group.addTask {
                            do {
                                return .success(
                                    index,
                                    try await documentStore.browse(
                                        connectionID: connection.id,
                                        query: searchQuery
                                    )
                                )
                            } catch let error where error.isCancellation {
                                return .cancelled
                            } catch {
                                return .failure(connection.label, error.localizedDescription)
                            }
                        }
                    }
                    var collected: [CloudBrowseOutcome] = []
                    for await outcome in group { collected.append(outcome) }
                    return collected
                }
                guard !Task.isCancelled else { return }
                cloudItems = outcomes
                    .compactMap { outcome -> (Int, [CloudFileItem])? in
                        if case .success(let index, let items) = outcome { return (index, items) }
                        return nil
                    }
                    .sorted { $0.0 < $1.0 }
                    .flatMap(\.1)
                let failures = outcomes.compactMap { outcome -> String? in
                    if case .failure(let label, let message) = outcome {
                        return "\(label): \(message)"
                    }
                    return nil
                }
                errorMessage = failures.isEmpty
                    ? nil
                    : "Some drives could not be loaded.\n\(failures.joined(separator: "\n"))"
            } else {
                cloudItems = []
                errorMessage = nil
            }
        } catch {
            // A search keystroke or a fast folder tap cancels the read in
            // flight; that is not an error to show (F2).
            guard !error.isCancellation else { return }
            errorMessage = error.localizedDescription
        }
    }

    private func openCloudItem(_ item: CloudFileItem) async {
        if item.isFolder {
            guard selectedConnection != nil else {
                if let connectionID = item.connectionID {
                    locationID = connectionID
                    folderStack = [
                        CloudFolderRoute(id: item.id, name: item.name),
                    ]
                }
                return
            }
            folderStack.append(CloudFolderRoute(id: item.id, name: item.name))
            return
        }
        if item.provider == "google_drive", Self.googleNativeTypes.contains(item.mimeType ?? "") {
            environment.navigation.openGoogleDocument(item)
        } else if let url = item.webURL {
            openURL(url)
        }
    }

    private func openLocalFile(_ url: URL?) {
        guard let url else { return }
        if url.startAccessingSecurityScopedResource() {
            securityScopedPreviewURL = url
        }
        previewURL = url
    }

    private func documentDetail(_ document: AlbatrossDocument) -> String {
        var parts = [
            document.kind.title,
            document.updatedAt.formatted(.relative(presentation: .named)),
        ]
        if document.google != nil { parts.append("Google synced") }
        return parts.joined(separator: ", ")
    }

    private func fileDetail(_ item: CloudFileItem) -> String {
        var parts: [String] = []
        if let date = item.modifiedAt { parts.append(date.formatted(.relative(presentation: .named))) }
        return parts.isEmpty ? (item.isFolder ? "Folder" : "File") : parts.joined(separator: ", ")
    }

    private func cloudSymbol(_ item: CloudFileItem) -> String {
        switch item.mimeType {
        case "application/vnd.google-apps.document": "doc.text"
        case "application/vnd.google-apps.spreadsheet": "tablecells"
        case "application/vnd.google-apps.presentation": "rectangle.on.rectangle.angled"
        default: "doc"
        }
    }

    private func tint(_ kind: AlbatrossDocumentKind) -> Color {
        switch kind {
        case .doc: .blue
        case .sheet: .green
        case .deck: .orange
        }
    }

    private static let googleNativeTypes: Set<String> = [
        "application/vnd.google-apps.document",
        "application/vnd.google-apps.spreadsheet",
        "application/vnd.google-apps.presentation",
    ]
}

private struct CloudFolderRoute: Hashable {
    let id: String
    let name: String
}

#if os(iOS)
private struct OpenInPlaceDocumentPicker: UIViewControllerRepresentable {
    let onPick: ([URL]) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onPick: onPick)
    }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(
            forOpeningContentTypes: [.item],
            asCopy: false
        )
        picker.allowsMultipleSelection = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(
        _ uiViewController: UIDocumentPickerViewController,
        context: Context
    ) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let onPick: ([URL]) -> Void

        init(onPick: @escaping ([URL]) -> Void) {
            self.onPick = onPick
        }

        func documentPicker(
            _ controller: UIDocumentPickerViewController,
            didPickDocumentsAt urls: [URL]
        ) {
            onPick(urls)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            onPick([])
        }

        deinit {}
    }
}
#endif

private enum CloudBrowseOutcome: Sendable {
    case success(Int, [CloudFileItem])
    case failure(String, String)
    case cancelled
}

private struct LocationChip: View {
    @Environment(AppEnvironment.self) private var environment
    let title: String
    let symbol: String
    let selected: Bool
    var warning = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            name
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(selected ? environment.theme.accentColor.opacity(0.14) : Color.secondary.opacity(0.08))
                .foregroundStyle(
                    warning ? Color.orange : selected ? environment.theme.accentColor : Color.primary
                )
                .clipShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Words only on the phone, as in Mail. The Mac also has a symbol.
    @ViewBuilder private var name: some View {
        #if os(macOS)
        Label(title, systemImage: warning ? "exclamationmark.triangle" : symbol)
        #else
        if warning {
            Label(title, systemImage: "exclamationmark.triangle")
        } else {
            Text(title)
        }
        #endif
    }
}

private struct FileRow: View {
    let symbol: String
    let title: String
    let detail: String
    let tint: Color

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(tint)
                .frame(width: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .contentShape(.rect)
        .frame(minHeight: 48)
    }
}

private struct FileGridSection<Content: View>: View {
    let title: String
    let content: Content

    init(title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.headline)
            LazyVGrid(
                columns: [
                    GridItem(.adaptive(minimum: 144, maximum: 220), spacing: 12),
                ],
                spacing: 12
            ) {
                content
            }
        }
    }
}

private struct FileGridTile: View {
    let symbol: String
    let title: String
    let detail: String
    let tint: Color
    let isFolder: Bool
    var thumbnailURL: URL? = nil
    /// A thumbnail that failed shows the file's icon instead of a spinner
    /// that never ends (F5).
    @State private var thumbnailFailed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(tint.opacity(isFolder ? 0.16 : 0.08))
                if let thumbnailURL, !thumbnailFailed {
                    // Kingfisher keeps the image in its cache, so a scroll
                    // does not read it again.
                    KFImage(thumbnailURL)
                        .onFailure { _ in thumbnailFailed = true }
                        .placeholder { ProgressView() }
                        .fade(duration: 0.15)
                        .resizable()
                        .scaledToFill()
                        .clipShape(.rect(cornerRadius: 12))
                } else {
                    Image(systemName: symbol)
                        .font(.system(size: isFolder ? 34 : 30, weight: .regular))
                        .foregroundStyle(tint)
                }
            }
            .aspectRatio(1.45, contentMode: .fit)
            .clipped()
            Text(title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(2)
            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
