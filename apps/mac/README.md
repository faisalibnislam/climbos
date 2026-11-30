# climbOS for Mac

The local Mac app that replaces the web app (docs/Plan.md section 10). Internal use only.

- **Shell:** Tauri 2 (`src-tauri/`). Starts the engine, passes messages between the UI and the engine over the engine's stdin and stdout (no local port), and on quit stops the engine's whole process group.
- **Engine:** one Node process (`src/engine/`, bundled with esbuild to `dist-engine/main.mjs`). Owns the SQLite workspace database (`node:sqlite`), the sync state behind the sync indicator, and helper processes (each in its own process group; leftovers from a crash are stopped on next launch).
- **UI:** React + Vite + Tailwind (`src/ui/`), using the web app's design tokens for now.

Data lives in `~/Library/Application Support/app.climbos.climbOS/` (override with `CLIMBOS_DATA_DIR`, which the shell passes on to the engine).

```bash
pnpm --filter @climbos/mac dev        # run the app (rebuilds the engine, serves the UI on 1420)
pnpm --filter @climbos/mac build      # unsigned local build (src-tauri/target/release/bundle)
pnpm --filter @climbos/mac release    # signed release, dry run (see Releasing)
npx vitest run apps/mac               # engine, UI and release-tooling tests
```

Not done yet: the sync service on Cloudflare, and every ported area.

## Bundled Node

The app ships its own Node (the one the build runs with, Node 24, arm64) as a Tauri sidecar: `scripts/prepare-node.mjs` copies `process.execPath` to `src-tauri/binaries/node-aarch64-apple-darwin` (gitignored), and Tauri puts it at `Contents/MacOS/node`. The dev and build scripts run it, and `build.rs` runs it if the file is missing. The shell starts the engine with that Node, then `CLIMBOS_NODE`, then Homebrew's or the one on PATH. The engine starts the web app's server with the same Node (`process.execPath`).

Hardened-runtime entitlements are in `src-tauri/entitlements/`: none for the app, and for Node `allow-jit` and `allow-unsigned-executable-memory` (V8) plus `disable-library-validation` (native addons such as DuckDB's `duckdb.node`; release.mjs signs those with our Developer ID too).

## Updates (Sparkle)

Updated with Sparkle 2.10.0 exactly like the Macloving apps (MaclovingKit's `MaclovingUpdates`): the feed is `https://macloving.app/api/v1/apps/climbos/appcast.xml`, set at run time by the updater delegate (no `SUFeedURL`); `SUPublicEDKey` is in `src-tauri/Info.plist`; the app menu has "Check for Updates…" and "Get Beta Updates" (the `beta` channel, saved in UserDefaults `macloving.betaUpdates`) right after About.

- `vendor/Sparkle/`: Sparkle.framework and its `bin/` tools (`generate_keys`, `sign_update`, …), MIT licence in `vendor/Sparkle/LICENSE`. Embedded with `bundle.macOS.frameworks`.
- `src-tauri/native/Updates.swift`: `SPUStandardUpdaterController` with the delegate, exposed as C functions; `build.rs` compiles it into a static library. `src-tauri/src/updates.rs` calls it and adds the menu items. macOS only; other platforms compile without it.
- The updater starts in release builds only; `CLIMBOS_UPDATES=on` turns it on in a bundled debug build (`tauri build --debug`), `CLIMBOS_UPDATES=off` turns it off. Unbundled `tauri dev` runs can't start Sparkle (it needs an app bundle).
- The EdDSA private key stays in the login Keychain (service `https://sparkle-project.org`, account `climbos`). `scripts/check-sparkle-key.mjs` compares `SUPublicEDKey` with `generate_keys -p --account climbos` and fails a release when they differ or either is missing.

## Releasing

`scripts/release.mjs` follows `macloving-release/release.sh`, adapted to Tauri. Developer ID only (no App Store build), team 7K32QQ2FX8, macOS 26+, Apple silicon.

```bash
node apps/mac/scripts/release.mjs [--skip-web] [--launch-check]   # dry run: build, sign, DMG, checks
node apps/mac/scripts/release.mjs --notarize                       # also notarize (airly-notary) and staple
node apps/mac/scripts/release.mjs --release --build N              # needs an annotated mac-v<version> tag on HEAD,
                                                                   # a clean tree and the Sparkle key
```

It bundles Node, builds the engine, web app and UI, runs `tauri build` (arm64, unsigned), signs inside out with "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)" (every Mach-O file in Resources, the Node sidecar, Sparkle's XPC services, Autoupdate, Updater.app and framework, then the app), checks the result, makes the DMG with macloving-release's DMG Designer (or hdiutil), signs it, notarizes and staples it, and signs it for Sparkle (`sign_update --account climbos`). It **never uploads or registers**: it prints what release.sh would send to macloving.app (`ci/build-number`, `ci/upload`, `ci/register`) and saves it as `release.json` next to the app and DMG in `apps/mac/release/<version>-<build>/` (gitignored).

Before the first real release the owner must:

1. Make the Sparkle key on the releasing Mac: `apps/mac/vendor/Sparkle/bin/generate_keys --account climbos`, and put the public key it prints in `src-tauri/Info.plist` (`SUPublicEDKey`, replacing the placeholder). `node apps/mac/scripts/check-sparkle-key.mjs` should then pass. For the GitHub backup pipeline, export it once as RELEASING.md describes.
2. Add the app in macloving.app Admin → Apps with the slug `climbos` (target internal).
3. Have the Macloving CI token in the Keychain (`macloving-release/set-ci-token.sh`), then wire the upload step.
