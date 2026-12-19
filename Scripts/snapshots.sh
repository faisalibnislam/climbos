#!/bin/zsh
# Draws every screen (light and dark) without showing a window, and copies the pictures to build/snapshots.
# ONBOARDING=1 draws the onboarding pages instead.
cd "$(dirname "$0")/.."
T=~/Library/Containers/com.macloving.webgrade/Data/tmp/snapshots
if [ "$ONBOARDING" = 1 ]; then export TEST_RUNNER_WEBGRADE_ONBOARDING=1; Scripts/xc.sh test "-only-testing:WebGradeTests/SnapshotTests/onboarding()"
else Scripts/xc.sh test -only-testing:WebGradeTests/SnapshotTests; fi
mkdir -p build/snapshots && cp -R "$T"/ build/snapshots/ && ls build/snapshots | wc -l
