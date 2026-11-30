# climbOS for Mac

The local Mac app that replaces the web app (docs/Plan.md section 10). Internal use only.

- **Shell:** Tauri 2 (`src-tauri/`). Starts the engine, passes messages between the UI and the engine over the engine's stdin and stdout (no local port), and on quit stops the engine's whole process group.
- **Engine:** one Node process (`src/engine/`, bundled with esbuild to `dist-engine/main.mjs`). Owns the SQLite workspace database (`node:sqlite`), the sync state behind the sync indicator, and helper processes (each in its own process group; leftovers from a crash are stopped on next launch).
- **UI:** React + Vite + Tailwind (`src/ui/`), using the web app's design tokens for now.

Data lives in `~/Library/Application Support/app.climbos.climbOS/` (override with `CLIMBOS_DATA_DIR`, which the shell passes on to the engine).

```bash
pnpm --filter @climbos/mac dev        # run the app (rebuilds the engine, serves the UI on 1420)
pnpm --filter @climbos/mac build      # local build signed with Apple Development (src-tauri/target/release/bundle)
pnpm --filter @climbos/mac build:install  # the same, copied to ~/Applications/climbOS Dev.app
pnpm --filter @climbos/mac release    # signed release, dry run (see Releasing)
npx vitest run apps/mac               # engine, UI and release-tooling tests
```

Not done yet: the sync service on Cloudflare, and every ported area.

## Bundled Node

The app ships its own Node (the one the build runs with, Node 24, arm64) as a Tauri sidecar: `scripts/prepare-node.mjs` copies `process.execPath` to `src-tauri/binaries/node-aarch64-apple-darwin` (gitignored), and Tauri puts it at `Contents/MacOS/node`. The dev and build scripts run it, and `build.rs` runs it if the file is missing. The shell starts the engine with that Node, then `CLIMBOS_NODE`, then Homebrew's or the one on PATH. The engine starts the web app's server with the same Node (`process.execPath`).

Hardened-runtime entitlements are in `src-tauri/entitlements/`: none for the app, and for Node `allow-jit` and `allow-unsigned-executable-memory` (V8) plus `disable-library-validation` (native addons such as DuckDB's `duckdb.node`; release.mjs signs those with our Developer ID too).

## Signing local builds

Every build is signed by team 7K32QQ2FX8, never ad hoc, so macOS keeps the app's privacy permissions (local network, files) and the Keychain keeps trusting it for stored secrets (directory connection passwords) from one rebuild to the next. Releases use "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)" (`scripts/release.mjs`, needed for teammates' Macs and notarization); every other build uses "Apple Development: Abu Mohammad Faisal (BM8PK4JCA2)" (`scripts/build-local.mjs`, what `pnpm build` runs).

- Both sign the same way (`scripts/signing.mjs`): inside out, every Mach-O file in Resources (DuckDB's and PGlite's native modules, dylibs), the Node sidecar with `node.entitlements`, Sparkle's XPC services, Autoupdate, Updater.app and framework, then the app with `climbOS.entitlements`, all with the hardened runtime. Local builds skip the secure timestamp (it needs the network). `build-local.mjs` then checks `codesign --verify --deep --strict` and that the app and its Node are signed by the identity (`Authority=Apple Development: …`, `TeamIdentifier=7K32QQ2FX8`).
- The identity is looked up by kind in `security find-identity -v -p codesigning`, and its team is read from the certificate (OU), so only team 7K32QQ2FX8's identities are ever used. Without one the build stops and says how to make it. `CLIMBOS_SIGN_IDENTITY` picks another of the team's identities (exact name or SHA-1), or `-` signs ad hoc (macOS then asks for permissions again after each build).
- Options: `--debug` (a debug build), `--skip-web` (reuse `dist-web/` and `migrations/`), `--install` (copy to `~/Applications/climbOS Dev.app`; it refuses while that copy is running).
- Permissions and Keychain access follow the signing identity, so the Apple Development build and an installed Developer ID release are different apps to macOS: each asks once.
- `tauri dev` runs the unbundled binary and doesn't sign it (Sparkle and macOS permissions need the bundled app); running `npx tauri build` directly gives an unsigned build.

