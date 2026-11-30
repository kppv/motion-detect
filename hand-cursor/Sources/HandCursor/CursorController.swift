import AppKit
import CoreGraphics

/// Pinch between the thumb tip and another fingertip: distance / palm size, with hysteresis and debouncing.
struct PinchDetector {
    /// Press below / release above these ratios (thumb–finger distance divided by palm size).
    var on: Double
    var off: Double
    /// A new state must persist this long (s) before it is accepted.
    var pressDelay = 0.06
    var releaseDelay = 0.10
    /// Smoothing of the ratio, 0..1 (1 = none).
    var smoothing = 0.5

    private(set) var active = false
    private(set) var ratio: Double = .nan
    private var pendingSince: Double?

    init(on: Double, off: Double) {
        self.on = on
        self.off = off
    }

    /// Returns +1 on press, −1 on release, 0 otherwise. A nil ratio (joints not visible) changes nothing.
    mutating func update(_ raw: Double?, at time: Double) -> Int {
        guard let raw else { return 0 }
        ratio = ratio.isNaN ? raw : ratio + (raw - ratio) * smoothing
        let want = active ? ratio < off : ratio < on
        if want == active {
            pendingSince = nil
            return 0
        }
        if pendingSince == nil { pendingSince = time }
        if time - pendingSince! >= (want ? pressDelay : releaseDelay) {
            active = want
            pendingSince = nil
            return want ? 1 : -1
        }
        return 0
    }

    mutating func reset() {
        active = false
        ratio = .nan
        pendingSince = nil
    }
}

enum TrackState: Equatable {
    case paused, noHand, tracking, pressed
}

/// Turns hand frames into a hand cursor, clicks and drags.
///
/// Two modes:
///  - separate cursor (default): the hand has its own cursor drawn by the overlay; the system pointer
///    stays with the trackpad. A pinch clicks at the hand cursor: the system pointer jumps there for
///    the click (or for the whole drag) and comes back afterwards;
///  - system pointer: the hand moves the macOS pointer itself.
final class CursorController {
    // ---------- Tuning ----------

    /// Part of the camera frame (normalized, mirrored, origin top left) mapped to the whole screen:
    /// the hand rarely reaches the frame edges, and tracking is poor there.
    static let activeRegion = CGRect(x: 0.15, y: 0.10, width: 0.70, height: 0.65)
    /// Pointer smoothing in screen points (One Euro): `minCutoff` is the cutoff at rest (lower = steadier
    /// when the hand is still), `beta` how fast smoothing fades as the hand speeds up (higher = less lag).
    static let minCutoff = 0.35
    static let beta = 0.004
    /// While pinched, the cursor stays put until the hand moves this far (points): then it is a drag.
    static let dragThreshold: CGFloat = 28
    /// Successive clicks closer than this (s, points) become double / triple clicks.
    static let multiClickTime = 0.45
    static let multiClickDistance: CGFloat = 12
    /// As the fingers close the cursor slows down, so the pinch itself does not move it: full speed above
    /// this pinch ratio, `pinchSlowdown` of it at the press threshold.
    static let approachRatio = 0.5
    static let pinchSlowdown = 0.12
    /// A click lands where the cursor was this long (s) before the pinch was recognized,
    /// i.e. before the fingers started to close.
    static let clickRewind = 0.15
    /// Swipe: the open hand travels at least `swipeDistance` (fraction of the camera frame width)
    /// within `swipeWindow` seconds, mostly horizontally. Then nothing triggers for `swipeCooldown`,
    /// so bringing the hand back does not swipe the other way.
    static let swipeDistance = 0.20
    static let swipeWindow = 0.40
    static let swipeMaxSlope = 0.7
    static let swipeCooldown = 1.0
    /// A lost hand keeps its state this long (s), so a short tracking dropout does not release a drag.
    static let lostGrace = 0.3
    /// Pinch ratio drawn as a fully open hand cursor.
    static let openRatio = 0.9

    // ---------- Settings (any thread) ----------

    private let lock = NSLock()
    private var _enabled = true
    private var _separate = true
    private var _swipes = true
    var enabled: Bool {
        get { lock.withLock { _enabled } }
        set { lock.withLock { _enabled = newValue } }
    }
    /// The hand has its own cursor instead of moving the system pointer.
    var separateCursor: Bool {
        get { lock.withLock { _separate } }
        set { lock.withLock { _separate = newValue } }
    }
    /// Horizontal swipes switch desktops (Spaces).
    var swipesEnabled: Bool {
        get { lock.withLock { _swipes } }
        set { lock.withLock { _swipes = newValue } }
    }

