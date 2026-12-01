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

## Order of work
1. **Foundations.** The public facts store, capability and idle detection in the shell, per-Mac caps and pause, and the budget ledger in the relay.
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
