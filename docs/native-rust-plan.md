# climbOS for Mac: Rust, native Postgres, no Node

Plan for the owner, 2026-12-02. Status: **approved 2026-12-02**. The owner's answers:
- Everything ships as **one release, 1.5.00**, with 1.2.07's work folded in.
- Postgres 19.0 is built by our script; the source download was approved.
- Phase 3 is in.
- All four native extras are in (section 5, item 7).
- climbOS Dev builds go to the owner at milestones.

The owner's direction:
- climbOS runs on Rust and a native database, with no Node.
- The interface follows Folevi for Mac.

This plan replaces the "one process with PGlite in the window" target of `docs/mac-architecture-plan.md` stage 5.

---

## 1. Where we end up

| | Today (1.2.06) | Final |
|---|---|---|
| Processes | Rust shell, Node engine, background WebKit window (PGlite and job code), interface WebKit window | Rust app, native Postgres, interface WebKit window |
| Database | PGlite: Postgres 19 compiled to WebAssembly, one statement at a time, no checkpointer or autovacuum | PostgreSQL 19, native and bundled, started and stopped by the app, many connections, its own background workers |
| Server-side code | About 24,650 lines of TypeScript run only in Node; about 68,600 run in the background window | Rust, building on the shell's existing ~16,300 lines (DuckDB host, models, mail, network, mDNS, compute, updates) |
| Interface | React (desktop bundle on climbos://) | The same React, polished in Folevi's direction (section 5) |
| Idle memory | ~580 MB (shell 50, Node 160, two web windows 350, other WebKit 25) | Target ~250–300 MB (Rust ~80, Postgres ~40–60, interface ~130–150) |

Why this is worth it:
- **Pages never wait behind jobs again.** Postgres runs many queries at once; PGlite does one thing at a time. That's what made pages wait behind the AI clean-up today.
- **Postgres looks after itself.** Its own checkpointer, autovacuum and crash recovery replace the workarounds added this week: checkpoints, the clean close, the replay progress, and the "vacuum when quiet" rule.
- **One language for everything that isn't the interface.** No Node to bundle, sign, entitle or check at release.
- **About half the memory.**

---

## 2. The database: PostgreSQL 19, native

**Which Postgres.** PostgreSQL **19**, the same major version as today's PGlite (0.6.1). Every migration, function, policy and trigger runs unchanged:
- 113 migrations;
- about 659 functions, 654 of them `security definer`;
- about 201 RLS policies;
- 152 triggers;
- the only extension used is `pg_trgm`.

Licence: PostgreSQL License (permissive).

**How it ships.**
- Built from source for Apple Silicon by a script in the repo: `apps/mac/scripts/build-postgres.mjs`, modelled on Postgres.app's build recipe (MIT).
- Includes `postgres`, `initdb`, `pg_ctl`, `pg_dump`, `pg_restore`, `pg_upgrade` and the `pg_trgm` contrib module.
- Signed with Developer ID under the hardened runtime, inside `Contents/Resources/postgres/`. About 40 MB.
- The build runs once per Postgres minor version, and the result is cached for releases.
- Getting the source means one download from postgresql.org, which needs the owner's OK.
- Windows (stage 6) uses the same version's Windows build.

**How it runs.** A supervisor in the Rust shell (`src-tauri/src/postgres.rs`, about 400 lines). Our own code, not `postgresql_embedded`, which downloads binaries at runtime.
- **First launch:** `initdb` into `<data>/postgres` with UTF8, data checksums, and `trust` auth on the socket only.
- **Every launch:** start `postgres` before any window.
  - It listens on a Unix socket in `<data>/postgres/socket`, with no TCP port.
  - Desktop settings: shared_buffers 64 MB, max_connections 30, work_mem 8 MB, autovacuum on, checkpoint_timeout 5 min, max_wal_size 512 MB, wal_compression on.
- **Quit:** a fast shutdown (`pg_ctl stop -m fast`), waited for up to 10 s.
- **Crash:** Postgres recovers by itself on the next start. The launch screen shows "Opening your database" while it does.
- `datalock.rs` stays (one climbOS per data folder). Postgres's own `postmaster.pid` adds a second guard.
- Logs go to `<data>/logs/postgres.log` and are rotated.

**Roles and security.** These keep today's behaviour exactly.
- Migrations run as the cluster owner, `climbos_owner`. Functions are owned by it, as they are owned by `postgres` in PGlite today, so `security definer` behaves the same.
- The app connects as `climbos_app`: not a superuser and without `bypassrls`, but a member of `anon`, `authenticated` and `service_role`.
- Each request still runs as today's `as(role, claims)`: `set local role` plus `request.jwt.claims`. RLS applies exactly as now.

**The Rust database service** (`src-tauri/src/db/`):
- A pool (tokio-postgres with deadpool-postgres, MIT/Apache) shared by the Rust code.
- **`db_query_as`:** one call does role, claims, statement and result.
- **`db_tx_*`:** for interactive transactions.
- **LISTEN:** `climbos_jobs` and `climbos_sync` are forwarded as events.
- JSON keeps today's types: dates, bigint, bytea, arrays, JSONB (`wire.ts` already defines the shapes).

**Moving existing data (one time).**
1. On the first launch of the new version, climbOS backs up today's `<data>/pg` to `pg-backups/before-native-<time>`.
2. It dumps PGlite to SQL with `@electric-sql/pglite-tools` (`pg_dump` in WebAssembly, Apache-2.0).
3. It creates the native cluster, runs the migrations, and restores the data.
4. Then it checks row counts per table and a hash of key tables.

This runs as a job with a progress bar and can be resumed. If it fails, climbOS keeps running on PGlite and says why, so nothing is lost.

Today's database is 2.7 GB with 3.1M clean-up values. The AI clean-up work moving that cache to Parquet (in progress) shrinks it a lot before the move.

**Later major upgrades** (19 → 20): `pg_upgrade --link`, run by the supervisor when the bundled major version is newer than the cluster's.

**Tests.** The 121 test files that use PGlite move to native Postgres.
- One temporary cluster per test run (`tests/pg-cluster.ts`), a fresh database per file from a template.
- It's usually faster than PGlite, and tests finally exercise the real concurrency (job claiming, sync's `for update`).

