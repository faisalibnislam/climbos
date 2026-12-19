#!/bin/zsh
# Builds or tests climbOS and prints only errors, warnings and results. Usage: Scripts/xc.sh build | test [extra xcodebuild arguments]
# The build lives on the internal disk: from an external one, macOS asks whether climbOS may read that drive, and tests hang.
BUILD="${CLIMBOS_BUILD:-$HOME/Library/Developer/Xcode/DerivedData/climbOS-app}"
cd "$(dirname "$0")/.."
xcodegen generate -q
xcodebuild -project climbOS.xcodeproj -scheme climbOS -destination 'platform=macOS,arch=arm64' -derivedDataPath "$BUILD" "$@" 2>&1 \
  | awk '/error:|warning: [^M]|✘|↳|Test run with|\*\* /' | sort -u | head -60
