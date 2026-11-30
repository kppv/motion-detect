#!/bin/sh
# Builds a release binary and wraps it into build/HandCursor.app.
#
# Signing: uses the first "Apple Development" certificate in your keychain if there is one, so the
# signature stays the same across rebuilds and macOS keeps the Camera / Accessibility permissions.
# Without a certificate the app is signed ad-hoc, and macOS asks for the permissions again after
# every rebuild. Override with SIGN_IDENTITY="..." (or SIGN_IDENTITY=- for ad-hoc).
set -eu
cd "$(dirname "$0")/.."

swift build -c release
APP=build/HandCursor.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp .build/release/HandCursor "$APP/Contents/MacOS/HandCursor"
cp Resources/Info.plist "$APP/Contents/Info.plist"

if [ -z "${SIGN_IDENTITY:-}" ]; then
  SIGN_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' | head -n 1)
  [ -n "$SIGN_IDENTITY" ] || SIGN_IDENTITY=-
fi
codesign --force --sign "$SIGN_IDENTITY" "$APP"
echo "Built $APP (signed with: $([ "$SIGN_IDENTITY" = - ] && echo ad-hoc || echo "$SIGN_IDENTITY"))"
