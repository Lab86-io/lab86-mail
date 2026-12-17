import CoreGraphics
import Foundation

#if os(iOS)
// Only destinations participate in a hold. Creation, Settings, and other
// commands are separate buttons, never targets on the way past a row.
enum SidebarDestination: Hashable, Identifiable {
    case primary(PrimaryTab)
    case mailLabel(id: String, name: String)
    case area(id: String, name: String)

    var id: String {
        switch self {
        case .primary(let tab): "primary.\(tab.rawValue)"
        case .mailLabel(let id, _): "label.\(id)"
        case .area(let id, _): "area.\(id)"
        }
    }
}
#endif

/// Only the long press enters this state machine. A normal tap and the
/// scroll view's pan never depend on it. Geometry is in scroll content space.
struct SidebarScrub<Row: Hashable> {
    private var origin: CGPoint?
    private var moved = false
    private(set) var point: CGPoint?
    private(set) var target: Row?
    private(set) var lastRow: Row?

    var isHolding: Bool { origin != nil }

    mutating func begin(at location: CGPoint, frames: [Row: CGRect]) {
        cancel()
        guard let row = hit(location, frames) else { return }
        origin = location
        point = location
        target = row
        lastRow = row
    }

    /// A tick belongs to an actual crossing, never to the gap between rows.
    @discardableResult
    mutating func move(to location: CGPoint?, frames: [Row: CGRect]) -> Bool {
        guard let origin else { return false }
        point = location
        guard let location else {
            target = nil
            return false
        }
        if hypot(location.x - origin.x, location.y - origin.y) >= 6 { moved = true }
        target = hit(location, frames)
        guard let target, target != lastRow else { return false }
        lastRow = target
        return true
    }

    mutating func end(at location: CGPoint?, frames: [Row: CGRect]) -> Row? {
        defer { cancel() }
        guard moved, let location, let target, hit(location, frames) == target else { return nil }
        return target
    }

    mutating func cancel() {
        self = Self()
    }

    private func hit(_ location: CGPoint, _ frames: [Row: CGRect]) -> Row? {
        frames.first { $0.value.contains(location) }?.key
    }
}
