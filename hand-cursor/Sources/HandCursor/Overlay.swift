import AppKit
import QuartzCore

/// What the hand cursor overlay shows. Positions in CoreGraphics global coordinates
/// (origin at the top left of the main display).
struct OverlayState {
    var visible = false
    var position = CGPoint.zero
    /// 0 open … 1 pinched.
    var closeness: Double = 0
    var pinched = false
    var rightClick = false
}

/// The primary display (with the menu bar): its top-left corner is the origin of CoreGraphics
/// global coordinates, its bottom-left corner the origin of Cocoa ones.
private var primaryScreen: NSScreen? { NSScreen.screens.first }

/// A transparent, click-through window over the primary display that draws the hand's own cursor.
final class OverlayWindow: NSWindow {
    private let ring = CAShapeLayer()
    private let fill = CAShapeLayer()
    private let root = CALayer()
    private var pulse = 0.0

    init() {
        let frame = primaryScreen?.frame ?? .zero
        super.init(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true // clicks go through to the apps below
        level = .screenSaver
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]

        let view = NSView(frame: NSRect(origin: .zero, size: frame.size))
        view.wantsLayer = true
        view.layer = root
        contentView = view

        fill.fillColor = NSColor(calibratedRed: 1, green: 0.75, blue: 0.35, alpha: 0.45).cgColor
        fill.shadowColor = NSColor.orange.cgColor
        fill.shadowOpacity = 0.9
        fill.shadowRadius = 14
        fill.shadowOffset = .zero
        ring.fillColor = nil
        ring.lineWidth = 3
        ring.shadowColor = NSColor.black.cgColor
        ring.shadowOpacity = 0.5
        ring.shadowRadius = 3
        ring.shadowOffset = .zero
        for l in [fill, ring] { root.addSublayer(l) }
    }

    /// Keeps the window over the primary display (resolution or arrangement may change).
    func fitToPrimaryScreen() {
        if let f = primaryScreen?.frame, f != frame { setFrame(f, display: false) }
    }

    func show(_ s: OverlayState) {
        CATransaction.begin()
        CATransaction.setDisableActions(true) // follow the hand without implicit animations
        defer { CATransaction.commit() }

        root.isHidden = !s.visible
        guard s.visible else { return }
        // CoreGraphics global (top-left origin, y down) → Cocoa global (bottom-left, y up) → window.
        let primaryHeight = primaryScreen?.frame.height ?? frame.height
        let p = CGPoint(x: s.position.x - frame.minX, y: primaryHeight - s.position.y - frame.minY)

        pulse += 0.25
        let open = 1 - s.closeness
        var r = 12 + open * 18
        if s.pinched { r = 11 + sin(pulse) * 1.5 }
        let circle = CGPath(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r), transform: nil)
        ring.path = circle
        ring.strokeColor =
            s.rightClick
            ? NSColor(calibratedRed: 0.45, green: 0.8, blue: 1, alpha: 1).cgColor
            : s.pinched
                ? NSColor(calibratedRed: 1, green: 0.72, blue: 0.3, alpha: 1).cgColor
                : NSColor(white: 1, alpha: 0.6 + 0.4 * s.closeness).cgColor
        fill.path = circle
        fill.isHidden = !(s.pinched || s.rightClick)
        fill.fillColor =
            s.rightClick
            ? NSColor(calibratedRed: 0.45, green: 0.8, blue: 1, alpha: 0.45).cgColor
            : NSColor(calibratedRed: 1, green: 0.75, blue: 0.35, alpha: 0.45).cgColor
    }
}
