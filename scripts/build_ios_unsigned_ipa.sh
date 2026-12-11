#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECT="ios/App/App.xcodeproj"
INFO_PLIST="ios/App/App/Info.plist"
ASSET_DIR="ios/App/App/Assets.xcassets/AppIcon.appiconset"
DERIVED_DATA="$ROOT/build/ios/DerivedData"
IPA_DIR="$ROOT/build/ios/ipa"
APP_PATH="$DERIVED_DATA/Build/Products/Release-iphoneos/App.app"

if [[ ! -d "$PROJECT" ]]; then
  echo "ERROR: iOS project not found: $PROJECT" >&2
  exit 1
fi

if [[ ! -f "$INFO_PLIST" ]]; then
  echo "ERROR: Info.plist not found: $INFO_PLIST" >&2
  exit 1
fi

# Microphone access is needed for voice messages and audio calls.
if ! /usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$INFO_PLIST" >/dev/null 2>&1; then
  /usr/libexec/PlistBuddy -c 'Add :NSMicrophoneUsageDescription string NEXT CHAT использует микрофон для голосовых сообщений и аудиозвонков.' "$INFO_PLIST"
fi

# Use the existing NEXT CHAT icon for the native iPhone app.
mkdir -p "$ASSET_DIR"
cp "$ROOT/resources/ios/AppIcon.appiconset/AppIcon.png" "$ASSET_DIR/AppIcon.png"
cp "$ROOT/resources/ios/AppIcon.appiconset/Contents.json" "$ASSET_DIR/Contents.json"

# Build for real iPhone devices without a provisioning profile or certificate.
xcodebuild \
  -project "$PROJECT" \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$DERIVED_DATA" \
  CODE_SIGN_IDENTITY='' \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  build

if [[ ! -d "$APP_PATH" ]]; then
  echo "ERROR: Xcode did not produce the expected app: $APP_PATH" >&2
  exit 1
fi

mkdir -p "$IPA_DIR/Payload"
rm -rf "$IPA_DIR/Payload/App.app"
/usr/bin/ditto "$APP_PATH" "$IPA_DIR/Payload/App.app"

# Keep the artifact unsigned. i4Tools signs it locally for the target iPhone.
rm -rf "$IPA_DIR/Payload/App.app/_CodeSignature"
rm -f "$IPA_DIR/Payload/App.app/embedded.mobileprovision"

if [[ -f "$IPA_DIR/NEXT-CHAT-unsigned.ipa" ]]; then
  rm -f "$IPA_DIR/NEXT-CHAT-unsigned.ipa"
fi
(
  cd "$IPA_DIR"
  /usr/bin/zip -qry NEXT-CHAT-unsigned.ipa Payload
)

/usr/bin/unzip -t "$IPA_DIR/NEXT-CHAT-unsigned.ipa"
echo "IPA_READY=$IPA_DIR/NEXT-CHAT-unsigned.ipa"
