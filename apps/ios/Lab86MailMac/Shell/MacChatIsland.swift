import AppKit
import Observation
import SwiftUI

// The conversation inside the corner panel, in a hosting view of its own.
//
// Two reasons. First, SwiftUI gives the toolbar items of every view in a
// window to that window: the chat's own New chat, History, and voice buttons
// appeared in the main toolbar each time the panel opened. A nested hosting
// view does not manage the window, so they stay out. Second, the shell keeps
// this view while the panel is closed, so a half-written message is still
// there after Escape.
@MainActor
@Observable
final class MacChatIsland {
    /// The scene phase of the main window. A nested hosting view has no
    /// scene, and the chat stops its voice by this value.
    var scenePhase: ScenePhase = .active

    @ObservationIgnored private var hosting: NSHostingView<AnyView>?
    @ObservationIgnored private weak var shownModel: AssistantChatModel?

    func view(model: AssistantChatModel, environment: AppEnvironment) -> NSView {
        if let hosting, shownModel === model { return hosting }
        let root = AnyView(MacChatIslandRoot(island: self, environment: environment, model: model))
        shownModel = model
        if let hosting {
            hosting.rootView = root
            return hosting
        }
        let view = NSHostingView(rootView: root)
        view.sceneBridgingOptions = []
        // The panel gives the size, and the panel is inside the window's safe
        // area already.
        view.sizingOptions = []
        view.safeAreaRegions = []
        hosting = view
        return view
    }

    /// Sign-out: the draft of one person does not stay for the next.
    func clear() {
        hosting?.removeFromSuperview()
        hosting = nil
        shownModel = nil
    }
}

private struct MacChatIslandRoot: View {
    let island: MacChatIsland
    let environment: AppEnvironment
    let model: AssistantChatModel

    var body: some View {
        NavigationStack {
            AssistantChatView(model: model)
        }
        .onExitCommand { environment.navigation.chatPanelPresented = false }
        .tint(environment.theme.accentColor)
        .environment(environment)
        .environment(\.scenePhase, island.scenePhase)
    }
}

struct MacChatIslandView: NSViewRepresentable {
    let island: MacChatIsland
    let model: AssistantChatModel
    let environment: AppEnvironment

    func makeNSView(context: Context) -> MacChatIslandContainer {
        MacChatIslandContainer()
    }

    func updateNSView(_ container: MacChatIslandContainer, context: Context) {
        container.show(island.view(model: model, environment: environment), conversation: ObjectIdentifier(model))
    }
}

/// Holds the kept hosting view, and gives its field the keyboard when the
/// panel opens and when another conversation takes the panel.
final class MacChatIslandContainer: NSView {
    private(set) var conversation: ObjectIdentifier?

    func show(_ content: NSView, conversation next: ObjectIdentifier) {
        let changed = conversation != nil && conversation != next
        conversation = next
        if changed { focusSoon() }
        guard content.superview !== self else { return }
        content.frame = bounds
        content.autoresizingMask = [.width, .height]
        addSubview(content)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil { focusSoon() }
    }

    private func focusSoon() {
        // The fields of the hosted view exist after its first layout.
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(80))
            self?.focusComposer()
        }
    }

    private func focusComposer() {
        guard let window else { return }
        if let current = window.firstResponder as? NSView, current.isDescendant(of: self) { return }
        guard let field = Self.lowestField(in: self) else { return }
        window.makeFirstResponder(field)
    }

    /// The editable field nearest to the foot of the panel: the composer.
    /// Fields inside the conversation, such as a form, are above it.
    static func lowestField(in root: NSView) -> NSView? {
        var best: (view: NSView, bottom: CGFloat)?
        func visit(_ view: NSView) {
            guard !view.isHidden else { return }
            if isEditable(view) {
                let frame = view.convert(view.bounds, to: root)
                let bottom = root.isFlipped ? -frame.maxY : frame.minY
                if best == nil || bottom < best!.bottom { best = (view, bottom) }
                return
            }
            view.subviews.forEach(visit)
        }
        visit(root)
        return best?.view
    }

    private static func isEditable(_ view: NSView) -> Bool {
        if let field = view as? NSTextField { return field.isEditable && field.isEnabled }
        if let text = view as? NSTextView { return text.isEditable }
        return false
    }
}
