# Hand Cursor

Control the macOS pointer with your hand through the webcam. A small menu bar app built on Apple's
Vision framework (`VNDetectHumanHandPoseRequest`, 21 hand joints, runs on the Neural Engine).
Everything is processed on your Mac; the video is never stored or sent anywhere.

## Download

Get `HandCursor-<version>.zip` from the
[latest release](https://github.com/kppv/motion-detect/releases?q=hand-cursor), unzip it and move
**Hand Cursor** to Applications. The app is signed with a Developer ID and notarized by Apple, and
runs on Apple Silicon and Intel Macs with macOS 14 or newer.

## Two cursors

By default the hand gets **its own cursor**: a ring drawn over all windows (click-through) that
follows your knuckles. The ring shrinks as the fingers close and turns gold when they pinch, so
you can see the pinch before it clicks. The system pointer stays with the trackpad; a pinch
clicks at the hand cursor — the system pointer jumps there for the click (or for the whole drag) and
comes back.

Untick **Hand has its own cursor** in the menu to let the hand move the system pointer instead.

## Gestures

| Gesture | Action |
| --- | --- |
| Move your hand | The hand cursor follows your knuckles. They stay still when the fingers close, the cursor slows down as they approach, and the click lands where the cursor was just before the pinch, so clicks land where you aim |
| Pinch thumb + index | Click |
| Pinch, hold and move | Drag |
| Two quick pinches | Double click |
| Pinch thumb + middle | Right click |
| Quick swipe of the open hand left / right | Next / previous desktop (like a trackpad swipe) |
| Hand out of view | The pointer is left alone, so the trackpad works as usual |

**⌃⌥H** pauses and resumes hand control from any app; the menu bar icon shows the state.

Desktop switching presses **⌃←** / **⌃→**, the standard "Move left/right a space" shortcuts. They are
on by default; if you disabled them, re-enable them in System Settings → Keyboard → Keyboard
Shortcuts → Mission Control. Swipes can be turned off in the menu.

## Build and run

Requires macOS 14+ and Xcode (or the Swift toolchain).

```bash
./scripts/bundle.sh        # → build/HandCursor.app
open build/HandCursor.app
```

On first launch macOS asks for two permissions:

1. **Camera** — to see your hand.
2. **Accessibility** (System Settings → Privacy & Security → Accessibility) — to move the pointer and
   click. Until it is granted, mouse events are silently dropped; the menu has a shortcut to the
   settings page.

`bundle.sh` signs with your "Apple Development" certificate if the keychain has one, so the
permissions survive rebuilds. Without a certificate the app is signed ad-hoc and macOS treats every
rebuild as a new app: remove the old Hand Cursor entry in Accessibility and allow it again.

## Releasing

```bash
./scripts/release.sh   # → build/release/HandCursor-<version>.zip (universal, signed, notarized)
```

It needs a "Developer ID Application" certificate in the keychain and notarization credentials saved
with `xcrun notarytool store-credentials hand-cursor-notary` (see the script header). The version
comes from `CFBundleShortVersionString` in `Resources/Info.plist`.

## Tuning and debugging

Constants at the top of `Sources/HandCursor/CursorController.swift`:

- `activeRegion` — part of the camera frame mapped to the whole screen (smaller = less hand travel).
- `minCutoff`, `beta` — pointer smoothing (One Euro filter): lower `minCutoff` = steadier when
  still, higher `beta` = less lag when moving.
- `dragThreshold` — how far a pinched hand must move before a click turns into a drag.
- `approachRatio`, `pinchSlowdown`, `clickRewind` — how the cursor steadies itself while you pinch.
- `swipeDistance`, `swipeWindow`, `swipeMaxSlope`, `swipeCooldown` — swipe sensitivity.
- Pinch thresholds — `PinchDetector(on:off:)`: thumb–finger distance divided by palm size.

Run the binary from a terminal with `HAND_CURSOR_DEBUG=1` to print pinch ratios and the pointer
position:

```bash
HAND_CURSOR_DEBUG=1 build/HandCursor.app/Contents/MacOS/HandCursor
```

(Launched this way, macOS attributes the camera and Accessibility permissions to the terminal app.)

## Structure

| File | Purpose |
| --- | --- |
| `HandTracker.swift` | Camera capture + Vision hand pose |
| `CursorController.swift` | Cursor mapping, smoothing, pinch detection, mouse events |
| `Overlay.swift` | Click-through window that draws the hand cursor |
| `OneEuro.swift` | One Euro filter |
| `App.swift`, `main.swift` | Menu bar app, permissions, hotkey |
