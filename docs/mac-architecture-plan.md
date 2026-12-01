# climbOS desktop: one app, no Node, no Next.js

Owner decision, 2026-12-01. climbOS is a desktop app: Mac first, Windows later. After release 1.0.00 ships (with Google sign-in through Convex), the app is slimmed to **Tauri (Rust) + TypeScript in the window**. Node, the Next.js server and the Chrome dependency go; the business logic and the database schema stay.

## Why

| Today (1.0.00) | Cost |
|---|---|
| Bundled Node 24 | ~120 MB, a second process |
| Next.js server for the interface | ~175 MB, a third process, a local web server on 127.0.0.1, a page cache that once broke the code signature |
| Engine packages (PGlite, DuckDB, playwright-core) | ~200 MB |
| playwright-core + the user's Google Chrome | Reading JavaScript-built sites depends on Chrome being installed |
| Sparkle (Mac) | Windows would need a second updater |

The download is about 485 MB, and three processes run. Windows would mean shipping and signing all of it twice.

## Target

**One app, one process.** React and TypeScript for the interface and business logic, Postgres (PGlite) for workspace data, DuckDB for the directory, and Tauri for everything else.

| Job | How | Language |
|---|---|---|
| Interface | The web app's React pages, bundled into the window as a plain app (same look, same components) | TypeScript |
| Business logic | The 15 packages in `packages/` (leads, outreach, plan, ads…), unchanged, running in the window; background jobs in a hidden Tauri window while climbOS is open | TypeScript |
| Workspace database | PGlite in the window, stored on disk. The 81 migrations, database functions and access rules stay as they are. | Postgres (WASM) |
| Data calls from pages | The existing local Supabase stand-in (PostgREST emulation, auth claims for row-level security), called in-process with no HTTP, so the 762 existing calls keep working | TypeScript |
| Network (enrichment, search, AI, Convex, relay) | Tauri's official HTTP plugin | TypeScript calling a plugin |
| Files, opening the browser, notifications, one running copy, start at login | Tauri's official plugins | Plugins |
| Updates, Mac and Windows | Tauri's official updater (signed, feed on R2 at updates.climbos.app), replacing Sparkle | Plugin |
| Sync encryption | Web Crypto in the window | TypeScript |
| Reading JavaScript-built websites | A hidden Tauri window loads the page and returns the rendered HTML. No Chrome, no Playwright. | TypeScript + Tauri |
| Directory (300M contacts) and big file imports | Native DuckDB through its official Rust library; Parquet layout and queries carry over from the current design | **Rust** (thin module) |
| Finding teammates on the local network | An existing Rust mDNS library behind two commands (announce, browse) | **Rust** (small module) |
| Window, menus, platform glue | The existing Tauri shell | Rust |

Custom Rust stays at two small modules plus the shell. Everything else is TypeScript or plugins Tauri maintains.

## Stages

Each stage ships as a normal update (patch or big update per the version rules) and leaves the app working. After every stage, measure download size, memory after launch, memory during a 50M-row directory search, and launch time, against the 1.0.00 baseline.

### 0. Ship 1.0.00 (in progress)
- Google sign-in through Convex, invites in Settings › Team.
- The 8 click-through fixes (done).
- Signed, notarized, published to updates.climbos.app after the owner's OK.
- **Baseline:** record size, memory and launch time.

### 1. Foundations and the easy wins (built 2026-12-01, branch `mac/stage1-foundations`)
- ✅ Add Tauri's official plugins (HTTP, fs, opener, notification, single-instance, autostart, updater) to the shell. Pinned for Tauri 2.12; allowed for the main window's own pages only. Autostart is never switched on by the app; the updater is registered with no feed, key or window permission, so Sparkle stays until stage 5.
- ✅ **Page reader:** a hidden Tauri window renders JavaScript-built sites for enrichment (`src-tauri/src/page_reader.rs`, asked for by the engine over stdio). Throwaway data store per page, three at a time, public http(s) only, no downloads or pop-ups, a hard deadline, and on macOS a content rule list blocking requests to private addresses and images, fonts and media. playwright-core and the Chrome lookup are out of the Mac app; the worker on servers keeps them.
- ✅ **mDNS in Rust:** announce, stop-announce and browse commands with found/lost events (`src-tauri/src/mdns.rs`, mdns-sd). `bonjour-service` removed; same service type and TXT records, so 1.0 and stage-1 builds find each other.
- **Done when:** enrichment reads JavaScript-built sites without Chrome installed, and two Macs find each other on the local network.
  - Page reader: the same visible text as the old Chrome path on 8 sites (TodoMVC React, Ashby, Workable, Workday, Excalidraw, angular.dev, wix.com, example.com), at similar speed.
  - mDNS: checked on one Mac (found the installed 1.0 app, seen by `dns-sd`, found and lost a `dns-sd` peer); still to check on two Macs.
  - Size: 525.0 → 515.8 MB (playwright-core −13.6 MB; the shell grows 4.9 → 9.6 MB with the plugins).
  - Windows notes: the page reader's request blocking needs WebView2's `WebResourceRequested` (noted in the module); everything else is cross-platform Tauri API or plain Rust.