    /// Called on the main thread when the state shown in the menu bar changes.
    var onState: ((TrackState) -> Void)?
    /// Called on the main thread with what the overlay should draw.
    var onOverlay: ((OverlayState) -> Void)?

    // ---------- State (camera queue) ----------

    private var state: TrackState = .noHand {
        didSet {
            if state != oldValue {
                let s = state
                DispatchQueue.main.async { self.onState?(s) }
            }
        }
    }
    private var filter = OneEuro2D(minCutoff: minCutoff, beta: beta)
    private var lastRatioLog = 0.0
    /// Recent cursor positions for `clickRewind` and for undoing the cursor travel of a swipe.
    private var history: [(time: Double, point: CGPoint)] = []
    /// Recent hand positions (normalized camera coordinates) for swipe detection.
    private var track: [(time: Double, point: CGPoint)] = []
    private var swipeBlockedUntil = 0.0
    private var lastNearMiss = 0.0
    private var left = PinchDetector(on: 0.22, off: 0.34)
    private var right = PinchDetector(on: 0.22, off: 0.34)
    /// The hand cursor (in system-pointer mode it is the system pointer).
    private var hand: CGPoint = NSEvent.mouseLocationCG
    private var downAt: CGPoint = .zero
    private var dragging = false
    /// Where the system pointer was before a pinch borrowed it (separate-cursor mode).
    private var savedPointer: CGPoint?
    private var rightFlash = 0.0
    private var clickCount: Int64 = 1
    private var lastClickTime = 0.0
    private var lastClickPos = CGPoint.zero
    private var lostSince: Double?
    private var lastMode = true
    private let source = CGEventSource(stateID: .hidSystemState)
    /// Keyboard shortcuts go through their own private source: modifiers set on them (Control for
    /// desktop switching) must not leak into the shared state, or later clicks become Control-clicks,
    /// which macOS treats as right clicks.
    private let keySource = CGEventSource(stateID: .privateState)
    private let debug = ProcessInfo.processInfo.environment["HAND_CURSOR_DEBUG"] != nil
    private var lastDebug = 0.0

