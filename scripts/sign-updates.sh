#!/usr/bin/env bash
set -euo pipefail
: "${TAURI_SIGNING_PRIVATE_KEY:?}" "${PUBLIC_KEY:?}" "${VERSION:?}"
base64 -d <<< "$PUBLIC_KEY" > public.key
shopt -s nullglob
packages=(updater/*.AppImage updater/*.exe)
test "${#packages[@]}" -gt 0
for package in "${packages[@]}"; do
  app/node_modules/.bin/tauri signer sign --app-version "$VERSION" "$PWD/$package"
  base64 -d < "$package.sig" > signature
  minisign -V -m "$package" -p public.key -x signature
  grep -F "version:$VERSION" signature
done
