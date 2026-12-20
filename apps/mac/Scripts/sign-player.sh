#!/bin/bash
# Signs everything in the helper's folder, innermost first: sign-player.sh <folder> <identity> [codesign flags]
# Neither Xcode nor its export signs code that lies in Resources.
set -euo pipefail
DIR="$1" IDENTITY="$2" ALLOWED="$(cd "$(dirname "$0")/.." && pwd)/Config/player.entitlements"; shift 2
sign() { local out; out="$(codesign --force --sign "$IDENTITY" --options runtime "${FLAGS[@]+"${FLAGS[@]}"}" "$@" 2>&1)" || { echo "error: $out" >&2; exit 1; }; }
FLAGS=("$@")
# Only Apple silicon code goes into the app.
find "$DIR" -type f -print0 | while IFS= read -r -d '' f; do
    kind="$(file -b "$f")"
    [[ "$kind" == *Mach-O* ]] || continue
    if [[ "$kind" == *universal* ]]; then lipo "$f" -thin arm64 -output "$f.thin"; chmod +x "$f.thin"; mv "$f.thin" "$f"; fi
    if [[ "$kind" == *executable* ]]; then sign --entitlements "$ALLOWED" "$f"; else sign "$f"; fi
done
find "$DIR/browsers" -depth \( -name "*.xpc" -o -name "*.app" \) -print0 | while IFS= read -r -d '' b; do sign --entitlements "$ALLOWED" "$b"; done
find "$DIR/browsers" -depth -name "*.framework" -print0 | while IFS= read -r -d '' b; do sign "$b"; done
sign --entitlements "$ALLOWED" --identifier app.climbos.climbOS.player "$DIR/node"