---

## 3. Removing Node: what moves to Rust

Node runs about 24,650 lines in window mode today. All of it moves to Rust, grouped by area. The interface keeps calling the same paths and RPC names (`/__climbos/*`, about 87 RPC overrides), so **no page changes**.

| Area | Today | In Rust | Notes |
|---|---|---|---|
| Engine host and routing | `window-main.ts`, `rpc.ts`, `engine-api.ts` (~1,000) | `app_scheme.rs` answers climbos:// requests itself through a small router (axum-style handlers) | The CSP becomes a build-time constant |
| Directory | `engine/directory/*` (~14,400) | Grows the existing directory crate (DuckDB FFI, readers, clean-up rules, Tantivy are already Rust) | Live database imports via tokio-postgres and mysql_async; xlsx via rust_xlsxwriter; Keychain via security-framework instead of `/usr/bin/security`; unzip via the zip crate instead of `ditto` |
| Admin › Data | `engine/data/*` (~4,600) | `src-tauri/src/data/`: backups (incremental, checksummed), restore, trash, exports, privacy, housekeeping | Backups also take a `pg_dump` of the native database |
| Desktop API | `desktop-api/*` (~1,290) | Rust handlers: admin, AI run and assistant polling, OAuth loopback (the shell already has `loopback_start`), engage, outreach | AES-GCM sealing via `aes-gcm` |
| Models manager | `models/{manager,api,ai-admin}.ts` (~1,900) | Moves next to the Rust runtimes it manages (`src-tauri/src/models/`) | Downloads, pins, switches and rollbacks |
| Smart search, value indexer | `search/*`, `topics-rpc.ts` (~540) | `src-tauri/src/search/` | Already calls Rust models underneath |
| Local compute, boost | `compute/*` (~700) | `compute.rs` already has the idle and power monitor; boost moves beside it | |
| Error tracking | `@sentry/node` | The `sentry` Rust crate (MIT), same DSN | The window and interface keep the browser SDK |
| Jobs that ran in Node | 26 kinds | Rust tasks on the same job table and lanes (`directory`, `directory_light`) | `publish_due_posts` (Bluesky) uses the atrium crate, or stays in the window until the owner's Bluesky OAuth step |

