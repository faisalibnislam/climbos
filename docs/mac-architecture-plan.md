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

### 2. Directory, imports and clean-up in Rust
- DuckDB through `duckdb-rs`, with the current Parquet layout, search table and facets.
- **Imports in Rust:** CSV, Excel, JSON, Parquet and database dumps are parsed in Rust (streaming, with progress events), several times faster than JavaScript and with less memory.
- **Clean-up rules in Rust:** the rules in `packages/leads/src/clean/` (names, titles, seniority and department, emails, nicknames) run as a Rust module over batches, or as DuckDB SQL where that is simpler. The TypeScript rules stay as the reference and the tests check both agree.
- **Incremental rebuild:** only the blocks whose rows changed are re-merged, never all 300M. This is the biggest win for memory and time.
- **Search index on disk (Tantivy, a Rust Lucene-style engine):** keyword and name search read index files from disk, so memory stays small at any size. DuckDB keeps filters, counts and facets.
- **Smaller memory caps:** about 512 MB for everyday searching, with the larger cap only during imports and rebuilds; anything beyond spills to disk.
- The memory and rebuild work from the 300M study (`mac/dir-model`) carries over, since it's the same DuckDB engine and SQL.
- Remove `@duckdb/node-api` and the DuckDB child process.
- **Done when:** all directory and data tests pass against the Rust module; at 50M, search is no slower than 1.0.00, an incremental rebuild after a small import takes seconds, and peak memory stays under about 2 GB.

