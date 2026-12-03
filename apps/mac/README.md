# climbOS for Mac

The local Mac app that replaces the web app (docs/Plan.md section 10). Internal use only.

One Rust process (Tauri 2, `src-tauri/`), the bundled PostgreSQL 19 it starts, and the web interface in its window (docs/native-rust-plan.md, 1.5.00). No Node and no background window.

- **App:** `src-tauri/`. Starts PostgreSQL (`postgres.rs`; a 1.2.x Mac's PGlite folder is moved once at first launch, `postgres_move.rs`, keeping the original in `pg-backups/`), then team sync and sign-in (`runtime/`), the job runner and every job kind (`api/jobs.rs`, `tasks/`), the Directory (`directory/`), the models manager and the rest. The interface is served on the app's own `climbos://` scheme (`app_scheme.rs`): files from the desktop bundle, `/rest`, `/auth` and `/storage` from the Rust gateway (`gateway/`), `/__climbos/…` and the RPC overrides from the Rust API (`api/`). Native code does only menus, window buttons, drag, the menu bar icon, panels and OS services (`desktop/`).
- **Interface:** the web app's desktop bundle (`apps/web/src/desktop`, built into `dist-web/` by `scripts/build-web.mjs`).
- **Launch screen:** React + Vite + Tailwind (`src/ui/`), on tauri://.

Data lives in `~/Library/Application Support/app.climbos.climbOS/` (override with `CLIMBOS_DATA_DIR`).

```bash
pnpm --filter @climbos/mac web:build  # the desktop bundle and migrations (dist-web/, migrations/)
pnpm --filter @climbos/mac dev        # run the app (serves the launch screen on 1420)
pnpm --filter @climbos/mac build      # local build signed with Apple Development (src-tauri/target/release/bundle)
pnpm --filter @climbos/mac build:install  # the same, copied to ~/Applications/climbOS Dev.app
pnpm --filter @climbos/mac release    # signed release, dry run (see Releasing)
npx vitest run apps/mac               # launch screen, parity and release-tooling tests
(cd apps/mac/src-tauri && cargo test --lib)   # the app's own tests (a temporary PostgreSQL 19 cluster)
```

Hardened-runtime entitlements are in `src-tauri/entitlements/climbOS.entitlements`: only the microphone (voice input). PostgreSQL's programs are signed with the hardened runtime and no entitlements.

## Signing local builds

Every build is signed by team 7K32QQ2FX8, never ad hoc, so macOS keeps the app's privacy permissions (local network, files) and the Keychain keeps trusting it for stored secrets (directory connection passwords) from one rebuild to the next. Releases use "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)" (`scripts/release.mjs`, needed for teammates' Macs and notarization); every other build uses "Apple Development: Abu Mohammad Faisal (BM8PK4JCA2)" (`scripts/build-local.mjs`, what `pnpm build` runs).

- Both sign the same way (`scripts/signing.mjs`): inside out, every Mach-O file in Resources (PostgreSQL's programs and libraries), Sparkle's XPC services, Autoupdate, Updater.app and framework, then the app with `climbOS.entitlements`, all with the hardened runtime. Local builds skip the secure timestamp (it needs the network). `build-local.mjs` then checks `codesign --verify --deep --strict` and that the app and its PostgreSQL server are signed by the identity, and that no Node sidecar is in the bundle (`Authority=Apple Development: …`, `TeamIdentifier=7K32QQ2FX8`).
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

It builds PostgreSQL (cached), the interface and the launch screen, runs `tauri build` (arm64, unsigned), signs inside out with "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)" (every Mach-O file in Resources, Sparkle's XPC services, Autoupdate, Updater.app and framework, then the app), checks the result (including the feed URL and the silent-update keys), makes the DMG with macloving-release's DMG Designer when it's installed locally (or hdiutil), signs it, notarizes and staples it, and signs it for Sparkle (`sign_update --account climbos`). The build number is the live appcast's latest `sparkle:version` + 1 (`--build N` to override). It writes `appcast.xml` (this release plus the live feed's last items, newest 10) and, with `--publish` only, uploads `climbOS-<version>-<build>.dmg` and then the appcast to R2 with wrangler. Everything goes to `apps/mac/release/<version>-<build>/` (gitignored) with a `release.json` log.

Before the first real release the owner sets up the Sparkle key, wrangler, the `climbos-updates` bucket and the `updates.climbos.app` custom domain: [updates/README.md](updates/README.md#one-time-setup-owner).
