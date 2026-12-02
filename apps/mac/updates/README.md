# climbOS update feed

The Mac app updates itself with **Sparkle** (the owner's choice again on 2026-12-02, from 1.2.06). **Tauri's updater** stays as the fallback and for Windows later; 1.2.00 to 1.2.05 used it by default, and 1.2.06 reaches those copies through it. Both read climbOS's own feed: a Cloudflare R2 bucket, `climbos-updates`, served at `https://updates.climbos.app`, and release.mjs publishes both feeds on every release.

## Tauri updater (the fallback; the default in 1.2.00 to 1.2.05)

- Feeds: `https://updates.climbos.app/tauri/latest.json` (stable) and `…/tauri/beta.json` ("Get Beta Updates": the newest of beta and stable), Tauri's static manifest, `Cache-Control: no-cache`.
- Packages: `https://updates.climbos.app/tauri/climbOS-<version>-<build>-aarch64.app.tar.gz`, the signed, notarized and stapled app, immutable.
- Signing: a minisign key made by `tauri signer generate` with a password. The private key and its password are in the releasing Mac's login Keychain (service "climbOS Tauri updater", accounts `private-key`, `password`, `public-key`); only the public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). `node apps/mac/scripts/updater-key.mjs --check` compares them; release.mjs refuses a release when they differ. **Back up the two Keychain items** (Keychain Access → File → Export Items, or a password manager): an app shipped with this public key can only be updated with this private key. The version is signed into each package (`requireSignedVersion`), so a tampered manifest can't pair a newer version number with an older package.
- Behaviour (`src-tauri/src/updates.rs`): a check a minute after launch and then daily; a newer version downloads and is verified silently, then climbOS asks once "Relaunch Now" or "Later" (installed at quit). "Check for Updates…" and "Get Beta Updates" stay in the app menu; the beta choice is the same UserDefaults key Sparkle used (`climbos.betaUpdates`), so it carries over. Dev builds (`app.climbos.climbOS.dev`) never update.
- When it runs: from 1.2.06 only when Sparkle can't start (no feed or key in Info.plist) or when asked for on one Mac: `defaults write app.climbos.climbOS climbos.updater tauri` (or `CLIMBOS_UPDATER=tauri`).

## History

1. 1.0.x and 1.1.x: Sparkle.
2. 1.2.00 to 1.2.05: Tauri's updater by default, Sparkle bundled and dormant (the stage 5 plan was to remove Sparkle so Mac and Windows share one updater).
3. 1.2.06: Sparkle again by default (owner, 2026-12-02); Tauri's updater kept as the fallback. Keep publishing both feeds: copies on 1.2.00 to 1.2.05 update through the Tauri feed, everything from 1.2.06 through the appcast.

## Sparkle (the Mac's updater)

- Feed: `https://updates.climbos.app/appcast.xml` (`SUFeedURL` in `src-tauri/Info.plist`), uploaded with `Cache-Control: no-cache` so Macs see a release at once.
- Disk images: `https://updates.climbos.app/climbOS-<version>-<build>.dmg`, uploaded once and never overwritten (`Cache-Control: public, max-age=31536000, immutable`).
- The appcast keeps the newest 10 releases. Versions with `-beta` (tag `mac-v0.2.0-beta.1`) go to the `beta` channel, which only Macs with "Get Beta Updates" ticked see.
- Updates are silent: Sparkle checks every 4 hours without asking first, downloads the update by itself and installs it when climbOS quits or relaunches. "Check for Updates…" in the app menu shows Sparkle's window as usual. Sparkle still asks when it can't install on its own (for example the app sits in a folder the user can't write to).
- R2 has no egress fees, so downloads cost nothing beyond storage (a few GB of DMGs, under $0.10 a month).

## One-time setup (owner)

1. **Sparkle key.** On the Mac that releases: `apps/mac/vendor/Sparkle/bin/generate_keys --account climbos`, then put the public key it prints in `apps/mac/src-tauri/Info.plist` (`SUPublicEDKey`, replacing `REPLACE_WITH_CLIMBOS_SPARKLE_PUBLIC_KEY`). `node apps/mac/scripts/check-sparkle-key.mjs` must then pass. The private key stays in the login Keychain; back it up (`generate_keys --account climbos -x <file>`) somewhere safe, because an app shipped with a key can only be updated with that key.
2. **Wrangler login.** `npx wrangler login` with the Cloudflare account that holds climbos.app (or set `CLOUDFLARE_API_TOKEN` to a token with R2 edit rights). release.mjs uses the wrangler in `apps/relay`'s dependencies.
3. **Bucket.** `npx wrangler r2 bucket create climbos-updates`.
4. **Custom domain.** R2 custom domains need the climbos.app zone on Cloudflare DNS. Its nameservers are Vercel's today (`ns1.vercel-dns.com`, checked 2026-11-30), so first add the zone to Cloudflare, check every existing record came across (the website's Vercel records, Resend's mail records), then switch the nameservers at the registrar. Then Cloudflare dashboard → R2 → `climbos-updates` → Settings → Custom Domains → Connect Domain → `updates.climbos.app`, or `npx wrangler r2 bucket domain add climbos-updates --domain updates.climbos.app --zone-id <climbos.app zone id>`. Check with `curl -I https://updates.climbos.app/appcast.xml`: a 404 with `server: cloudflare` is right until the first release; `server: Vercel` means the name still points at Vercel (release.mjs then treats the feed as unreachable and `--publish` refuses).
5. Optional: a Cache Rule for `updates.climbos.app/appcast.xml` that bypasses the cache, as a second guard next to the `no-cache` header.

### If DNS hasn't moved yet

R2 can serve a bucket on a public `https://pub-<hash>.r2.dev` address without a custom domain, but Cloudflare rate-limits it and says it isn't for production, and the address can't be changed later without shipping an app with a new `SUFeedURL`. Don't wire it in: wait for the custom domain. Until then, `release.mjs --release` builds, notarizes and writes the appcast locally (it warns that it can't read the feed), and `--publish` refuses.

## Releasing

Versions are MAJOR.UPDATE.PATCH with a two-digit patch (`1.0.00`), kept in `apps/mac/VERSION` and changed only by a release (owner rules, `scripts/version.mjs`): `--bump patch` (1.0.05 → 1.0.06, small updates and fixes), `--bump update` (1.0.05 → 1.1.05, big updates; the patch stays), `--bump major --major-approved` (→ 2.0.00, only when the owner asks), `--bump current` (release VERSION as it is, e.g. the first 1.0.00). `--bump` commits the version files and tags `mac-v<version>`, with `--notes FILE` or the commit subjects since the last release as the notes. Tauri, npm and Cargo get the semver form (1.0.5); the app, appcast, tag and Sentry show 1.0.05.

```bash
node apps/mac/scripts/release.mjs                              # dry run: builds, signs, writes the appcast, prints the uploads
node apps/mac/scripts/release.mjs --release --bump patch       # new version + tag, notarizes; still uploads nothing
node apps/mac/scripts/release.mjs --publish                    # the real thing, from the tagged HEAD (add --bump to tag in the same run)
```

`--publish`:

1. Reads the live appcast; the build number is its latest `sparkle:version` + 1 (1 when there's no feed yet; `--build N` to set it, which must be newer).
2. Builds, signs with Developer ID, notarizes (`airly-notary`), staples and signs the DMG for Sparkle (`sign_update --account climbos`).
3. Writes `appcast.xml`: this release on top of the live feed's items, newest 10, each with version, short version, date, EdDSA signature, length, minimum macOS 26.0 and the release notes (`--notes FILE`, else the tag's message, else the commit subjects since the last `mac-v` tag).
4. Uploads the DMG (`wrangler r2 object put climbos-updates/climbOS-<version>-<build>.dmg … --remote`), waits until `updates.climbos.app` serves it at the right size, then uploads the appcast. If the DMG check fails, the appcast isn't touched and running `--publish` again reuses the same build number.

Everything lands in `apps/mac/release/<version>-<build>/` (gitignored): the app, the DMG, `appcast.xml` and `release.json`.

To pull a bad release, upload the previous `appcast.xml` (from its release folder) with the same `wrangler r2 object put climbos-updates/appcast.xml --file … --content-type "application/xml; charset=utf-8" --cache-control no-cache --remote`. Macs that already installed it stay on it until a newer build ships.

## The disk image

climbOS's own design, not Macloving's (owner, 2026-12-02): `apps/mac/dmg/`. `background.html` is the artwork in
climbOS's light theme (Inter, the climbOS logo, the app and Applications in two slots with an arrow, "Drag climbOS to
Applications" under the logo); `node apps/mac/dmg/render.mjs` renders it with headless Chrome into `background.png`
and `background@2x.png`, which are committed. `make-dmg.mjs` (called by release.mjs) builds the DMG with the vendored
dmgbuild (`apps/mac/vendor/dmgbuild`, BSD/MIT) and the system python3, with the app's icon as the volume icon; if that
fails, release.mjs makes a plain disk image and says so. The window is 640 × 428 points (400 of art plus Finder's title
bar); the bottom 80 points of art stay empty so a Finder showing tabs and the status bar still shows everything.
