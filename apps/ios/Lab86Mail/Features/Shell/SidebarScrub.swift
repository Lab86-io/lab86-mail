import CoreGraphics
import Foundation

#if os(iOS)
// Only destinations participate in a glide. Creation, Settings, and other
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

/// Decide once from the touch-down row. Crossing the icon column during
/// an ordinary scroll must never turn it into a selection.
struct SidebarContact {
    enum Motion { case wait, glide, hold, yieldToSystem }

    static let holdDelay: TimeInterval = 0.30

    let origin: CGPoint
    private let allowsGlide: Bool

    init?(at point: CGPoint, row: CGRect?, scrollable: Bool, rightToLeft: Bool) {
        guard let row, row.contains(point) else { return nil }
        origin = point
        let leadingDistance = rightToLeft ? row.maxX - point.x : point.x - row.minX
        allowsGlide = !scrollable || leadingDistance <= 48
    }

    func motion(to point: CGPoint, elapsed: TimeInterval = 0) -> Motion {
        // A move can be delivered before the hold timer on a busy main thread.
        // Use the actual touch timestamps to give both paths the same cutoff.
        if elapsed >= Self.holdDelay { return .hold }
        let dx = abs(point.x - origin.x)
        let dy = abs(point.y - origin.y)
        if allowsGlide, dy >= 6, dy > dx { return .glide }
        // Allow a little finger drift while settling into a hold. A regular
        // swipe still releases the scroll view as soon as it crosses this slop.
        return max(dx, dy) < 12 ? .wait : .yieldToSystem
    }
}

/// Only an intentional glide or a long press enters this state machine.
/// All hit tests use scroll content coordinates.
struct SidebarScrub<Row: Hashable> {
    private var origin: CGPoint?
    enum Trigger { case glide, hold }

    private var trigger: Trigger = .hold
    private var moved = false
    private(set) var point: CGPoint?
    private(set) var target: Row?
    private(set) var lastRow: Row?

    var isHolding: Bool { origin != nil }

    mutating func begin(at location: CGPoint, frames: [Row: CGRect], trigger: Trigger = .hold) {
        cancel()
        guard let row = hit(location, frames) else { return }
        self.trigger = trigger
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
        // A small swipe within a single row must not accidentally open it.
        // A deliberate hold can still pick its original row after moving.
        if trigger == .hold, hypot(location.x - origin.x, location.y - origin.y) >= 6 { moved = true }
        target = hit(location, frames)
        guard let target, target != lastRow else { return false }
        moved = true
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
