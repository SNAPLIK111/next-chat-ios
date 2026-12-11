#!/bin/bash
set -euo pipefail
PROJECT="ios/App/App.xcodeproj"
SCHEME="App"
ARCHIVE="build/ios/NEXT-CHAT.xcarchive"
OUT_DIR="build/ios/ipa"
PAYLOAD="build/ios/Payload"
IPA="$OUT_DIR/NEXT-CHAT-unsigned.ipa"

if [[ ! -d "$PROJECT" ]]; then
  echo "Xcode project not found: $PROJECT" >&2
  exit 1
fi
rm -rf "$ARCHIVE" "$PAYLOAD" "$OUT_DIR"
mkdir -p "$OUT_DIR" "$PAYLOAD"
xcodebuild \
  -project "$PROJECT" \
  -scheme "$SCHEME" \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY='' \
  archive
APP="$ARCHIVE/Products/Applications/App.app"
if [[ ! -d "$APP" ]]; then
  echo "Archived App.app not found: $APP" >&2
  exit 1
fi
cp -R "$APP" "$PAYLOAD/"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$PAYLOAD" "$IPA"
# iOS expects Payload/App.app at the archive root; ensure the zip contains that path.
if ! /usr/bin/unzip -l "$IPA" | grep -q 'Payload/App.app/Info.plist'; then
  echo "IPA archive structure is invalid" >&2
  exit 1
fi
rm -rf "$PAYLOAD"
echo "Unsigned IPA created: $IPA"
