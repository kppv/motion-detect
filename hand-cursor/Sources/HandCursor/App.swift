import AVFoundation
import AppKit
import ApplicationServices

/// Menu bar app: shows the tracking state and lets you pause or quit.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let tracker = HandTracker()
    private let controller = CursorController()
    private var overlay: OverlayWindow!
    private let swipeItem = NSMenuItem(
        title: "Swipe to switch desktops", action: #selector(toggleSwipes), keyEquivalent: "")
    private let separateItem = NSMenuItem(
        title: "Hand has its own cursor", action: #selector(toggleSeparate), keyEquivalent: "")
    private var statusItem: NSStatusItem!
    private let enabledItem = NSMenuItem(title: "Control the pointer", action: #selector(toggleEnabled), keyEquivalent: "")
    private let stateItem = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private let accessItem = NSMenuItem(
        title: "Allow pointer control in Accessibility…", action: #selector(openAccessibility), keyEquivalent: "")
    private var hotkeyMonitors: [Any] = []
    private var lastTrusted: Bool?

    func applicationDidFinishLaunching(_ notification: Notification) {
        Log.reset()
        Log.write("launched \(Bundle.main.bundlePath)")
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        setIcon(.noHand)

        let menu = NSMenu()
        menu.addItem(stateItem)
        menu.addItem(.separator())
        enabledItem.target = self
        enabledItem.state = .on
        menu.addItem(enabledItem)
        separateItem.target = self
        separateItem.state = .on
        menu.addItem(separateItem)
        swipeItem.target = self
        swipeItem.state = .on
        menu.addItem(swipeItem)
        let hint = NSMenuItem(title: "Toggle anywhere: ⌃⌥H", action: nil, keyEquivalent: "")
        hint.isEnabled = false
        menu.addItem(hint)
        accessItem.target = self
        menu.addItem(accessItem)
        menu.addItem(.separator())
        let help = NSMenuItem(title: "How to use", action: nil, keyEquivalent: "")
        help.submenu = Self.helpMenu()
        menu.addItem(help)
        menu.addItem(NSMenuItem(title: "Quit Hand Cursor", action: #selector(quit), keyEquivalent: "q"))
        menu.items.last?.target = self
        statusItem.menu = menu

        overlay = OverlayWindow()
        overlay.orderFrontRegardless()
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.overlay.fitToPrimaryScreen() }

        controller.onState = { [weak self] s in self?.setIcon(s) }
        controller.onOverlay = { [weak self] s in self?.overlay.show(s) }
        tracker.onFrame = { [weak self] f in self?.controller.handle(f) }

        // ⌃⌥H toggles control from any app (global monitor) and from our own menu (local monitor).
        let toggle: (NSEvent) -> Void = { [weak self] e in
            if e.modifierFlags.intersection(.deviceIndependentFlagsMask) == [.control, .option],
                e.charactersIgnoringModifiers?.lowercased() == "h"
            {
                self?.toggleEnabled()
            }
        }
        if let m = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: toggle) { hotkeyMonitors.append(m) }
        if let m = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { toggle($0); return $0 }) {
            hotkeyMonitors.append(m)
        }

        checkAccessibility(prompt: true)
        startCamera()
    }

    private static func helpMenu() -> NSMenu {
        let m = NSMenu()
        for line in [
            "Move your hand — the cursor follows your knuckles",
            "The ring shrinks as your fingers close; gold = pinched",
            "Pinch thumb + index — click",
            "Pinch, hold and move — drag",
            "Two quick pinches — double click",
            "Pinch thumb + middle — right click",
            "Quick swipe left / right — next / previous desktop",
            "Hand out of view — the pointer is left alone",
        ] {
            let item = NSMenuItem(title: line, action: nil, keyEquivalent: "")
            item.isEnabled = false
            m.addItem(item)
        }
        return m
    }

    private func startCamera() {
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                Log.write("camera access: \(granted)")
                guard granted else {
                    self.stateItem.title = "No camera access — allow it in System Settings → Privacy"
                    return
                }
                do {
                    try self.tracker.start()
                } catch {
                    self.stateItem.title = "Camera error: \(error.localizedDescription)"
                }
            }
        }
    }

    /// Posting mouse events needs the Accessibility permission; without it they are silently dropped.
    @discardableResult
    private func checkAccessibility(prompt: Bool) -> Bool {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
        let trusted = AXIsProcessTrustedWithOptions(opts)
        if trusted != lastTrusted {
            lastTrusted = trusted
            Log.write("accessibility trusted: \(trusted)")
        }
        accessItem.isHidden = trusted
        return trusted
    }

    private func setIcon(_ s: TrackState) {
        let (symbol, text): (String, String) =
            switch s {
            case .paused: ("hand.raised.slash", "Paused")
            case .noHand: ("hand.raised", "No hand in view")
            case .tracking: ("hand.point.up.left", "Tracking your hand")
            case .pressed: ("hand.pinch", "Pinched")
            }
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: text)
        image?.isTemplate = true
        statusItem.button?.image = image
        stateItem.title = text
        if s != .paused { checkAccessibility(prompt: false) }
    }

    @objc private func toggleEnabled() {
        controller.enabled.toggle()
        enabledItem.state = controller.enabled ? .on : .off
        if !controller.enabled { setIcon(.paused) }
    }

    @objc private func toggleSwipes() {
        controller.swipesEnabled.toggle()
        swipeItem.state = controller.swipesEnabled ? .on : .off
    }

    @objc private func toggleSeparate() {
        controller.separateCursor.toggle()
        separateItem.state = controller.separateCursor ? .on : .off
    }

    @objc private func openAccessibility() {
        checkAccessibility(prompt: true)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func quit() {
        controller.enabled = false
        controller.releaseButtons()
        tracker.stop()
        NSApp.terminate(nil)
    }
}