    /// Called on the camera queue.
    func handle(_ frame: HandFrame?) {
        let now = CACurrentMediaTime()
        let separate = separateCursor
        if separate != lastMode {
            releaseButtons()
            lastMode = separate
            hand = NSEvent.mouseLocationCG
        }
        guard enabled else {
            releaseButtons()
            state = .paused
            publish(OverlayState())
            return
        }
        guard let frame, let anchor = Self.anchor(frame) else {
            if lostSince == nil { lostSince = now }
            if now - lostSince! > Self.lostGrace {
                releaseButtons()
                filter.reset()
                history.removeAll()
                track.removeAll()
                left.reset()
                right.reset()
                state = .noHand
                publish(OverlayState())
            }
            return
        }
        lostSince = nil
        if !separate && (state == .noHand || state == .paused) {
            hand = NSEvent.mouseLocationCG // start from wherever the pointer is now
        }
        if swipesEnabled && detectSwipe(anchor, now) {
            return
        }

        let pos = filter.filter(Self.toScreen(anchor), at: now)
        if state == .noHand || state == .paused { hand = separate ? pos : hand }
        let leftEdge = left.update(Self.ratio(frame, .thumbTip, .indexTip), at: now)
        // Thumb + middle only counts while the index is clearly apart, so one pinch is not read as both.
        let middleRatio = left.active || left.ratio < left.off ? nil : Self.ratio(frame, .thumbTip, .middleTip)
        let rightEdge = right.update(middleRatio, at: now)

        if leftEdge != 0 { Log.write(leftEdge == 1 ? "pinch PRESS ratio \(fmt(left.ratio))" : "pinch release ratio \(fmt(left.ratio))") }
        if rightEdge == 1 { Log.write("right click ratio \(fmt(right.ratio))") }
        if now - lastRatioLog > 1 {
            lastRatioLog = now
            Log.write("index \(fmt(left.ratio))\(left.active ? "*" : "") middle \(fmt(right.ratio)) hand \(Int(hand.x)),\(Int(hand.y))")
        }

        if leftEdge == 1 {
            // click where the cursor was before the fingers started closing
            if let past = history.first(where: { $0.time >= now - Self.clickRewind }) { hand = past.point }
            downAt = hand
            dragging = false
            let multi =
                now - lastClickTime < Self.multiClickTime && downAt.distance(to: lastClickPos) < Self.multiClickDistance
            clickCount = multi ? min(clickCount + 1, 3) : 1
            borrowPointer(separate)
            post(.leftMouseDown, at: hand, button: .left)
        }

        if left.active {
            if !dragging && pos.distance(to: downAt) > Self.dragThreshold { dragging = true }
            if dragging {
                hand = pos
                post(.leftMouseDragged, at: hand, button: .left)
            }
            state = .pressed
        } else {
            if leftEdge == -1 {
                post(.leftMouseUp, at: hand, button: .left)
                lastClickTime = now
                lastClickPos = hand
                returnPointer()
            }
            if rightEdge == 1 {
                borrowPointer(separate)
                post(.rightMouseDown, at: hand, button: .right)
                post(.rightMouseUp, at: hand, button: .right)
                returnPointer()
                rightFlash = now
            }
            // Closing fingers slow the cursor down; it catches up when they open again.
            let r = left.ratio.isNaN ? 1 : left.ratio
            let k = min(1, max(0, (r - left.on) / (Self.approachRatio - left.on)))
            let gain = Self.pinchSlowdown + (1 - Self.pinchSlowdown) * k
            let next = CGPoint(x: hand.x + (pos.x - hand.x) * gain, y: hand.y + (pos.y - hand.y) * gain)
            if next.distance(to: hand) > 0.5 {
                hand = next
                if !separate { post(.mouseMoved, at: hand, button: .left) }
            }
            state = .tracking
        }

        history.append((now, hand))
        while let first = history.first, first.time < now - 0.5 { history.removeFirst() }

        // Overlay: the hand cursor ring.
        if separate {
            let ratio = left.ratio.isNaN ? Self.openRatio : left.ratio
            publish(OverlayState(
                visible: true,
                position: hand,
                closeness: min(1, max(0, 1 - (ratio - left.on) / (Self.openRatio - left.on))),
                pinched: left.active,
                rightClick: now - rightFlash < 0.25
            ))
        } else {
            publish(OverlayState())
        }

        if debug && now - lastDebug > 0.2 {
            lastDebug = now
            print(String(format: "index %.2f%@  middle %.2f%@  hand %4.0f,%4.0f",
                         left.ratio, left.active ? "*" : " ", right.ratio, right.active ? "*" : " ",
                         hand.x, hand.y))
        }
    }

    /// A fast horizontal move of the open hand switches desktops. Returns true when it fired.
    private func detectSwipe(_ anchor: CGPoint, _ now: Double) -> Bool {
        track.append((now, anchor))
        while let first = track.first, first.time < now - Self.swipeWindow { track.removeFirst() }
        guard now >= swipeBlockedUntil, !left.active, !(left.ratio < Self.approachRatio),
            let start = track.first, now - start.time > 0.08
        else { return false }
        let dx = anchor.x - start.point.x
        let dy = anchor.y - start.point.y
        guard abs(dx) >= Self.swipeDistance, abs(dy) <= abs(dx) * Self.swipeMaxSlope else {
            // log near misses (at most twice a second) to tune the thresholds
            if abs(dx) >= Self.swipeDistance * 0.6 && now - lastNearMiss > 0.5 {
                lastNearMiss = now
                Log.write("swipe near miss dx \(fmt(dx)) dy \(fmt(dy)) in \(fmt(now - start.time))s")
            }
            return false
        }

        // Like a trackpad: moving the hand left brings in the desktop on the right.
        let toRight = dx < 0
        Log.write("swipe \(toRight ? "left → next desktop" : "right → previous desktop") dx \(fmt(dx))")
        switchDesktop(toRight: toRight)
        swipeBlockedUntil = now + Self.swipeCooldown
        track.removeAll()
        // The cursor flew along with the swipe: put it back where it was before.
        if let before = history.first(where: { $0.time >= start.time - 0.05 }) {
            hand = before.point
            if !separateCursor { post(.mouseMoved, at: hand, button: .left) }
        }
        filter.reset()
        return true
    }