**The background window's code: the second step.** After Node is gone, about 68,600 lines of TypeScript still run in the hidden background window:
- the Supabase-style gateway (PostgREST subset, auth);
- sync with the team and cloud;
- LAN discovery;
- the job runner;
- 60 job kinds from `apps/worker`.

That isn't Node, and it works. It talks to native Postgres through the Rust database service (section 2). Moving it to Rust too removes the second web window (about 200 MB) and leaves one Rust process plus the interface. It's the largest piece, so it comes last and is its own decision (section 7, decision 3). Order: gateway and auth first, then sync, then jobs, by how much each one matters.

---

## 4. The order of work

Each phase ships as its own release, behind a switch where that's safer. The app stays usable throughout.

**Phase 0: spike (2–3 days).**
- Build Postgres 19 and run all 113 migrations.
- Run the test suite against it.
- Time the AI clean-up workload and page loads side by side with PGlite while a job runs.
- Go or no-go.

**Phase 1: native Postgres under today's app (about 2 weeks) → 1.3.00.**
- Supervisor, roles, the Rust database service, the data move and its job, and tests on native Postgres.
- Node is still there for now, but connects straight to the socket with `pg`.
- The background window talks to Postgres through the Rust service.
- Removed: PGlite, `pgfs.rs`, the checkpoint and clean-close workarounds, the replay progress, and the analyzer and vacuum rules.
- New performance budget, idle target ≤ 500 MB.

**Phase 2: no Node (about 4–6 weeks, in parallel slices) → 1.4.00.**
- In this order: routing and endpoints → Directory (largest) → Admin › Data → models manager → search → the remaining jobs.
- Then delete the bundled Node, `dist-engine`, `prepare-node.mjs`, `node.entitlements`, and the Node checks in `release.mjs`.
- Idle target ≤ 400 MB.

**Phase 3: background window to Rust (about 6–10 weeks, if decided) → 1.5.00.**
- Gateway and auth, sync, LAN, jobs and the 60 job kinds.
- The second web window goes away.
- Idle target ≤ 300 MB.

**The interface track (about 1–2 weeks, any time alongside):** section 5.

**Windows (stage 6) afterwards.** It's the same Rust code and Postgres for Windows, so it gets much easier: no Node or PGlite to port.

These are estimates for focused work with agents running slices in parallel, as this week. The owner checks each release on their Mac before the next phase starts.

---

## 5. The interface: Folevi for Mac's direction

**What Folevi for Mac does.** One web interface draws the whole window: sidebar, tabs, top bar, every screen, settings and dialogs. Native code does only what a web page can't:
- the menu bar;
- placing the window buttons;
- window dragging;
- the menu bar icon and a quick-add panel;
- notifications, lock, file drag-out, Spotlight, Share, Services;
- updates.

Folevi built a native SwiftUI frame and dropped it on 2026-11-24, because every interface change then needed a second native copy. climbOS already has the right base: React drawing everything in a seamless window. So we adopt Folevi's patterns where climbOS is missing them, and keep climbOS's own identity (Inter, Font Awesome Sharp, the green brand, the UI rules: 12 px radius max, no native browser UI, autosave).

