import Foundation

/// One Euro filter (Casiez et al., 2012): an adaptive low-pass filter for noisy pointer input.
/// When the signal moves slowly the cutoff is low and jitter is removed; when it moves fast the
/// cutoff rises, so there is little lag.
struct OneEuro1D {
    /// Cutoff at rest, Hz: lower = smoother when still.
    var minCutoff: Double
    /// How fast the cutoff grows with speed (per unit/s): higher = less lag when moving.
    var beta: Double
    /// Cutoff for the speed estimate, Hz.
    var dCutoff: Double = 1

    private var x: Double?
    private var dx: Double = 0
    private var t: Double = 0

    init(minCutoff: Double, beta: Double) {
        self.minCutoff = minCutoff
        self.beta = beta
    }

    private static func alpha(_ cutoff: Double, _ dt: Double) -> Double {
        let tau = 1 / (2 * Double.pi * cutoff)
        return 1 / (1 + tau / dt)
    }

    /// `value` at time `time` (seconds) → filtered value.
    mutating func filter(_ value: Double, at time: Double) -> Double {
        guard let prev = x else {
            x = value
            t = time
            return value
        }
        let dt = max(1e-3, time - t)
        t = time
        let rawDx = (value - prev) / dt
        dx += (rawDx - dx) * Self.alpha(dCutoff, dt)
        let cutoff = minCutoff + beta * abs(dx)
        let next = prev + (value - prev) * Self.alpha(cutoff, dt)
        x = next
        return next
    }

    mutating func reset() {
        x = nil
        dx = 0
    }
}

struct OneEuro2D {
    private var fx: OneEuro1D
    private var fy: OneEuro1D

    init(minCutoff: Double, beta: Double) {
        fx = OneEuro1D(minCutoff: minCutoff, beta: beta)
        fy = OneEuro1D(minCutoff: minCutoff, beta: beta)
    }

    mutating func filter(_ p: CGPoint, at time: Double) -> CGPoint {
        CGPoint(x: fx.filter(p.x, at: time), y: fy.filter(p.y, at: time))
    }

    mutating func reset() {
        fx.reset()
        fy.reset()
    }
}
