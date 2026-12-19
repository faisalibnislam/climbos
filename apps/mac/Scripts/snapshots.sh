#!/bin/zsh
# Draws every screen (light and dark) without showing a window, and copies the pictures to build/snapshots.
cd "$(dirname "$0")/.."
T=~/Library/Containers/app.climbos.climbOS/Data/tmp/snapshots
Scripts/xc.sh test -only-testing:ClimbOSTests/SnapshotTests
mkdir -p build/snapshots && cp -R "$T"/ build/snapshots/ && ls build/snapshots | wc -l
