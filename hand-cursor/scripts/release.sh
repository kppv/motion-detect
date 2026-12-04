#!/bin/sh
# Builds a distributable release: build/release/HandCursor-<version>.zip
#   - universal binary (Apple Silicon + Intel)
#   - signed with a "Developer ID Application" certificate, hardened runtime
#   - notarized by Apple and stapled, so it opens on any Mac without Gatekeeper warnings
#
# One-time setup:
#   1. Xcode → Settings → Accounts → Manage Certificates → + → Developer ID Application
#   2. xcrun notarytool store-credentials hand-cursor-notary \
#        --apple-id <your Apple ID> --team-id <team id> --password <app-specific password>
#      (app-specific password: account.apple.com → Sign-In and Security)
#
# Overrides: SIGN_IDENTITY="Developer ID Application: …", NOTARY_PROFILE=…, SKIP_NOTARIZE=1.
set -eu
cd "$(dirname "$0")/.."

VERSION=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' Resources/Info.plist)
PROFILE=${NOTARY_PROFILE:-hand-cursor-notary}
IDENTITY=${SIGN_IDENTITY:-$(security find-identity -v -p codesigning 2>/dev/null \
  | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -n 1)}
if [ -z "$IDENTITY" ]; then
  echo "No 'Developer ID Application' certificate in the keychain (see the setup notes in this script)." >&2
  exit 1
fi

echo "==> Building $VERSION (universal)"
swift build -c release --arch arm64 --arch x86_64
BIN="$(swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/HandCursor"

OUT=build/release
APP="$OUT/HandCursor.app"
ZIP="$OUT/HandCursor-$VERSION.zip"
rm -rf "$OUT"
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/HandCursor"
cp Resources/Info.plist "$APP/Contents/Info.plist"

echo "==> Signing with $IDENTITY"
codesign --force --options runtime --timestamp \
  --entitlements Resources/HandCursor.entitlements --sign "$IDENTITY" "$APP"
codesign --verify --strict --verbose=2 "$APP"

ditto -c -k --keepParent "$APP" "$ZIP"
if [ "${SKIP_NOTARIZE:-}" = 1 ]; then
  echo "==> Skipping notarization: $ZIP"
  exit 0
fi

echo "==> Notarizing (usually a few minutes)"
xcrun notarytool submit "$ZIP" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$APP"
rm "$ZIP"
ditto -c -k --keepParent "$APP" "$ZIP"
spctl --assess --type execute --verbose=2 "$APP"
echo "==> Done: $ZIP"