    /// Presses ⌃← / ⌃→, the standard "Move left/right a space" shortcuts (Mission Control).
    private func switchDesktop(toRight: Bool) {
        let key: CGKeyCode = toRight ? 0x7C : 0x7B // right / left arrow
        // Arrow keys from a real keyboard carry the Fn and numeric-pad flags; the shortcut matches those.
        let flags: CGEventFlags = [.maskControl, .maskSecondaryFn, .maskNumericPad]
        for down in [true, false] {
            guard let e = CGEvent(keyboardEventSource: keySource, virtualKey: key, keyDown: down) else { continue }
            e.flags = down ? flags : [.maskSecondaryFn, .maskNumericPad]
            e.post(tap: .cghidEventTap)
        }
    }

    /// Releases a held button (hand lost, paused, mode switch or quitting).
    func releaseButtons() {
        if left.active {
            post(.leftMouseUp, at: hand, button: .left)
            left.reset()
            returnPointer()
        }
        dragging = false
    }

    /// Separate-cursor mode: remember where the system pointer is before a click moves it.
    private func borrowPointer(_ separate: Bool) {
        if separate && savedPointer == nil { savedPointer = NSEvent.mouseLocationCG }
    }

    /// Puts the system pointer back where it was before the click.
    private func returnPointer() {
        guard let p = savedPointer else { return }
        savedPointer = nil
        post(.mouseMoved, at: p, button: .left)
    }

    private var lastPublished = OverlayState()
    private func publish(_ s: OverlayState) {
        if !s.visible && !lastPublished.visible { return }
        lastPublished = s
        DispatchQueue.main.async { self.onOverlay?(s) }
    }

    private func post(_ type: CGEventType, at p: CGPoint, button: CGMouseButton) {
        guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
        else { return }
        e.flags = [] // never inherit a modifier: Control + click would be a right click
        if type != .mouseMoved {
            let isRight = type == .rightMouseDown || type == .rightMouseUp
            e.setIntegerValueField(.mouseEventClickState, value: isRight ? 1 : clickCount)
        }
        e.post(tap: .cghidEventTap)
    }

    // ---------- Geometry ----------

    /// The point that drives the cursor: the knuckles. Unlike the fingertips they barely move when the
    /// fingers close, so pinching does not shift the cursor. Falls back to the wrist.
    private static func anchor(_ f: HandFrame) -> CGPoint? {
        let knuckles = [Joint.indexMCP, .middleMCP, .ringMCP, .littleMCP].compactMap { f.joints[$0] }
        if knuckles.count >= 2 {
            let s = knuckles.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x, y: $0.y + $1.y) }
            return CGPoint(x: s.x / CGFloat(knuckles.count), y: s.y / CGFloat(knuckles.count))
        }
        return f.joints[.wrist]
    }

    /// Thumb–finger distance divided by palm size (wrist → middle knuckle), in square pixels.
    private static func ratio(_ f: HandFrame, _ a: Joint, _ b: Joint) -> Double? {
        guard let pa = f.joints[a], let pb = f.joints[b], let w = f.joints[.wrist], let m = f.joints[.middleMCP]
        else { return nil }
        let d = { (p: CGPoint, q: CGPoint) in hypot((p.x - q.x) * f.aspect, p.y - q.y) }
        let palm = d(w, m)
        return palm > 1e-4 ? d(pa, pb) / palm : nil
    }

    /// Normalized camera point → global screen point (main display, origin top left).
    private static func toScreen(_ p: CGPoint) -> CGPoint {
        let r = activeRegion
        let u = min(1, max(0, (p.x - r.minX) / r.width))
        let v = min(1, max(0, (p.y - r.minY) / r.height))
        let b = CGDisplayBounds(CGMainDisplayID())
        return CGPoint(x: b.minX + u * (b.width - 1), y: b.minY + v * (b.height - 1))
    }
}

private func fmt(_ v: Double) -> String { v.isNaN ? "-" : String(format: "%.2f", v) }

extension CGPoint {
    func distance(to p: CGPoint) -> CGFloat { hypot(x - p.x, y - p.y) }
}

extension NSEvent {
    /// Current pointer position in CoreGraphics coordinates (origin at the top left of the main display).
    static var mouseLocationCG: CGPoint {
        CGEvent(source: nil)?.location ?? .zero
    }
}