1. **Window.**
   - Transparent, full-size title bar, already in place.
   - The page keeps an empty spot for the window buttons and reports it; the shell moves the buttons there and hides them in full screen.
   - Drag regions reported by the page (`.ui-drag`), measured and kept current like Folevi's `chrome-page.js`.
   - Double-click to zoom.
2. **Menu bar from data.**
   - Every menu (climbOS, File, Edit, View, Go, Window, Help) is described in one place.
   - Three kinds of item: page commands sent to React, app actions, and system actions.
   - The page reports `setMenuState`, so items enable and tick correctly (Go › Leads, View › Sidebar, Find).
   - Our own Quit stays, for the clean shutdown.
3. **Mac marker before first paint.** `<html data-desktop="mac">` before the first paint, with Mac-only CSS:
   - translucent selection, inactive-window dimming;
   - focus rings only after keyboard use;
   - arrow cursor on controls;
   - no text selection on chrome.

   Most of this is in `app_feel` and globals today; it gets one home.
4. **Theme owned by the page.** The page tells the shell light, dark or match system, so the window's appearance follows. Neutral chrome and a solid sidebar, no window-wide glass, as Folevi chose.
5. **One token source.**
   - `packages/design-tokens/tokens.json` generates the CSS variables, a TypeScript module, and a small Rust module for the few native pieces (DMG colours, menu bar icon, launch screen).
   - Control height, radius, shadow and motion scales are checked by lint and a screenshot test.
6. **One bridge contract.**
   - `{plugin, method, options}` with promise replies, plus events.
   - Only the main frame on climbos:// may call it.
   - Large payloads go through the scheme.
   - Optional features are listed at startup.
   - In Phase 2 and 3 the same contract reaches Rust instead of Node or the window.
7. **Native extras, in order of value.**
   - The menu bar icon with sync state.
   - A quick-add panel on a global shortcut: add a lead or note, or search.
   - Notification actions.
   - Drag-out of exports as files.
   - Share.
   - Spotlight for companies and people, which needs care with privacy.
8. **Unchanged.** Sparkle updates and the DMG.

---

## 6. Risks and how they're handled

| Risk | Handling |
|---|---|
| Security-definer functions and RLS behave differently under native roles | Same owner model as PGlite (functions owned by the cluster owner); the app role isn't a superuser; the whole test suite runs on native Postgres in Phase 1; a dedicated RLS test per role |
| Concurrency bugs that PGlite hid | Job claiming gets `for update skip locked`; sync keeps `for update` on its state row; tests run the job runner with several workers |
| Moving 2.7 GB of data | Backup first; resumable job with checks; fall back to PGlite if it fails; the clean-up cache moves to Parquet first, which makes the database much smaller |
| Shipping Postgres (signing, hardened runtime, upgrades) | Built and signed by our script; launch check in `release.mjs`; `pg_upgrade --link` for major versions |
| 24,650 lines of TypeScript to port | In slices behind the same paths and RPC names; each slice keeps its tests; the interface doesn't change |
| Window→Postgres calls over IPC are slower than in-process PGlite | One call per request (`db_query_as`), not three; measured in Phase 0; it ends in Phase 3 anyway |
| Things only the owner can do (Bluesky, X, Shopify, Stripe and other OAuth sign-ups) | Listed per slice; those jobs stay where they are until done |

---

## 7. Decisions for the owner

1. **PostgreSQL 19, bundled and built by our script** (recommended). The source download needs your OK.
2. **Phase order and versions:** 1.3.00 native Postgres → 1.4.00 no Node → 1.5.00 background window in Rust.
3. **Phase 3:** move the background window's code to Rust too (recommended for memory and "one language"), or keep it in the window after Node is gone.
4. **Interface extras:** which of section 5's item 7 you want first.
5. **Start with Phase 0 now,** in parallel with finishing 1.2.07, the speed work already in progress.
