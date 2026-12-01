# climbOS local compute: the team's Macs do the work

The owner's direction (2026-12-01): anything a computer can do locally, such as reading a website and detecting its tech stack, is done on the team's Macs. The result is synced once and reused everywhere. The cloud does only what a Mac can't.

## Decisions (owner, 2026-12-01)

| Question | Answer |
|---|---|
| The main database | Macs stay the working copies, synced through the Cloudflare relay as today. A cloud copy is always complete: the backup, the starting point for a new Mac, and later what climbos.app can read. |
| Which Macs work | Every signed-in team Mac shares the background work. |
| When | Idle and plugged in, with limits. Work stops the moment someone uses the Mac, and each person can pause it or cap it. |
| What a Mac can't do | Local first, with a cloud fallback (port 25, rate-limited crawling, every Mac asleep). Every fallback is logged with its cost. |
| Public facts | Shared team-wide and designed to be shareable across customers later. Private workspace data is never shared. |
| The Directory | A cloud snapshot plus small changes. |
| Freshness | Defaults by type, as long as it costs almost nothing. **Paid sources refresh only when someone asks.** Free sources follow the schedule. |
| Paid APIs | One team budget per provider that any Mac can spend. Results are cached and shared, so nothing is bought twice. |

## What exists today, and what changes

| Today | After |
|---|---|
| Scheduled jobs run only on the Mac holding the sending lease. | Any idle, plugged-in team Mac claims work units. The sending lease keeps only what must be single (sending email, the scheduler). |
| Each workspace checks the same public website again. | A public facts store: one check per subject, reused by every workspace until it's stale. |
| Sync carries changes between Macs; nothing is the complete copy. | An encrypted, complete cloud copy (snapshot plus change log) in R2. A new Mac starts from it. |
| The Directory is built on each Mac that imports. | The Directory is built once, snapshotted to R2, and other Macs download it and then take changes. |
| Paid calls are capped per workspace setting, per Mac. | A team-wide budget ledger in the relay: reserve, spend, settle. |

## Architecture

### 1. Public facts store (the commons)
- **Shape.** A new set of tables keyed by **subject** (a normalised domain, a registry id such as LEI, company number or SIREN, or a feed URL) and **fact kind**:
  - tech stack, versions, DNS (MX, SPF, TXT), TLS and infrastructure, site pages and metadata;
  - registry record, filings and financials, job posts, news items, tenders, mentions, CrUX metrics, subdomains, robots.txt.
- **Each fact keeps** its value, source, evidence URL, observed time, a content hash, confidence, verification, and history (no overwrites).
- **No workspace id and no personal data:** company-level facts only. People's names stay in workspace data. This is what makes it shareable across customers later.
- **Workspaces read facts by subject.** Their own signals, scores and opportunities are derived from facts plus private data, as today.
- **Sync is cheap.** A fact is sent only when its content hash changes. "Checked again, nothing changed" updates a last-checked stamp in batches.

### 2. The work network
- **Unit.** A batch of subjects for one job kind (for example `tech_scan` for 200 domains), with its needs:
  - network;
  - port 25;
  - a local model tier;
  - the Directory;
  - a paid provider;
  - the expected time.
- **Coordinator.** The team's relay Durable Object (`TeamLog`), which is already the team's single point of order.
  - Units are claimed with a lease of a few minutes and kept alive with heartbeats.
  - An expired lease frees the unit for another Mac.
  - Results are idempotent (subject, kind and content hash), so a unit done twice changes nothing.
- **Scheduler.** It runs on the Mac with the sending lease, one at a time.
  - It reads the freshness policy and enqueues units for stale **free** facts of watched and relevant companies.
  - Paid work is never scheduled; it is enqueued only when a person asks (enrich, Run now, open a company).
- **Mac capabilities**, reported by the shell:
  - memory tier and installed models;
  - power source, thermal state, Low Power Mode;
  - idle time (HID idle);
  - metered or constrained network;
  - whether outgoing port 25 works (tested once a day);
  - disk space.
