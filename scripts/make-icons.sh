#!/bin/bash
# Makes all of Pero's icon files from one drawing: Pero.icon/Assets/feather.svg.
# Run it from the project folder after changing the feather:
#   ./scripts/make-icons.sh
#
# New versions of macOS (26 and later) use Assets.car, which is made from Pero.icon.
# The other files are for older Macs, Windows, and Linux.
# This needs a Mac with Xcode 26 or newer. Building Pero itself does not.
set -euo pipefail

icons="src-tauri/icons"
feather="$icons/Pero.icon/Assets/feather.svg"
temp="$(mktemp -d)"

# Put the black rounded square behind the feather.
background='<linearGradient id="background" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232326"/><stop offset="1" stop-color="#060607"/></linearGradient></defs><rect width="1024" height="1024" rx="230" fill="url(#background)"/>'
sed "s|</defs>|$background|" "$feather" > "$icons/pero-icon.svg"

# Mac icons have empty space around the square, so that one gets a wider view.
sed 's|viewBox="0 0 1024 1024"|viewBox="-124 -124 1272 1272"|' "$icons/pero-icon.svg" > "$temp/mac.svg"

npx tauri icon "$icons/pero-icon.svg" --output "$temp/all"
npx tauri icon "$temp/mac.svg" --output "$temp/mac"

# Pero has no phone version, so only the desktop files are copied.
cp "$temp"/all/*.png "$temp/all/icon.ico" "$icons/"
cp "$temp/mac/icon.icns" "$icons/"

# Apple's actool turns Pero.icon into Assets.car. We run it here because it
# fails with "Bad file descriptor" when Tauri starts it during a build.
xcrun actool "$PWD/$icons/Pero.icon" --compile "$temp/mac" --app-icon Pero \
  --platform macosx --target-device mac --minimum-deployment-target 26.0 \
  --output-partial-info-plist "$temp/info.plist" \
  --output-format human-readable-text --errors < /dev/null
cp "$temp/mac/Assets.car" "$icons/"

echo "Done. The new icons are in $icons"