## Updates (Sparkle)

Updated with Sparkle 2.10.0 from climbOS's own feed, `https://updates.climbos.app/appcast.xml`: a Cloudflare R2 bucket (`climbos-updates`) on a custom domain. Setup, hosting and how a release is published: [updates/README.md](updates/README.md).

- **Silent.** `src-tauri/Info.plist` sets `SUFeedURL`, `SUEnableAutomaticChecks` (no first-launch "check automatically?" prompt), `SUAutomaticallyUpdate` and `SUAllowsAutomaticUpdates` (download and install in the background, applied on quit or relaunch) and `SUScheduledCheckInterval` 14400 (every 4 hours), next to `SUPublicEDKey`. "Check for Updates…" in the app menu shows Sparkle's window as usual; "Get Beta Updates" adds the `beta` channel (UserDefaults `climbos.betaUpdates`). Both sit right after About.
- `vendor/Sparkle/`: Sparkle.framework and its `bin/` tools (`generate_keys`, `sign_update`, …), MIT licence in `vendor/Sparkle/LICENSE`. Embedded with `bundle.macOS.frameworks`.
- `src-tauri/native/Updates.swift`: `SPUStandardUpdaterController` with a delegate for the beta channel, exposed as C functions; `build.rs` compiles it into a static library. `src-tauri/src/updates.rs` calls it and adds the menu items. macOS only; other platforms compile without it.
- The updater starts in release builds only; `CLIMBOS_UPDATES=on` turns it on in a bundled debug build (`tauri build --debug`), `CLIMBOS_UPDATES=off` turns it off. Unbundled `tauri dev` runs can't start Sparkle (it needs an app bundle).
- The EdDSA private key stays in the login Keychain (service `https://sparkle-project.org`, account `climbos`). `scripts/check-sparkle-key.mjs` compares `SUPublicEDKey` with `generate_keys -p --account climbos` and fails a release when they differ or either is missing.

## Releasing

`scripts/release.mjs`: Developer ID only (no App Store build), team 7K32QQ2FX8, macOS 26+, Apple silicon. A dry run unless `--publish`.

```bash
node apps/mac/scripts/release.mjs [--skip-web] [--launch-check]   # dry run: build, sign, DMG, appcast; prints the uploads
node apps/mac/scripts/release.mjs --notarize                       # also notarize (airly-notary) and staple
node apps/mac/scripts/release.mjs --release [--notes FILE]         # everything but the upload; needs an annotated
                                                                   # mac-v<version> tag on HEAD, a clean tree and the Sparkle key
node apps/mac/scripts/release.mjs --publish                        # a real release: upload the DMG, then the appcast
```

It bundles Node, builds the engine, web app and UI, runs `tauri build` (arm64, unsigned), signs inside out with "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)" (every Mach-O file in Resources, the Node sidecar, Sparkle's XPC services, Autoupdate, Updater.app and framework, then the app), checks the result (including the feed URL and the silent-update keys), makes the DMG with macloving-release's DMG Designer when it's installed locally (or hdiutil), signs it, notarizes and staples it, and signs it for Sparkle (`sign_update --account climbos`). The build number is the live appcast's latest `sparkle:version` + 1 (`--build N` to override). It writes `appcast.xml` (this release plus the live feed's last items, newest 10) and, with `--publish` only, uploads `climbOS-<version>-<build>.dmg` and then the appcast to R2 with wrangler. Everything goes to `apps/mac/release/<version>-<build>/` (gitignored) with a `release.json` log.

Before the first real release the owner sets up the Sparkle key, wrangler, the `climbos-updates` bucket and the `updates.climbos.app` custom domain: [updates/README.md](updates/README.md#one-time-setup-owner).