### 3. Database and sync in the window (built 2026-12-01, branch `mac/stage3-window`, behind `CLIMBOS_RUNTIME=window`)
- ✅ **PGlite in a hidden background window** (`background.html`, `src/window/`), saved to `<data>/pg` through the shell (`src-tauri/src/background.rs`): PGlite runs on its in-memory filesystem (`MemfsFrontendFS`) and after every query the shell writes what changed, WAL first, then data files, then `pg_control`. These are the Node engine's own files (tested both ways), so an existing database opens as it is; the first window launch copies `<data>/pg` to `<data>/pg-backups/before-window-<time>` with progress first. Same migrations (bundled), same `climbos_local` tables.
- ✅ **The local Supabase stand-in without Node** (`local-supabase/gateway.ts`, Request → Response for `/rest/v1`, `/auth/v1`, `/storage/v1`), called in-process by supabase-js through a fetch shim (`local-supabase/client.ts`), row-level security per call. The app's own pages get it as `createAppClient()` (`src/window/client.ts`, through the shell's `data_request`, which checks the caller is a bundled page); see HANDOFF for the API.
- ✅ **Sync in the window** with Web Crypto (`sync/team-core.ts`, wire formats unchanged and tested against 1.0's code), the HTTP plugin for the relay and LAN pulls, stage 1's Rust mDNS, and a small Rust HTTP server for teammates' pulls (a webview can't listen on a port). LAN protocol shared with the Node engine (`sync/lan-core.ts`), so 1.0 Macs and windows sync together.
- ✅ **Google sign-in in the window**: the same flow (`account/signin-core.ts`, PKCE in Web Crypto), the shell's loopback listener on 127.0.0.1, the opener plugin, `identity.json` unchanged.
- ✅ **Jobs in the window**: the job queue, crontab and sending lease run there, with the worker's database-only tasks (`sweep_job_requests`, `worker_cleanup`); the rest of the worker's task list, the Directory's and Admin › Data's still run in Node, which the window asks (`job.run`). Moving them is stage 4/5 work (they need `node:net`/`node:dns` pinned fetches, DuckDB, `node:crypto`).
- ✅ **Coexistence**: by default nothing changes (the background window isn't opened). With `CLIMBOS_RUNTIME=window` the engine runs `window-main.mjs`: it still serves the Next.js interface, forwards every Supabase call to the window, and reaches the database through the window (`remote-pg.ts`) for the Directory, Admin › Data and the worker's tasks.
- **Benchmark** (`src/window/bench.ts`; M-series Mac, release build; ms): same workload, 81 migrations.

  | | first open | reopen | 1000 point reads | 200 list pages | 200 calls as a person (RLS) | 20k-row import (1 tx) | 1000 single-statement updates | 200 small transactions |
  |---|---|---|---|---|---|---|---|---|
  | Node, NodeFS (1.0 engine) | 1343 | 56 | 61 | 49 | 22 | 142 | 57 | 84 |
  | Node, memory + file writes | 1051 | 112 | 55 | 37 | 20 | 130 | 121 | 82 |
  | **Window, shell files (chosen)** | 3582 | 503 | 198 | 149 | 61 | 593 | 1162 | 566 |
  | Window, shell files, fsync each flush | 10959 | 288 | 310 | 77 | 50 | 288 | 7762 | 1231 |
  | Window, shell files, relaxed (unawaited) | 2600 | 216 | 86 | 82 | 65 | 316 | 98 | 195 |
  | Window, memory only (no saving) | 3068 | 5 | 137 | 101 | 73 | 352 | 145 | 217 |
  | Window, OPFS in a worker | 6907 | 3507 | 246 | 104 | 187 | 567 | 567 | 557 |
  | Window, IndexedDB (`idb://`) | 23146 | 2805 | 279926 | 44685 | 55015 | 597 | 402052 | 67811 |

  WebKit runs PGlite about 2-3 times slower than Node (memory-only rows); saving through the shell adds about 1 ms per write statement (one IPC round trip). IndexedDB is unusable (it rewrites whole WAL files), OPFS is mid-way and lives outside the data folder. A hidden window was throttled until its WebKit "hidden page" timer throttling was turned off (a 0 ms timer took 800 ms). Verdict: slower but well inside interactive needs (a page's data call ≈ 0.3 ms; a 20k-row import 0.6 s), so no Rust-hosted PGlite; write-heavy jobs should batch in transactions, and big imports are DuckDB/Rust work (stage 2) anyway. Durability matches 1.0 (written to the system after each query, no fsync; NodeFS never fsyncs either).
- **Not done:** switching callers by default (the Next.js interface still goes through Node; stage 4 moves pages to `createAppClient`), moving the worker's remaining tasks, a Windows check of the shell commands.
- **Done when:** sync between two Macs, over the local network and over the relay, matches today's tests. Status: two scratch copies on one Mac sync both ways in window mode over the local network and the relay, each alone, and with a 1.0-style Node-engine copy (`scripts/window-check.mjs`, results in HANDOFF); still to do on two physical Macs and with a real Google sign-in.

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

## Languages (owner, 2026-12-01)

- **No Python in the app.** It would add a runtime of 100 MB or more and more signing and packaging on both platforms.
  - Intent and signals are network work and stay in TypeScript.
  - Analysis is DuckDB SQL.
  - Forecasting stays in `packages/forecast`.
  - Machine learning (lead scoring, classifying titles or industries, embeddings for look-alike companies) runs as ONNX models through ONNX Runtime in Rust: models can be trained in Python outside the app, but only the model file ships.
  - A Python-only library is ported (with credit) or runs as an optional cloud job.
- **Rust only where the work is CPU-heavy:** imports, the clean-up rules over hundreds of millions of rows, the directory, and mDNS. Network-bound work (enrichment, intent, outreach, AI) and the interface stay TypeScript; Rust wouldn't make them faster.

## Pace (owner, 2026-12-01)

As fast as possible. Stages 2 and 3 are built in parallel, each in its own branch, and stage 4 splits by area across several builders once stage 3's data layer exists. Each stage still ships only after its tests and a click-through, as a normal update.

## What stays the same

- The interface: same pages, same components, same rules.
- `packages/`, the Postgres schema and migrations.
- Convex sign-in, the Cloudflare relay, Reacher on Fly, Serper, Sentry and the AI providers.
- The version rules (MAJOR.UPDATE.PATCH, bumped only at release).

## Risks and how they're handled

| Risk | Handling |
|---|---|
| Server-to-client conversion touches most pages | Done by area, behind tests, with a click-through after each batch; the Next.js server stays until the last page moves |
| PGlite in a webview performs differently from Node | Benchmarked in stage 3 (table above): 2-3× slower reads, ~1 ms per write statement; acceptable, no Rust-hosted worker. Hidden-window throttling turned off |
| The hidden-window page reader misses sites that Chrome handled | Compare on the enrichment test sites before removing Playwright |
| Background jobs only run while the app is open | Already true of the Mac app; the cloud standby device (Cloudflare Containers, owner's OK needed) covers scheduled sends |
| Moving from Sparkle to Tauri's updater | One transition release signed with both; tested on a second Mac before publishing |

## Open: encryption on disk (owner, 2026-12-01, revisit later)

Imported contacts, the workspace database, backups and exports are stored unencrypted by climbOS today (sync traffic is encrypted). Don't rely on FileVault: climbOS ships for Windows too. When revisited, the likely shape is app-level encryption with a per-device key in the OS credential store (macOS Keychain, Windows Credential Manager): DuckDB's AES-256 for the directory and its spill files (fits stage 2), the same key for import files, backups and exports, and a decision for PGlite in stage 3. Nothing is planned until the owner reopens it.

## After the plan: dependencies

- **In the app:** Tauri (Rust) with the system webview, React and TypeScript, PGlite, and DuckDB (Rust).
- **Cloud:** Cloudflare (relay, updates, DNS), Convex and Google (sign-in), Fly (Reacher), Serper, Sentry, your AI provider, and your Gmail or Outlook.
- **Gone:** Node, Next.js server, playwright-core, Google Chrome dependency, bonjour-service, Sparkle, `@duckdb/node-api`.
