#!/bin/bash
set -euo pipefail
binary="$1"
test -x "$binary"
lipo "$binary" -verify_arch arm64 x86_64
for arch in arm64 x86_64; do
  entitlements=$(mktemp)
  trap 'rm -f "$entitlements"' EXIT
  codesign -d --arch "$arch" --entitlements :- "$binary" > "$entitlements"
  test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.app-sandbox' "$entitlements")" = true
  for key in com.apple.security.device.audio-input com.apple.security.device.microphone com.apple.security.inherit; do
    if /usr/libexec/PlistBuddy -c "Print :$key" "$entitlements" >/dev/null 2>&1; then
      echo "Unexpected entitlement: $key" >&2
      exit 1
    fi
  done
  rm -f "$entitlements"
  trap - EXIT
done
codesign --verify --strict "$binary"
