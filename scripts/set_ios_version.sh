#!/bin/bash
set -euo pipefail
PLIST="ios/App/App/Info.plist"
SHORT_VERSION="1.0.2"
BUILD_NUMBER="3"
if [[ ! -f "$PLIST" ]]; then
  echo "Info.plist not found: $PLIST" >&2
  exit 1
fi
set_or_add() {
  local key="$1" value="$2"
  if /usr/libexec/PlistBuddy -c "Print :$key" "$PLIST" >/dev/null 2>&1; then
    /usr/libexec/PlistBuddy -c "Set :$key $value" "$PLIST"
  else
    /usr/libexec/PlistBuddy -c "Add :$key string $value" "$PLIST"
  fi
}
set_or_add CFBundleShortVersionString "$SHORT_VERSION"
set_or_add CFBundleVersion "$BUILD_NUMBER"
echo "iOS version set to $SHORT_VERSION ($BUILD_NUMBER)"
