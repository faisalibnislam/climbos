# climbOS update feed

The Mac app updates itself with Sparkle from climbOS's own feed: a Cloudflare R2 bucket, `climbos-updates`, served at `https://updates.climbos.app`.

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