- **Idle rule (default).**
  - Start: idle for 3 minutes, on mains power, thermal state nominal or fair, not metered, not in Low Power Mode, and the person hasn't paused it.
  - Stop: any input, a lid close, a power change or heat. The Mac stops within a second, gives back its leases and keeps nothing half-written.
  - Each Mac has a cap (CPU share, hours a day, bandwidth a day), with defaults the owner can change in Admin › Devices.
- **Politeness across the team.** Each target domain is handed to one Mac at a time, with a shared per-domain rate. robots.txt is a public fact, so all Macs obey the same copy.

### 3. Budget ledger
- **Per provider, one team-wide monthly cap** (Serper, Hunter, DataForSEO, Tomba, Snov, PDL…).
- **A Mac reserves** credits from the relay before calling, settles the actual cost afterwards, and releases what it didn't use. No two Macs can overspend together.
- **Before any paid call,** the public facts store is checked first, so the same lookup is never bought twice.

### 4. Cloud copy
- **Contents.** Encrypted (team key) snapshots of the team's data, plus the relay's change log since the last snapshot, in R2 (the `climbos-updates` account, its own bucket).
- **Schedule.** Nightly from the sending Mac, and after big changes.
- **A new Mac** downloads the latest snapshot and replays the changes after it: minutes, not a full re-sync.
- **The Directory** is snapshotted the same way (Parquet files, compressed), and other Macs then receive only its change rows.
- **Later,** a D1 or read API on top for climbos.app. Not needed for the Macs.

### 5. Cloud fallback
| Work | Local | Fallback |
|---|---|---|
| Email verification (SMTP) | A Mac whose port-25 test passes | The team's Reacher server (Fly.io), as today |
| Website reading and tech scan | Any idle Mac | A Cloudflare Worker fetch from Cloudflare's network, when a Mac is rate-limited or blocked for a domain, or every Mac has been asleep past the freshness window |
| JavaScript-heavy pages | The hidden-window page reader on a Mac | None by default (headless browsers in the cloud cost money). The page is marked "needs a Mac" |
| Local AI (e5, GLiNER, Qwen) | Macs with the models and memory tier | None (no cloud GPUs). Waits for a capable Mac |

Every fallback call is logged with its cost and shown in Admin › Data sources.

### 6. Admin › Devices
For each Mac:
- the work done this week, by kind;
- the leases it holds now;
- its pause state and caps;
- the last idle session;
- its capabilities (port 25, models, tier).

Team-wide: the queue depth by kind, the oldest stale fact, budget use by provider, and fallback use.

## Phase 1 as built (2026-12-01, branch `feat/local-compute-1`)

Not merged, pushed or deployed. One migration (`20261210100000_public_facts.sql`), no new job kinds. The relay change needs a deploy (`pnpm --filter @climbos/relay deploy`) before Macs on this build can make paid calls: without the budget routes a paid call is refused, never made.

