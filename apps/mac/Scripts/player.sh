#!/bin/bash
# Build phase: puts the helper that plays tests into the app and signs it inside-out.
# The packed folder is kept between builds and made again only when the runner, what it shares with the cloud, the engine, the scenes or the error scrubber changed.
set -euo pipefail
ROOT="$(cd "$SRCROOT/../.." && pwd)"
KEPT="${PLAYER_CACHE:-$HOME/Library/Caches/climbOS-build/player}"
APP="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/player"
IDENTITY="${EXPANDED_CODE_SIGN_IDENTITY:--}"
# Xcode doesn't know where Node is.
NODE="${CLIMBOS_NODE:-$(ls -d "$HOME"/.nvm/versions/node/v24.*/bin/node 2>/dev/null | sort -V | tail -1 || true)}"
[[ -x "$NODE" ]] || { echo "error: Node 24 isn't installed. Set CLIMBOS_NODE to its path." >&2; exit 1; }

stamp="$( { cat "$ROOT"/apps/runner/{src/*.ts,helper.mjs,package.json} "$ROOT"/packages/engine/{src/*.ts,src/kinds/*.ts,shared/*.json} "$ROOT"/packages/scenes/{src/*.ts,src/*.json,photos/*.jpg,package.json} "$ROOT"/packages/errors/{src/*.ts,package.json} "$ROOT"/apps/cloud/{client.ts,robots.ts,host/*.ts,convex/{agreement,money,reads,sizes,uploads}.ts} "$SRCROOT/Config/player.entitlements" "$SRCROOT/Scripts/sign-player.sh" "$0"; echo "$NODE $IDENTITY"; } | shasum | cut -d' ' -f1)"
if [[ "$(cat "$KEPT.stamp" 2>/dev/null)" != "$stamp" ]]; then
    rm -f "$KEPT.stamp"
    (cd "$ROOT/apps/runner" && "$NODE" helper.mjs "$KEPT")
    if [[ "${CODE_SIGNING_ALLOWED:-YES}" == "YES" ]]; then
        "$SRCROOT/Scripts/sign-player.sh" "$KEPT" "$IDENTITY" ${OTHER_CODE_SIGN_FLAGS:-}
    fi
    echo "$stamp" > "$KEPT.stamp"
fi
mkdir -p "$APP"
rsync -a --delete "$KEPT/" "$APP/"