### 2. Directory and imports in Rust
- DuckDB through `duckdb-rs`, with the current Parquet layout, search table, facets and clean-up rules. The TypeScript rules in `packages/leads/src/clean/` keep running in TypeScript over batches, or get mirrored in Rust if profiling says so.
- CSV, Excel, JSON, Parquet and database-dump imports read in Rust with progress events.
- The memory and rebuild work from the 300M study (`mac/dir-model`) carries over, since it's the same DuckDB engine and SQL.
- Remove `@duckdb/node-api` and the DuckDB child process.
- **Done when:** all directory and data tests pass against the Rust module; 50M search and rebuild are no slower than 1.0.00; memory is lower.

### 3. Database and sync in the window
- PGlite runs in the window, with data on disk, the same migrations and the same files.
- The local Supabase stand-in is called in-process, with row-level security claims set per call as today.
- Sync (HLC, last writer wins, sending lease) runs in TypeScript in the background window, with Web Crypto for encryption, the HTTP plugin for the relay and Rust mDNS for the local network.
- Google sign-in (Convex) moves into the window too: a loopback callback via the opener and HTTP plugins.
- **Done when:** sync between two Macs, over the local network and over the relay, matches today's tests.

### 4. Pages from server to client
- Convert Next.js server components and server actions to client pages and functions that use the in-window data layer, in batches by area: Leads, Outreach, Plan, Ads/Social/SEO, Settings, Admin.
- Keep every page's look identical.
- Then remove the Next.js server and the local web server.
- **Done when:** every page loads from the bundle; the full test suite and a click-through of every area pass.

### 5. Remove Node
- Nothing runs in Node any more; drop the bundled binary and the engine process.
- Move updates to Tauri's updater, on the same R2 feed with a new signing key. The last Sparkle release points Macs at it.
- **Done when:** the app is one process; download and memory are measured and recorded.

### 6. Windows
- Build with WebView2 and make an MSI or setup.exe with Tauri.
- Windows code signing (Microsoft Trusted Signing).
- The same update feed through Tauri's updater, and the data folder under `%APPDATA%`.
- **Done when:** a Windows PC signs in with Google, joins the team and syncs with a Mac.

## What stays the same

- The interface: same pages, same components, same rules.
- `packages/`, the Postgres schema and migrations.
- Convex sign-in, the Cloudflare relay, Reacher on Fly, Serper, Sentry and the AI providers.
- The version rules (MAJOR.UPDATE.PATCH, bumped only at release).

## Risks and how they're handled

| Risk | Handling |
|---|---|
| Server-to-client conversion touches most pages | Done by area, behind tests, with a click-through after each batch; the Next.js server stays until the last page moves |
| PGlite in a webview performs differently from Node | Benchmark in stage 3 before switching; fall back to keeping PGlite in a Rust-hosted worker if needed |
| The hidden-window page reader misses sites that Chrome handled | Compare on the enrichment test sites before removing Playwright |
| Background jobs only run while the app is open | Already true of the Mac app; the cloud standby device (Cloudflare Containers, owner's OK needed) covers scheduled sends |
| Moving from Sparkle to Tauri's updater | One transition release signed with both; tested on a second Mac before publishing |

## After the plan: dependencies

- **In the app:** Tauri (Rust) with the system webview, React and TypeScript, PGlite, and DuckDB (Rust).
- **Cloud:** Cloudflare (relay, updates, DNS), Convex and Google (sign-in), Fly (Reacher), Serper, Sentry, your AI provider, and your Gmail or Outlook.
- **Gone:** Node, Next.js server, playwright-core, Google Chrome dependency, bonjour-service, Sparkle, `@duckdb/node-api`.