### Public facts store
- **Tables** (`public`, so they sync like every public table; no workspace id, no personal data):
  - `public_fact_kinds`: the freshness policy. 17 kinds with default maximum ages (tech, versions and DNS 7 days; TLS, infrastructure and site metadata 14; registry 30; financials 90; jobs 3; news, tenders and robots.txt 1; mentions 7; CrUX 28; subdomains 30). `seo_metrics` (DataForSEO) and `firmographics` (PDL) are `paid` and `on_demand_only`.
  - `public_facts`: the current value per (subject, kind, fact_key), with source, evidence URL, `observed_at` (when this value was first seen), content hash (sha256 of the jsonb text), confidence and verification (the intelligence engine's five levels).
  - `public_fact_history`: every earlier value, never rewritten.
  - `public_fact_checks`: "checked again, nothing changed", per (subject, kind), with an outcome (`ok`, `not_found`, `failed`, `blocked`).
- **Subjects** (`public.fact_subject()`): a domain or URL becomes the bare host ("https://www.Example.co.uk/x" → `example.co.uk`); registry ids are `scheme:ID` (`lei:…`, `gb-coh:…`, `fr-siren:…`, `au-abn:…`); feeds are `url:https://…`.
- **Writes** (service role only): `fact_record()` upserts if changed and answers `new`, `changed`, `same` or `older` (a late result observed before the current value goes to history only, so a slow Mac never overwrites a newer one). `fact_touch()` is the batched last-checked touch; a stamp moves only when it is older than an eighth of the kind's maximum age (at most a day) or the outcome changed, and a fact's own `observed_at` counts as a check.
- **Reads** (people read the tables under row-level security; the helper functions are for the service role until a page needs them): `facts_for(subject, kinds)`, the `public_fact_staleness` view, `fact_staleness(kind, limit)` for the scheduler (nothing for on-demand kinds), and `fact_due(kind, subjects, on_demand)`, the cache check before any fetch or paid call.
- **Code:** `apps/worker/src/facts.ts` (`recordFact`, `recordFactQuietly` in a savepoint so a producer's own writes never fail because of the store, `FactTouches` batches, `factsFor`, `freshFact`, `factsDue`, `factOrFetch`). The one producer wired: the weekly site watch's tech detection (`watch-signals.ts` `recordTools`) also writes a `tech` fact (sorted tools without per-scan evidence strings, so the hash is stable). Existing data paths are unchanged.
- **Measured** (`tests/public-facts.test.ts`, PGlite in Node; the window runtime is 2-3× slower):

  | | sync changes | bytes each (before sealing) |
  |---|---|---|
  | new fact | 1 | ~614 |
  | same value again | 0 | 0 |
  | changed value | 2 (fact + history) | ~705 |
  | re-check after the touch interval | 1 | ~227 |

  | ms | |
  |---|---|
  | record 1,000 new facts (one transaction) | ~255 |
  | record the same 1,000 again | ~188 |
  | touch 1,000 (one statement) | ~97 |
  | `facts_for` one subject, 100k facts | ~0.2 |
  | `fact_due` for 1,000 subjects | ~29 |
  | `fact_staleness(kind, 500)` | ~19 |

### Capability and idle detection (shell)
- `apps/mac/src-tauri/src/compute.rs` with `native/Capability.swift` (its own static library, built by `build.rs`): HID idle time (IOKit `HIDIdleTime`), power source and battery (IOPowerSources), Low Power Mode and thermal state (ProcessInfo), lid (`AppleClamshellState`), metered and constrained network (`NWPathMonitor` `isExpensive`/`isConstrained`), memory tier and pressure, free disk (statvfs on the data folder), cores, and a port-25 test (connect, read the greeting, close; nothing sent; at most daily; `CLIMBOS_PORT25_HOST` overrides the server).
- **The rule** (`blockers()`): may work when idle and calm for 3 minutes, on AC, thermal nominal or fair, network known, online, not metered or constrained, not Low Power, not paused. A disturbance (input, a power or lid change, warmer, Low Power on) restarts the 3 minutes.
- **The monitor thread** starts on the engine's first `compute.*` command, polls every 2 s while the Mac may not work and every 250 ms while it may, and sends `{topic:"compute", kind:"start"|"stop", reasons}` on each change. Tested: stop arrives within 250 ms of input (`the_monitor_thread_stops_within_a_poll_of_input`).
- **Cost:** one reading takes ~64 µs of CPU (`cargo test --lib compute -- --ignored --nocapture`): 0.003% of one core at 2 s polls, 0.026% at 250 ms. `compute.status` reports the thread's own measured CPU share.
- **Commands:** `compute.configure {paused, idleSecs}`, `compute.status`, `compute.capability {dataDir, testPort25}`, `compute.inject` (development builds or `CLIMBOS_COMPUTE_INJECT=1`: pretend readings to test the rule on a real Mac).

### Per-Mac controls (engine and Admin › Devices)
- `climbos_team.device_controls` (synced, created with the sync schema): per Mac `paused`, `cpu_share`, `hours_per_day`, `bandwidth_mb_per_day` (null = team default), and the team's defaults in the row for device `*` (its `paused` pauses every Mac). Built-in defaults: 50% CPU, 8 hours, 2 GB a day.
- `climbos_team.device_capabilities` (synced): each Mac's slow-changing report (tier, memory, cores, installed models, free disk in 5 GB steps, port 25), written only when it changes.
- Rights: the person on a Mac changes that Mac's own (from that Mac); Owners and Admins change any Mac and the team defaults.
- `apps/mac/src/engine/compute/`: `controls.ts`, `capability.ts` (`LocalCompute`: sends the pause to the shell, follows start/stop, `mayWork()` and `onStop()` for phase 2, the report every 15 minutes), `api.ts` (`GET`/`POST /__climbos/devices/compute`), `index.ts` (`startLocalCompute`). Hooks in `main.ts`: start in `startJobs`, the endpoint in `localApi`, stop in `shutdown`; `sync/store.ts` adds the tables to `SYNC_SCHEMA`.
- Admin › Devices › Background work (`apps/web/src/app/admin/devices/compute-panel.tsx`): this Mac's state in words, each Mac's switch, limits (autosave) and capabilities, team defaults for Owners and Admins, and the paid services' team budget this month. The page's desktop twin (`page.desktop.tsx`) already re-exports the page, so the panel is in the bundle; the inventory is unchanged.
- Phase 1 stores and shows CPU share, hours and bandwidth; the work runner enforces them in phase 2.

### Team budget ledger
- Relay (`apps/relay/src/budget.ts`, in each team's `TeamLog`): `budget_reserve` (client-made token, so a retry gets the same answer), `budget_settle`, `budget_release`, `budget_caps`, `budget_status`. Monthly per UTC month. Each reservation carries the cap the Mac knows and its setting's `updated_at`; the newest wins. Amounts in millionths of the provider's unit. A hold runs 15 minutes; one that runs out unsettled counts as spent in full until a late settle corrects it. Atomic because the Durable Object runs one request at a time and the ledger is synchronous SQL. Tested with eight simulated Macs (`budget.test.ts`) and checked on `wrangler dev --local`.
- Engine (`compute/budget.ts`, `RelayBudget`) and worker (`apps/worker/src/team-budget.ts`, `paidCall`, `setTeamBudget`, `teamCap`): Hunter (`hunterSteps`) and DataForSEO (`digital_estimates`) reserve before each call and settle what the provider charged; the local monthly caps stay as a second guard. No team or no relay: the call is refused with a message ("…couldn't reach the team's budget in the climbOS cloud, so it didn't call Hunter (a paid service). Nothing was spent…"), Hunter stops for the run and tells the enrichment's progress, DataForSEO stops its run and reports why. Settles that can't be delivered are retried every minute. The hosted worker sets no client and behaves as before.

### What phase 2 needs from stage 5
- The job runner in the background window, so the work network's claim/lease/heartbeat loop runs there; `startLocalCompute` called from `window-main.ts` as from `main.ts` (the endpoint and the budget client too), and the paid adapters' `setTeamBudget` set in that runtime.
- A way for the runner to cancel a running unit cleanly on `LocalCompute.onStop` (abort signals through tasks), and per-unit CPU and bandwidth accounting so the caps can be enforced.
- The worker's remaining tasks (tech scan, website reads, DNS/TLS, registry lookups) runnable in the window, so they can become work units that write facts.

## Order of work
1. **Foundations** (built, see "Phase 1 as built"). The public facts store, capability and idle detection in the shell, per-Mac caps and pause, and the budget ledger in the relay.
2. **The work network.** Relay claims, leases and heartbeats; the scheduler with the freshness policy; and the first job kinds moved onto it (tech scan, website read, DNS/TLS, registry lookups, news and job feeds, embeddings).
3. **Cloud copy.** Encrypted snapshots plus the change log in R2, starting a new Mac from them, and the Directory snapshot.
4. **Cloud fallback.** A Worker fetch proxy for blocked and rate-limited reads, and routing email checks by port-25 capability.
5. **Admin › Devices and quality.** Per-Mac and team views, tests across two or more Macs (a simulated team in tests, then two real Macs), and the performance budget.

Steps 2 to 5 build on stage 5's job runner in the background window (docs/mac-architecture-plan.md), so the work network lives in shared code that both runtimes use.

## Rules carried through
- Never invent data.
- Respect robots.txt and every source's terms.
- No scraping behind logins.
- Personal data stays in the workspace and never goes into public facts.
- Cloud copies are encrypted.
- The performance budget must still pass, and a working Mac never makes its person's app stutter.
