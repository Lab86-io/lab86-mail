import AppKit
import SwiftUI

// Says if the window that holds a view is on screen. SwiftUI can keep the
// content of a closed window, so `onDisappear` alone is not proof that the
// window closed. The window itself is.
struct MacWindowWatch: NSViewRepresentable {
    let onChange: @MainActor (Bool) -> Void

    func makeNSView(context: Context) -> MacWindowWatchView {
        let view = MacWindowWatchView()
        view.onChange = onChange
        return view
    }

    func updateNSView(_ view: MacWindowWatchView, context: Context) {
        view.onChange = onChange
    }

    static func dismantleNSView(_ view: MacWindowWatchView, coordinator: ()) {
        view.stop()
    }
}

final class MacWindowWatchView: NSView {
    var onChange: (@MainActor (Bool) -> Void)?
    private(set) var isOpen = false

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        guard let window else {
            report(false)
            return
        }
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didDeminiaturizeNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(windowOpened), name: name, object: window)
        }
        for name in [NSWindow.willCloseNotification, NSWindow.didMiniaturizeNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(windowLeft), name: name, object: window)
        }
        report(true)
    }

    func stop() {
        NotificationCenter.default.removeObserver(self)
        report(false)
    }

    @objc private func windowOpened() { report(true) }
    @objc private func windowLeft() { report(false) }

    private func report(_ open: Bool) {
        guard open != isOpen else { return }
        isOpen = open
        let onChange = onChange
        // The report can come inside a view update. The state changes after it.
        Task { @MainActor in onChange?(open) }
    }
}
