#!/bin/zsh
# Builds or tests WebGrade and prints only errors, warnings and results. Usage: Scripts/xc.sh build | test [extra xcodebuild arguments]
cd "$(dirname "$0")/.."
[ -d WebGrade.xcodeproj ] || xcodegen generate -q
xcodebuild -project WebGrade.xcodeproj -scheme WebGrade -destination 'platform=macOS,arch=arm64' -derivedDataPath build/DerivedData "$@" 2>&1 \
  | awk '/error:|warning: [^M]|✘|↳|Test run with|\*\* /' | sort -u | head -60
