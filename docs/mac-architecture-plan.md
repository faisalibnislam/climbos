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

Custom Rust stays at two small modules plus the shell (the Directory's is a crate of its own, `src-tauri/directory`). Everything else is TypeScript or plugins Tauri maintains.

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

### 2. Directory, imports and clean-up in Rust (built 2026-12-01, branch `mac/stage2-directory`)
- ✅ **DuckDB through `duckdb-rs`** (`src-tauri/directory`, crate `climbos-directory`, `duckdb = "=1.10506.1"`: DuckDB 1.5.6, the version node-api bundled, so existing Parquet files read unchanged). The shell answers the engine's `duck.*` requests (run, read, appenders, DuckDB's progress estimate, interrupt, several named databases), so the engine's SQL for search, facets, merge and rebuild, key indexes, lookups and Admin › Data runs there unchanged. The module talks to DuckDB through duckdb-rs's bundled C API (`duckdb::ffi`): the high-level `Connection` hides the handle that progress and interrupt need. `climbos-dirhost` answers the same lines for tests, the bench and a bare `node dist-engine/main.mjs`. Overture (Find) runs on it too, with httpfs.
- ✅ **Imports in Rust:** CSV, Excel (calamine's streaming reader), JSON and NDJSON, Parquet, plain pg_dump and mysqldump (never executed), pg_dump archives through the Mac's pg_restore, and SQLite (rusqlite), streaming with progress events and resume cursors (`dir.source.*`). Live Postgres and MySQL imports stay in TypeScript (`databases.ts`): they wait on the network, not the CPU.
- ✅ **Clean-up rules in Rust** (`src/clean/`): names, titles with seniority and department, companies, places, industries and sizes, which the import ran in TypeScript once per distinct value (`dir.fill_lookups`). Emails, phones, links and postcodes stay DuckDB SQL built from the TypeScript lists (already parity-tested). Word lists come from the TypeScript by a generator (`scripts/clean-data.mjs --check`). `clean-parity.test.ts` runs 8,233 values through 18 functions both ways: identical.
- ✅ **Incremental rebuild:** `rebuild-state.json` keeps the trust ranking the records were merged with and the ids changed since (each import's new and touched people, each batch of changes). The rebuild job re-merges just those in passes of up to 150k (one delta each); after a trust change only people with more than one source or with changes. Over 30% of the directory (and 2M people) it does a full rebuild; `{"full": true}` forces one.
- ✅ **Tantivy index on disk** beside each search-table version (`search/v<N>/text`): built with the table, updated with its deltas, erased people merged out of its files. Keyword searches take the matching ids from it (`dir.index.match` → a temp table on the query's connection); DuckDB does filters, counts, facets and sorting. A directory from before gets its index in the background; until then searches scan the words as before.
- ✅ **Memory caps:** 512 MB for searches; imports, rebuilds, deletes, enrichment and change batches run inside `Duck.heavy` with the larger cap (an eighth of the Mac's memory, 2 GB on 16 GB). DuckDB closes after heavy jobs and macOS gets the freed pages back (`malloc_zone_pressure_relief`).
- ✅ `@duckdb/node-api` and the DuckDB child process are out of the Mac app (the server worker keeps its own for Overture).
- **Window mode (stage 3):** `window-main.ts` uses the same shell requests, so the Directory works with `CLIMBOS_RUNTIME=window` too. When Node goes (stage 5) the SQL builders move into the window and call the same `duck.*`/`dir.*` commands through a Tauri command instead of stdio; nothing in Rust changes.
- **Done when:** all directory and data tests pass against the Rust module ✅; at 50M, search is no slower than 1.0.00 ✅ except sorting by employees (22% slower); an incremental rebuild after a small import takes seconds ✅; peak memory under about 2 GB ✗ (see below).
- **Measured** (M5 Pro, 48 GB, other builders loading the machine, heavy cap 2 GB, 8 threads; 1.0.00 code at 4c5e39e against this branch, same synthetic files):

  | Measure | 10M before | 10M after | 50M before | 50M after |
  |---|---|---|---|---|
  | Import | 151 s | 120 s | 588 s | 570 s |
  | Full rebuild (then indexes, companies, search table) | 95 s | 97 s | 538 s | 438 s |
  | Rebuild after a 10,000-row import | 95 s (always full) | 3.9 s | 538 s (always full) | 12 s |
  | Searches, Apollo-style (filters, facets, sort) | 134–220 ms | 129–242 ms | 491–930 ms | 448–780 ms; sort by employees 722 ms (1.0.00: 591) |
  | Keyword searches (name word, two words + facets) | 640, 629 ms | 344, 381 ms | 1,702, 1,770 ms | 1,267, 1,078 ms |
  | Peak footprint (engine + DuckDB) | 6.24 GB | 7.03 GB (full rebuild); 1.5–2.0 GB for a small import, the incremental rebuild and searches | 7.01 GB | 9.51 GB (search index build reading a materialised result; streamed since: 1.6 → 0.7 GB at 10M) |

  50M searches are medians of three on the same directory without the bench's deltas (with two deltas from the incremental rebuild: 514–884 ms); everything else is one bench run. Searches need 1 GB from 20M people (512 MB ran out of memory on keyword searches at 50M); a search past its cap retries with the heavy cap. A 10,000-row import still rewrites the whole people version (22 s at 10M, 344 s at 50M): folding small imports in as deltas is next. The engine (Node + PGlite) is about 1.3 GB of each peak. DuckDB's own buffers stay within the cap; the rest is Parquet buffers per thread and memory macOS hasn't reclaimed yet. Getting the whole app under 2 GB needs stage 3's PGlite move and a lower heavy cap (1 GB) measured at 50M.
  - Size: shell binary 9.6 → 55.4 MB (DuckDB, Tantivy, calamine, SQLite); engine resources 188.8 → 80 MB (no node-api).

#### AI clean-up (branch `feat/directory-ai-clean`, 2026-12-01, not merged)

Owner's decisions (2026-12-01): right after each import, in the background; the import finishes at today's speed with the rules, then a pass improves what they couldn't, with a bar that says what is happening and what is slow, and searches improve as it runs. Sure fixes apply on their own (originals kept, undoable); unsure ones go to a review list. Local AI only, the smallest model that is good enough, never slowing the Mac.

- **What it cleans** (`packages/leads/src/directory-clean/`): (a) job titles to seniority and department, plus a region (EMEA, DACH, a country) taken out of the title; German, French and Spanish levels and areas, German compounds included ("Vertriebsleiterin"); (b) company names: the ways one company is written grouped under its most used name without the legal ending, **only with evidence** (the same domain, or the same city and country for names without a domain) and only when the names agree (the same name without legal ending and noise, one inside the other, or initials); a similar name alone never groups; (c) industry text in other languages or combined ("Software & IT Services") to the climbOS list; messy places (an address in the city column, "Greater Munich Area", a postcode, a country in another language, a state that names the country) to city, region and country; (d) junk and team-inbox rows the import kept: a team inbox with or without a name (info@, kontakt@, ventas@), test and demo names, digits in a name, no letters, repeated letters, no vowels. The import already refuses test addresses, throwaway inboxes and exact placeholder names.
- **The job** (`directory_ai_clean`, `apps/mac/src/engine/directory/ai-clean/job.ts`, on the Directory's queue through `DIRECTORY_JOB_KINDS_SQL`): queued by every finished import for its dataset (and by Run in Admin › Directory). Phases: collect the **distinct** values the rules left unresolved (DuckDB group-bys over the dataset's people, never per row; titles with no department or a region, places without a country or with an address, industry text not on the list, company names written more than one way per domain or place, and the junk candidates of the whole directory) → rules → apply → e5 / GLiNER on the rest, most-used first, in batches → apply → Qwen on the few most-used values still without an answer (switch, off by default) → apply. Each value's row is its own checkpoint (its stage), so a stopped or interrupted run carries on where it was; Stop keeps what is done. Model batches wait while the Mac is in use (input in the last 5 s, from the shell's idle monitor), on battery below 20% and under memory pressure, and go through the models service's slots (two at a time, one on battery); the bar says "Paused: …" or what is slow.
- **Cache and provenance** (`public.directory_clean_values`, synced to the team, value-level facts with no personal data): one row per distinct value with the suggestion, `cleaned_by` (rule, e5, gliner, qwen), confidence, the model's pinned version, the pipeline it was worked out with (rules version and the installed models' versions), the status (applied on its own, waiting for review, accepted, rejected, undone), the first dataset, run and batch, rows seen and up to two example company names. A later import reuses every value worked out with at least today's models; a person's decision always stands. A place with a street or house number is stored under a hash of its key with only the cleaned place, never the address. Junk patterns and their decisions are person-level and stay on this Mac (`climbos_local.directory_clean_junk`); the flags are a Parquet file of person ids.
- **Applying** (`ai-clean/overlay.ts`): the merged records never change. The applied suggestions (auto or accepted, field switched on) are written as small Parquet files per field; the search table joins them when it builds rows (`searchRowsSql`), so seniority, department, industry, place and company name filters see the cleaned values, and only the people whose values changed are refreshed (a delta; a rebuild past 30% of the table). A cleaned place in a blocked region hides the person; it never shows anyone the import blocked. Undo is a status change and the same apply. Junk rows are left out of every search unless **Show flagged rows** is on (Leads › Directory › Contact).
- **Admin › Directory › AI clean-up** (`apps/web/src/app/admin/directory/ai-cleanup.tsx`, its own section so the duplicates work stays separate): a switch per field (and Qwen) that saves at once; counts per field (fixed automatically, accepted, waiting for review, rows affected) with Undo all; each dataset's last run with Run again and Undo its fixes; the review list (original → suggestion, confidence, method and reason, example companies, rows) with Accept and Reject on chosen values, accept all above a confidence, and Undo of applied values; a live bar per job. Every action is an engine RPC (`climbos_directory_ai_clean_*`), so the desktop bundle runs the page unchanged (no server action to twin).
- **Shared with smart search:** every e5 title vector the pass works out also goes to smart search's title store (`ValueVectors.addEmbedded`), which uses the same model, text and int8 scale, so a title is embedded once.
- **Models behind a small interface** (`CleanModels`, from `LocalModelsService.cleanModels()`): the shell's `models.embed`, `models.extract_entities` and `models.generate_json` for now. When the local AI router (`feat/local-ai`) lands, `cleanModels()` returns the router's handle; nothing else changes.

**Quality gate** (`node packages/leads/quality/run.mjs --gate directory-clean [--tiers none,8gb,16gb]`, results `packages/leads/quality/results-directory-clean.json`). Labelled values: 679 titles the import's rules leave without a department or with a region (real team-page titles from the 2b gate, plus German, French, Spanish and English ones written for this gate), 68 industry texts the import can't match, 69 messy places, 69 company name pairs (same or not, with their evidence) and 129 rows for junk, in English, German, French and Spanish. Each value goes to the tuning or the held-out half by a hash of its text; a method applies on its own from the lowest confidence at which the tuning half was 95% precise (5 suggestions or more), and the rules were improved only from the tuning half's mistakes. Held-out half:

| Field | Method | Suggestions | Precision % | Recall % | Applies on its own |
|---|---|---|---|---|---|
| Titles (department) | rules | 86 | 96.5 | 26.2 | yes, from 0.8 |
| Titles (department) | e5 (nearest of ~4,600 labelled titles) | 254 | 43.7 (66 at ≥ 0.96 on the tuning half) | – | no; review from 0.94 |
| Titles (department) | Qwen3-1.7B, on 60 titles e5 was unsure of | 2 placed, 58 "other" | – | – | no; switch off |
| Titles (level) | rules / e5 | 86 / 254 | 86.0 / 62.2 right | – | with the department |
| Industries | rules | 26 | 96.2 | 96.2 | yes, from 0.7 |
| Industries | e5 / Qwen | 0 left after the rules (tuning: 1 of 3) | – | – | no; review from 0.86 |
| Places | rules | 30 | 100 | 96.8 | yes, from 0.7 |
| Places | GLiNER / Qwen | 1 / 1 left after the rules | – | – | no; review |
| Company names | rules (same domain or place) | 13 at ≥ 0.87 | 100 | 61.9 | yes, from 0.87 (one name inside the other, 0.86: review) |
| Company names | e5 on same-domain pairs the rules couldn't call | 9 | 22.2 | – | not used |
| Junk | team inbox, no name / with a name | 9 / 6 | 100 / 100 | – | yes |
| Junk | test or demo name / digits | 15 / 6 | 86.7 / 100 | – | yes |
| Junk | no letters / repeated letters / no vowels | 4 / 7 / 2 | 100 / 100 / 100 | – | yes / yes / review (tuning 1 of 3) |
| Junk | GLiNER letting a flagged name go | 3 let go, all junk | – | – | off |

What it says: the rules carry this pass. e5's nearest labelled title is right for under half of the titles the rules leave (many of them have no department at all, and e5 always gives one), so it only fills the review list, and only near-certain matches; Qwen answered "other" for almost every unsure title. Company names never group on a similar name: with the same domain, the rules' "same name" and "initials" calls were all right; e5 on the rest was worse than chance. Recall of junk is per rule (the junk set has team inboxes, test names and garbage in roughly equal parts); German and Spanish placeholder names ("Max Mustermann", "Nombre Apellido") aren't caught yet. Defaults follow the numbers: every field on, Qwen off, e5 and GLiNER to review only. Found on the way and fixed (2026-12-02): the import's title rules read "Président" as "pr" (public relations) because an accented letter ended a word in their pattern; word edges are now any non-letter, in TypeScript, Rust and SQL alike.

**Measured at 1M rows** (`bench-ai-clean.ts`; M5 Pro 48 GB **shared with other builders at a load average of 37–47**, so times are pessimistic; heavy cap 2 GB; e5 and GLiNER loaded through the `climbos-models` CLI, Qwen off as by default; a synthetic file with English, German, French and Spanish titles, a long tail of odd titles, combined industry texts, messy places and street addresses, three spellings per company domain and 0.2% junk; then a second file of 200,000 new people with the same kinds of values):

| | First import (1M rows) | Second import (200k rows) |
|---|---|---|
| Import itself | 44 s | 44 s |
| Distinct values found | 18,120 titles, 648 industry texts, 7,063 places, 98,777 company name variants, 22 junk patterns | 3,722 titles, 648 industry texts, 1,463 places, 98,753 company name variants |
| Fixed automatically | 114 titles (149,090 rows), 637 industries (24,803 rows), 7,063 places (90,800 rows), 98,777 company names (856,489 rows), 5,160 rows flagged | (cache) |
| To review | 19 titles, 3 industries | – |
| Clean-up, total | 176 s | 64 s |
| Finding values (DuckDB) | 3.1 s | 3.6 s |
| Rules | 17 s | 12 s |
| Updating searches (first apply: the search table rebuilt, company names touch 86% of people) | 25 s | 21 s |
| e5 on the 18,004 titles the rules left (~6.6 ms a title) | 120 s | 20 s |
| Updating searches again | 8.5 s | 5.4 s |
| Cache hits | – | company names 99.9%, industries 100%, titles 3.3% (all 121 repeated titles; the other 3,601 are new long-tail titles), places 1.6% (postcodes make most place texts new) |
| Peak footprint while cleaning (engine + DuckDB + models) | 1.2 GB + 1.37 GB + 0.52 GB = 3.1 GB | 1.4 + 1.0 + 0.5 = 2.9 GB |
| Searches during the pass (p50 / p95; before it: 101 / 213 ms) | 219 / 570 ms, 77 searches | |
| Engine event loop during the pass (p50 / p99 / max) | 23 / 175 / 820 ms | |

DuckDB stays inside its 2 GB cap; the import itself peaks higher (3.4–4.4 GB of DuckDB's process, as stage 2 measured). The first 1M-row run held the engine's thread for up to 6 s (rules over 176,000 company names in one go, and e5's nearest-title search for 256 titles at a time); rules now go 1,000 values (or company groups) at a time and the nearest search pauses every 16 titles, which brought p99 from 740 to 175 ms. The 0.8 s that remains is a single PGlite statement or a result read; worth a look with `CLIMBOS_PERF_TRACE=1` in the app. In the app the pass also waits while the Mac is in use, so these times are the floor, not what a person at the Mac sees.


### 2b. Local AI models for enrichment (built 2026-12-01, branch `mac/stage2b-models`)

Small models that run on the Mac (and later Windows) to fix where rules are weakest. Free per use, offline, and contact data never leaves the computer. The AI provider (Claude or OpenAI) stays for writing, planning and Ask climbOS.

**Models** (chosen 2026-12-01; licences and versions checked again when built, and swappable by config)

| Job | Model | Licence | Size on disk | Memory while running | Runtime |
|---|---|---|---|---|---|
| Embeddings: titles, industries, signals, duplicates, look-alikes, search by meaning | `intfloat/multilingual-e5-small` (118M parameters, 384 dimensions, ~100 languages) | MIT | ~120 MB (int8 ONNX) | < 300 MB | ONNX Runtime (`ort` crate) |
| People and job titles in page text | GLiNER multilingual (`urchade/gliner_multi-v2.1`): zero-shot entity extraction with labels person, job title, company, location | Apache-2.0 | ~200 MB (quantized ONNX) | < 500 MB | ONNX Runtime |
| Messy pages the first two can't parse; one-line company summaries | Qwen3-1.7B Instruct, with Qwen3-4B Instruct on Macs with 24 GB or more | Apache-2.0 | 1.1 GB / 2.5 GB (GGUF Q4_K_M) | ~2 GB / ~4 GB | llama.cpp (`llama-cpp-2` crate), JSON-schema-constrained output |
| Lead scoring that learns | Logistic regression or small gradient-boosted trees trained on this team's outcomes (replied, booked, won) | Ours | KBs | Tiny | Rust (`linfa`) or TypeScript |
| Look-alike and meaning search index | HNSW vector index on disk (DuckDB VSS or the `usearch` crate) over the e5 embeddings | MIT / Apache-2.0 | ~0.5 KB per company | Index pages load on demand | Rust |

**Memory tiers:** 8 GB Macs get embeddings and GLiNER only; 16 GB adds Qwen3-1.7B; 24 GB or more uses Qwen3-4B. Windows follows the same tiers (llama.cpp on CPU, Vulkan or CUDA).

**Delivery:** models aren't in the DMG. They download on first use from R2 (`updates.climbos.app/models/<name>/<sha256>`), are checked against their SHA-256, are stored in the data folder, and show a progress bar. Admin › Settings shows what's installed and can remove it.

**Where each runs in enrichment**
1. **People:** rules first. When a team or about page yields fewer people than it has name-like headings, GLiNER reads the page text. If it's still thin and the page is short enough, Qwen extracts `{name, title}` as JSON. Every person found by a model is marked with its source and confidence.
2. **Titles:** rules first; unmatched titles go to the nearest labelled title by e5 similarity (a labelled set of ~3,000 titles across seniority and department), and below a threshold stay "other".
3. **Industry:** e5 similarity between the site's about text and the category descriptions, top 3 with scores.
4. **Signals:** news and job posts are compared with signal prototypes ("raised funding", "hiring sales leadership", "opened an office", "launched a product"). Only those above a threshold become signals; Qwen can confirm the top ones on larger Macs.
5. **Duplicates:** e5 similarity proposes match candidates (like nickname matches, at 0.8), never automatic merges.
6. **Look-alikes and meaning search:** "companies like these 10" and free-text queries search the vector index, combined with the directory's filters.
7. **Lead scoring:** once a workspace has enough outcomes (about 50 replies or wins), a small model learns weights from them, shown next to the fixed score with its reasons, and the owner chooses which ranks.

**Quality gate:** a test set of ~200 real companies with the right people, titles, industries and signals written down. Each model step turns on only where it beats the rules on that set (people recall and precision, title and industry accuracy, signal precision), and the scores are re-run whenever a model or rule changes.

**Resources:** model work runs in the background job queue, a few companies at a time. It pauses on battery below 20% and when the Mac is under memory pressure, and never blocks the interface.

**Done when:** on the test set, people found per company and title accuracy rise against today's rules with no drop in precision; signals have fewer false alarms; look-alike search returns in under a second at 1M companies; and an 8 GB Mac stays responsive.

**Progress (built 2026-12-01, branch `mac/stage2b-models`, not merged):**
- ✅ **Runtime in Rust** (`src-tauri/src/models/`): ONNX Runtime through `ort` 2.0.0-rc.15, linked statically (no dylib to sign; build.rs adds clang's runtime for its `@available` checks), Hugging Face `tokenizers` 0.23.2, and llama.cpp through `llama-cpp-2` 0.1.161 with Metal and JSON-schema grammars. Shell commands `models.embed`, `models.extract_entities`, `models.generate_json`, `models.status` (tier, memory pressure, battery), `models.install`/`cancel`/`remove`, `models.unload`; idle models are let go after five minutes. `climbos-models` (`--features models-cli`, never in the app) serves the same commands over stdio for the quality gate.
- ✅ **Models and delivery** (`packages/leads/src/models/manifest.ts`): all prebuilt, none converted here; licences checked against Hugging Face on 2026-12-01.

| Model | Source (pinned commit) | Licence | Files | Tier |
|---|---|---|---|---|
| e5-small | intfloat/multilingual-e5-small @614241f6, `onnx/model_qint8_avx512_vnni.onnx` (the authors' int8) + tokenizer | MIT | 118.3 + 17.1 MB | all |
| gliner-multi | onnx-community/gliner_multi-v2.1 @6ddaeb94, `onnx/model_int8.onnx` + tokenizer (conversion of urchade/gliner_multi-v2.1) | Apache-2.0 | 349.1 + 16.3 MB | all |
| qwen3-1.7b | unsloth/Qwen3-1.7B-GGUF @d7f544ee, Q4_K_M (Qwen publishes only Q8_0 at this size) | Apache-2.0 | 1,107.4 MB | 16 GB |
| qwen3-4b | Qwen/Qwen3-4B-GGUF @bc640142, Q4_K_M (Qwen's own) | Apache-2.0 | 2,497.3 MB | 24 GB+ |

  Files download on first use (Admin › Settings, Owners and Admins) from `updates.climbos.app/models/<name>/<sha256>/<file>`, resumable, checked for size and SHA-256, into `<data>/models/`; `CLIMBOS_MODELS_URL` points at a folder, `file://` or local http for testing. Not uploaded yet: `node apps/mac/scripts/models-upload.mjs <folder>` checks the files and prints the commands (wrangler under 300 MB, the AWS CLI's multipart upload to R2's S3 endpoint above). GLiNER int8 is 349 MB, not the ~200 MB planned.
- ✅ **Steps** (`packages/leads/src/models/`), each with a switch (platform setting `local_models`): people on thin team pages (GLiNER on team and about pages only; quote and review authors, title-like and company names dropped; names must be in the page; source and confidence kept on the contact), Qwen for pages still thin (its own switch), titles by the nearest of ~4,600 labelled titles (department at 0.85, level at 0.9), industry top 3, signal prototypes (rules first, model fills), duplicate suggestions (never merged), one-line summaries, learned lead scoring (logistic regression from 50+ outcomes; library and switch only, not shown in the interface yet), an int8 vector index for the Directory's look-alike search to plug into.
- ✅ **Resources:** model work runs inside the enrichment job, at most two companies at a time; it skips with a logged reason on battery below 20% or under memory pressure. Admin › Settings › Local AI models (after Free data sources): tier, models with sizes and licences, Download with a progress bar (size, speed, time left, slow-connection note), Stop, Remove, step switches.
- **Quality gate** (`packages/leads/quality/`): 201 real companies (8 segments: US local, UK/Ireland, DACH/Benelux/Nordics, Southern Europe/Latin America, APAC/Middle East/Africa, startups, professional services, large organisations; 30+ countries; Elementor, Divi, WPBakery, Wix, Squarespace, Webflow, Framer, Drupal, AEM, Next.js…), 3,496 people and 273 headlines written down by hand, page snapshots stored offline. Thresholds were set on the even half; the table is the **held-out odd half** (100 companies, 1,715 people, 137 headlines), run through the same Rust code on an M5 Pro (48 GB; tiers simulated):

| Step | Metric | Rules | 8 GB | 16 GB | 24 GB |
|---|---|---|---|---|---|
| People | precision % | 94.1 | **94.1** | 92.3 | 93.7 |
| People | recall % | 65.9 | **78.5** | 81.6 | 81.3 |
| People | found per company | 12.0 | 14.3 | 15.2 | 14.9 |
| People | ms per company (model part) | 23 | 600-1,070 | 3,660 | 4,005 |
| Titles | level right % | 86.1 | **87.4** | 87.4 | 87.4 |
| Titles | department right % | 55.2 | **65.8** | 65.8 | 65.8 |
| Titles | both right % | 49.5 | **58.3** | 58.3 | 58.3 |
| Industry | rules, else model: exact % | 36 | **37** | 37 | 37 |
| Industry | rules, else model: fair % | 43 | **52** | 52 | 52 |
| Industry | model top 3 has it % | – | 73 | 73 | 73 |
| Signals | model alone: precision % / false alarms / recall % | 70 / 3 / 31.8 | 75 / 1 / 6.8 | same | same |
| Signals | rules, else model: precision % / false alarms / recall % | 70 / 3 / 31.8 | 66.7 / 4 / 31.8 | same | same |
| Duplicates | re-typed copies found % / false pairs (synthetic) | – | 100 / 0 | | |
| Summaries | ms per company | – | – | 898 | 1,226 |
| Memory | peak MB (all of the tier's models loaded) | – | 1,118 | 2,663 | 4,064 |

  Tuning half (101 companies, 8 GB): people precision 86.9 → 87.8%, recall 38.0 → 46.7%; titles both right 39.0 → 49.0%; industry fair 38.6 → 51.5%. **On by default:** people by GLiNER, titles, industry. **Off:** Qwen for people (precision drops), signals (model alone misses most signals; rules-then-model loses precision on the held-out half), duplicates, summaries and learned scoring (nothing to compare against yet). Re-run: `node packages/leads/quality/run.mjs [--split odd|even|all] [--tiers …]`.
- Not done: look-alike search at 1M companies (waits for stage 2's Directory; the index module is ready), learned scores in the interface, Windows.

#### Local AI for every feature (built 2026-12-01, branch `feat/local-ai`)

Owner's decisions (2026-12-01): every AI feature runs on a Mac first and the cloud only when no Mac can run it or the local answer fails its checks, with the reason logged; each feature uses the **smallest model that passes its quality bar** (the memory tier is only a ceiling); bigger models only where a smaller one fails and the gain is meaningful; speed budgets per feature; reuse a loaded model rather than swapping; weak Macs hand work to a capable team Mac once the shared work network exists (cloud with the reason until then); the cloud fallback is a chain (Anthropic → OpenAI → Gemini by default) held to team-wide spending limits.

**Models** (all Apache-2.0, GGUF Q4_K_M, pinned to a Hugging Face commit with SHA-256 and size in `packages/leads/src/models/manifest.ts`; architectures `qwen35`/`qwen35moe` are in the pinned `llama-cpp-2` 0.1.161):

| Model | Source | Size | Params (active) | Ceiling tier |
|---|---|---|---|---|
| Qwen3.5 2B | unsloth/Qwen3.5-2B-GGUF @f6d5376b | 1.28 GB | 2B | 16 GB |
| Qwen3.5 4B | unsloth/Qwen3.5-4B-GGUF @e87f1764 | 2.74 GB | 4B | 16 GB |
| Qwen3.5 9B | unsloth/Qwen3.5-9B-GGUF @3885219b | 5.68 GB | 9B | 24 GB |
| Qwen3.6 35B-A3B | ggml-org/Qwen3.6-35B-A3B-GGUF @52f9f9b8 | 20.54 GB | 35B (3B) | 32 GB |

Qwen3-1.7B and Qwen3-4B stay for enrichment exactly as gated in stage 2b (`defaultFor`). Tiers: 8 GB (< 12 GiB, no language model), 16 GB (12–20), 24 GB (20–30), 32 GB (≥ 30; `src-tauri/src/models/system.rs`). `llmsWithin(tier)` lists what a Mac may load; the feature's gate decides which it does load. A load still has to fit the memory macOS reports free with 1 GB headroom (`ensure_room`; the 35B model needs ~22.4 GB), one language model at a time, idle unload after 5 minutes (30 s under memory pressure), every model unloaded on quit.

**Router** (`packages/plan/src/ai/run.ts` `runAiWith`, shared by the web app, the worker and the engine; route choice `local/route.ts`, local model `local/model.ts`, checks `local/checks.ts`, cloud chain and limits `cloud.ts`, prices `prices.ts`):
1. Local first when a local port is registered (the Mac engine, `apps/mac/src/engine/models/ai-local.ts`, started by `router-start.ts`). The feature's own call (`generateText` + `Output.object`) runs unchanged on a `LocalLanguageModel`: the zod schema becomes a llama.cpp grammar and is also shown to the model with its field descriptions; Qwen's thinking is off. The feature's checks (citations, uncited claims, invented numbers, safety) run as on the cloud; then the router's: format, length, refusal, language.
2. Choice (`routeAi`): Balanced = smallest approved model within the tier; Faster = quickest approved; Higher quality = a bigger approved model only when it scores ≥ 0.05 better; an approved model already loaded is reused instead of swapping. One answer at a time (`LlmQueue`), a person waiting ahead of background work; background work waits on battery below 20% or under memory pressure (route "paused").
3. Cloud only when: no model passed the gate (`not_approved`), the model needs a bigger Mac (`no_capable_model`, with the tier need; hand-off returns `handoff` once phase 2 offers it), not downloaded (`not_installed`), paused, the local answer failed its checks (`local_failed_checks`) or the model couldn't run (`local_error`). Each fallback and each cloud attempt goes to `public.ai_route_events` (feature, reason, tier, provider, model, outcome, latency, tokens, cost).
4. Cloud chain: providers in the team's order (`ai_cloud_chain`), each switched on and holding a key (the workspace's own, else the platform's; Gemini's platform slot is `google_ai`, its own-key slot `ai_google`). An auth, quota, rate-limit, server or timeout error, or the provider's own spending limit, moves to the next; a refusal or a failed check does not. No provider at all: "No cloud AI is set up…".
5. Accounting: local runs are `start_ai_run(provider 'local')`: no credits, outside the daily and failed-run caps (`20261214100000_local_ai.sql`). Each cloud attempt is its own run, charged and refunded by the existing rules, so only the answering attempt keeps its credits.
6. Task needs: `aiTaskNeeds()` / `jobTierNeed()` (`local/needs.ts`) give every AI feature and AI job kind its model-tier need from the gate, for the work network (stage 5's `TASK_NEEDS` `model`).

**Cloud AI spending** (`apps/mac/src/engine/models/cloud-budget.ts`): every cloud call holds its estimate (prompt size and maximum output at the model's price) from the relay ledger's buckets `ai_cloud` (team total, $10 a month by default), `ai_<provider>` (only when set) and `ai_day_<yyyymmdd>` (only when set), settles from the provider's reported usage, releases on failure. Own-key runs count too. A provider over its limit is skipped; over the total, cloud stops ("Cloud AI limit reached for December: $10 of $10. Raise it in Admin › Local AI models."); no relay or no team, no reservation, no cloud call. 80% and 100% of any limit notify Owners and Admins once a month (bell, `ai.spend_limit`, plus a Mac notification). Limits are in Admin › Local AI models and in Admin › Data sources › Monthly caps (0 for a provider or the day means no limit of its own). Prices (`packages/plan/src/ai/prices.ts`, checked 2026-12-01 on the providers' pages): Haiku 5.5 $0.10/$0.50 (≤ 100k prompt), Sonnet 5.5 $2/$10, GPT-5.4 mini $0.75/$4.50, GPT-5.4 $2.50/$15, Gemini 3.5 Flash-Lite $0.30/$2.50; Gemini 3.5 Flash had no row on Google's page, so it is held at the table's highest price ($2.50/$15) until checked.

**Admin › Local AI models** (`apps/web/src/app/admin/settings/local-ai.tsx`, engine `ai-admin.ts`): "Use cloud only when needed" (features local, runs local vs cloud this month, what local saved), the mode (Balanced, Faster, Higher quality), each feature's state (Local / Local-approved / Cloud-backed) with the model, why, and every model's score, speed and memory, the language models by tier with this Mac's tier, the cloud chain (up/down, on/off, key set, last success and failure, runs and spend this month), spending (limits with autosave, spent and left, by provider, feature and day), and the fallback log. Members see it; only Owners and Admins change it.

**Quality gate** (`packages/plan/quality/`: `cases.ts` 63 labelled examples, ≥ 3 per feature, inputs from the repository's fixtures, references hand-written from them; `ai-gate.ts` writes `src/ai/local/approvals.ts` and `results-ai.json`). Each case runs the feature's real production call on the local model through the app's Rust code (climbos-models CLI), then the router's checks. Bar: 90% of cases pass every check, mean rubric score ≥ 0.8 (failed cases score 0), and the speed budget (interactive: first token ≤ 1 s, answer ≤ 8 s; background: ≤ 15 s and ≤ 120 s). **No cloud key was configured on this Mac**, so the baselines are the hand-written fixture references, not live cloud outputs; no cloud call was made ($0).

Gate results (2026-12-01/02, M5 Pro 48 GB; `packages/plan/quality/results-ai.json`). Cells: share of cases passing every check / mean score (failed cases 0) / median seconds per case; ✓ = approved. **Speeds were measured while other sessions ran their own model gates on the same Mac (load average 25–110)**, so they are pessimistic; the perf table below is a quieter run.

| Feature | Kind | 2B: pass / score / s | 4B: pass / score / s | 9B: pass / score / s | 35B-A3B: pass / score / s | Runs on (Balanced) | Why |
|---|---|---|---|---|---|---|---|
| plan_explain | interactive | 80% / 0.58 / 17.5 | 100% / 0.58 / 24.9 | 100% / 0.63 / 47.0 | 100% / 0.57 / 34.6 | cloud | scored 0.63 (needs 0.8) (best: 9B) |
| plan_howto | interactive | 80% / 0.60 / 3.5 | 100% / 1.00 / 4.5 ✓ | 100% / 1.00 / 8.7 | 100% / 0.93 / 10.3 | 4B | smallest that passed; 3.1 GB peak |
| insights_themes | interactive | 60% / 0.45 / 0.9 | 60% / 0.60 / 1.8 | 60% / 0.60 / 3.0 | 60% / 0.60 / 2.7 | cloud | passed 60% of checks (needs 90%) (best: 4B) |
| strategist_brief | background | 100% / 0.82 / 4.9 ✓ | 100% / 0.95 / 7.8 ✓ | 100% / 0.95 / 16.7 ✓ | 100% / 0.95 / 11.8 ✓ | 2B | smallest that passed; 1.7 GB peak |
| advisor_ask | interactive | 100% / 0.78 / 26.2 | 75% / 0.75 / 128.3 | 100% / 0.94 / 134.4 | 100% / 1.00 / 76.2 | cloud | first words after 4656 ms (budget 1000) (best: 35B-A3B) |
| advisor_refine | interactive | 100% / 0.84 / 26.9 | 33% / 0.33 / 93.9 | 100% / 1.00 / 79.9 | 100% / 1.00 / 63.4 | cloud | first words after 5338 ms (budget 1000) (best: 9B) |
| playbook_plan | interactive | 100% / 0.75 / 2.1 | 100% / 0.88 / 3.0 ✓ | 100% / 0.63 / 5.8 | 100% / 0.88 / 11.1 | 4B | smallest that passed; 3.1 GB peak |
| playbook_draft | background | 100% / 0.73 / 3.0 | 80% / 0.53 / 6.4 | 100% / 0.80 / 8.8 ✓ | 100% / 0.73 / 10.2 | 9B | smallest that passed; 5.7 GB peak |
| playbook_titles | background | 0% / 0.00 / 2.1 | 0% / 0.00 / 4.3 | 0% / 0.00 / 6.4 | 40% / 0.40 / 4.5 | cloud | passed 40% of checks (needs 90%) (best: 35B-A3B) |
| outreach_label | interactive | 100% / 0.75 / 0.1 | 100% / 1.00 / 0.3 ✓ | 100% / 1.00 / 0.4 ✓ | 100% / 1.00 / 0.5 ✓ | 4B | smallest that passed; 3.1 GB peak |
| outreach_draft | background | 100% / 0.44 / 0.4 | 100% / 0.83 / 1.4 ✓ | 100% / 1.00 / 1.5 ✓ | 100% / 0.83 / 1.9 ✓ | 4B | smallest that passed; 3.1 GB peak |
| outreach_first_line | interactive | 100% / 1.00 / 0.2 ✓ | 100% / 1.00 / 0.4 ✓ | 100% / 1.00 / 0.8 ✓ | 100% / 1.00 / 0.6 ✓ | 2B | smallest that passed; 1.7 GB peak |
| intent_match | background | 100% / 0.85 / 3.5 ✓ | 100% / 0.96 / 4.2 ✓ | 83% / 0.67 / 7.8 | 100% / 1.00 / 5.4 ✓ | 2B | smallest that passed; 1.7 GB peak |
| opportunity_explain | background | 100% / 0.77 / 10.9 | 50% / 0.35 / 19.1 | 100% / 1.00 / 30.6 ✓ | 100% / 1.00 / 21.8 ✓ | 9B | smallest that passed; 5.7 GB peak |

**9 of 14 features run locally** with Balanced: outreach first lines, intent ("likely need") and the weekly brief on Qwen3.5 2B; reply labels, reply drafts, how-to steps and Make it happen's planner on 4B; Make it happen drafts and opportunity explanations on 9B. Higher quality moves the brief and the likely need to 4B (score +0.13 / +0.11) and drafts of replies to 9B (+0.17); Faster moves opportunity explanations to the 35B-A3B on 32 GB Macs (21.8 s against 30.6 s, same score). **Cloud-backed** until a model passes: Explain this plan (best 0.63; the rewrites miss the reference points), Summarise themes (60% pass: invented numbers and multipliers caught by the checks), Ask climbOS and Refine (the 35B-A3B scores 1.0 but takes 60–76 s, far over the interactive budget), page titles (the models can't hit 50–60 and 120–160 characters).

Speed and memory per model (`packages/plan/quality/perf.ts`, `results-perf.json`: a 1,012-token prompt, ~150-word answer, second call, model already loaded):

| Model | Load | First token | Tokens/s | Peak memory | Free memory while loaded (of 48 GB) |
|---|---|---|---|---|---|
| Qwen3 1.7B | 0.9 s | 275 ms | 78 | 1.3 GB | 35.5 GB |
| Qwen3.5 2B | 1.7 s | 418 ms | 76 | 1.4 GB | 35.5 GB |
| Qwen3 4B | 1.3 s | 686 ms | 50 | 2.6 GB | 34.6 GB |
| Qwen3.5 4B | 2.3 s | 831 ms | 45 | 2.8 GB | 35.0 GB |
| Qwen3.5 9B | 4.4 s | 1,302 ms | 30 | 5.5 GB | 31.7 GB |
| Qwen3.6 35B-A3B | 14.7 s | 726 ms | 40 | 18.2 GB | 12.5 GB (33.1 GB after unload) |

The mixture of experts reads a prompt faster than the 9B and writes faster (3B active), at four times the memory; the 9B is Balanced's pick where both pass because it is the smaller. Every model was unloaded on request and the process exited cleanly; one language model is loaded at a time.

**Intel gate with the bigger models** (topics and Qwen problems, `node packages/leads/quality/run.mjs --gate intel --tiers 24gb` with `CLIMBOS_GATE_LLM=<model>`): e5 placed no headline the rules left at a category (0 of 0), so "Signal topics by meaning" stays off. Qwen problems, against the rules alone (35 candidates, 94.3% precise, 61.1% recall): Qwen3.5 4B 196 candidates, 29.1% precise, 74.1% recall, 6.5 s a company; Qwen3.5 9B 84, 63.1%, 74.1%, 7.5 s; Qwen3.6 35B-A3B 113, 52.2%, 77.8%, 2.1 s. Recall rises but precision falls far below the rules, so "Opportunity problems by Qwen" stays off.

**Not done here:** the Next.js server in the Mac app (a separate process) has no local port, so its own server actions go to the cloud; the desktop window's tasks and the engine's jobs route locally (stage 4 retires that server). The hand-off to a capable team Mac waits for local compute phase 2 (`Handoff` in `route.ts`). Live cloud calls weren't made (no key); the chain, limits and providers are tested with mocks. A local retry with the checks' feedback (for page titles' lengths) would likely move more features local.


#### Model manager (built 2026-12-02, branch `feat/model-manager`)

Owner's request (2026-12-02): "best and latest local AI models, managed from the admin panel, updated when a new version is released", within the rules above (local first, the smallest model that passes, performance part of done).

**The other model features follow the router.** Company profiles (`company_profile`, Qwen's one-line summary), job-post needs (`job_needs`) and the Directory clean-up's last step (`directory_clean`) now get their language model from the router's choice (`routeAi`, the same modes, overrides and tier ceiling) with their own gate entries (`packages/plan/src/ai/manager/model-features.ts`, from `packages/leads/quality`): Balanced runs profiles on **Qwen3 1.7B on every Mac with 16 GB or more** (17 of 21 summaries right; the 4B, 31 of 32, is Higher quality's pick), where 24 GB Macs used the 4B by tier before. Job needs: neither Qwen passed (9.4% / 18.8% precise against the rules' 50%), so its switch runs no model. The clean-up: no Qwen was gated, so none runs until one passes. Each call is a `local` line in `ai_route_events`; a feature that can't run its model logs one `fallback` line every 10 minutes ("the rules run without it"). Battery and memory pauses stay. `LocalModelsService.profileModels / needsModels / cleanModels` (`apps/mac/src/engine/models/service.ts`).

**Catalogue** (Admin › Local AI models, its own page now, `apps/web/src/app/admin/models`; Settings links to it): every model with its role, size on disk, memory, licence, version (`repo@revision`), status (not downloaded, downloading, checksum pending, ready, update available, failed), last used, loaded, and what it runs on this Mac and why (the feature, its gate score, "the smallest model that passed"). Actions (Owners and Admins): Download, Remove (refused while it answers or is being checked), Re-check (SHA-256 again), Re-run quality check (language models), Roll back, Check now. The model per feature with an Admin's override (the app's own select; only models that passed that feature; a warning when it is bigger than Balanced's pick or too big for the Mac). Team policy, autosaved and synced (`platform_settings.local_ai_models`): update automatically (on), pause background downloads on battery (on) and on a metered network (on). Every team Mac's report (synced `climbos_team.device_models`: tier, models and versions with status, which features run locally, disk, last check) for Owners and Admins. Any wait shows a bar with what is happening and what is slow.

**Pins and checksums.** Every model version is a pin: each file's Hugging Face repository, commit, path, size and SHA-256 (from Hugging Face's LFS record; a file without one is never pinned). Downloads are checked against it and the shell writes the checksum next to the file (`<file>.sha256`); the shell **loads no model file whose checksum isn't recorded** or whose size changed since (`download.rs check_pinned`; folders are named by the file's SHA-256). Files downloaded before this version are hashed once at start (a bar shows it). The models CLI turns the check off for the quality gates' cache.

**Updates** (`packages/plan/src/ai/manager/`, engine `apps/mac/src/engine/models/manager.ts`):
1. At most daily (only with auto-update on) and on Check now: Hugging Face's API for each pinned repository's newest commit; a commit that changes a model file becomes a candidate with its new pin. Then the watched families (`families.ts`): Qwen, Gemma, Phi, Llama, SmolLM (Q4_K_M GGUF), e5 and bge (int8 ONNX), GLiNER, Parakeet; instruct models only (base, vision, coder, MTP, thinking and speech variants left out), sized into a tier by their file (language models: up to 3.5 GB from 16 GB Macs, 8 GB from 24 GB, 24 GB from 32 GB). About 45 requests a check.
2. Held, with the reason shown: a licence other than Apache-2.0 or MIT (an Owner decides), no published SHA-256, too big for this Mac or any tier, embeddings, entity and speech models (no Mac-side gate for them yet), updates of models whose features can't be re-checked on a Mac (company profiles), and new models bigger than every model in use here while every feature already runs locally.
3. Download to `models/staging/<name>/<sha256>/`, the checksum checked; background downloads wait on battery, on a metered network (the team's switches), while the Mac pauses model work, and refuse to leave less than 10 GB free.
4. The AI features' gate on this Mac (`gate-run.ts`, the same 63 cases and checks as `quality/ai-gate.ts` through `quality/gate-core.ts`, the router's queue as background work, waiting while the Mac is on low battery or short of memory), so speed and memory are this Mac's.
5. Decision (`decide.ts planSwitch`): a new version switches only when every feature that uses it does at least as well (score and checks), and a bigger file needs +0.05 on average; a new model takes a feature only where it scores at least as well as the feature's current pick, a bigger one only with +0.05 and within the tier (the smaller is then skipped there); a feature that was cloud-backed goes local when it passes. Otherwise it fails with the reason and its staged files go.
6. **A new version of a pinned model** switches at once with auto-update on (else an Admin's Switch). **A model from a family this Mac doesn't use yet** (owner, 2026-12-02: no silent switch on a 63-case gate) is staged and gated on its own, then shows "Ready to switch" and tells Owners and Admins (bell `ai.model_ready`, Mac notification); one of them clicks Switch. A new model of a family already in use (a new Qwen) follows auto-update. On a switch: files move into place, this Mac's results join the gate the router reads (`mergeGate`), the switch goes to the audit log (`local_ai.model_switch`) and to Owners and Admins (bell `ai.model_switch` and a Mac notification).
7. The previous version stays for one-click rollback until the new one has run 7 days without a local error; three errors in that time roll it back on their own.

Checked against Hugging Face on 2026-12-02: no pinned repository has a newer commit; new in the families: Qwen3.8 27B (16.6 GB, 32 GB tier), Gemma 4 12B (7.1 GB, 24 GB, Apache-2.0), Phi-4 mini (2.5 GB, MIT), SmolLM3 3B (1.9 GB); held: e5 base and GLiNER variants (no Mac-side gate), bge (no int8 ONNX), Parakeet (speech, cc-by-4.0).

First real candidate run (2026-12-02, M5 Pro 48 GB under load from other sessions and the test suite, so speeds are pessimistic): SmolLM3 3B (unsloth/SmolLM3-3B-GGUF @a7bc1720, Q4_K_M, 1.92 GB, Apache-2.0) pinned, downloaded and checksummed, then gated through the app's llama.cpp (climbos-models) in 300 s, peak 2.4 GB. Passed 7 of 14: brief 0.95, likely need 0.92, reply labels 1.00, reply drafts 0.83, first lines 0.80, Make it happen drafts 0.80, opportunity explanations 0.91. `planSwitch` (Balanced, 32 GB): takes the brief (+0.13 over Qwen3.5 2B) and likely need (+0.07), reply labels and drafts (as good as the 4B, smaller), Make it happen drafts (as good as the 9B at a third of its size); first lines (0.80 against 1.00) and opportunity explanations (0.91 against 1.00) stay. SmolLM is a family no Mac uses yet, so the app stages and gates it on its own and then shows it as "Ready to switch" for an Owner or Admin.

**Voice:** the assistant's Parakeet TDT v3 (`parakeet-tdt-v3`, ONNX, downloaded on first mic use) is in the catalogue as a voice model: its files get checksum files like every model (older downloads are checked once at start), `models.transcribe` loads only checksummed files, and its updates are listed but held (no gate on a Mac).

**Business profile suggestions** (`profile_suggest`, feat/profile-relevance): now in the shipped gate (see `approvals.ts`), and the direct Qwen call of `businessProfileModels()` takes the router's choice for it, logged like the others.

**Not done:** Mac-side gates for embeddings, entity models and speech (their candidates stay held); the profile and needs gates can't run on a Mac (labelled data stays in the repository), so their models change only with a new shipped gate; Next.js's own server actions still go to the cloud (as before).

### 2c. More free and open sources (owner, 2026-12-01)

All free or open, added to the existing enrichment, signals and SEO jobs (which already use Greenhouse, Lever, Ashby, Workable and SmartRecruiters job boards, SEC Form D, MX lookups, PageSpeed, Search Console and Bluesky). Each records its source per fact, respects the site's or API's limits and terms, caches like the web-search cache, and becomes a signal only when something changes.

| # | Source | For | What it adds |
|---|---|---|---|
| 1 | DNS SPF and verification TXT records (**done**) | Enrichment, intent | Tools a company uses (HubSpot, Salesforce, Zendesk, Google Workspace or Microsoft 365) without visiting the site; changes become signals |
| 2 | Wayback Machine CDX API (**done**) | Intent | Website history: when pricing, team or careers pages changed and by how much (for example the team page growing from 8 to 15) |
| 3 | Certificate Transparency logs (crt.sh) (**done**) | Intent | New subdomains (app., shop., careers.) as launch or new-team signals |
| 4 | libphonenumber (Apache-2.0, local) (**done**) | Enrichment | Parse, validate and format phone numbers by country; mobile or landline |
| 5 | USAspending.gov (US) and Contracts Finder (UK) (**done**) | Intent | Companies that won contracts or grants (budget signals) |
| 6 | Chrome UX Report API (**done**) | SEO | Real visitors' Core Web Vitals for any site, next to PageSpeed |
| 7 | Common Crawl (open data) (**done**, without inbound links) | SEO, enrichment | Site text and the backlink graph without crawling: backlink counts, who links to a prospect, pages for sites that block crawlers |
| 8 | Company blog and press RSS feeds (**done**) | Intent | Announcements straight from the source, without paid searches |
| 9 | GitHub public API (**done**) | Enrichment, intent | For tech companies: languages, activity, new repositories, contributor growth |
| 10 | Hacker News search (Algolia API) (**done**) | Intent | Launches and "who's hiring" posts |
| 11 | USPTO PatentsView (**blocked: needs an API key**) | Intent | New patents as R&D and expansion signals |
| 12 | Topic clustering with the local e5 model (stage 2b) (**done for companies**; pages for content gaps not yet) | SEO, leads | Group a site's and its competitors' pages by topic to find content gaps, locally; companies by topic, similar companies and look-alikes |

**Built 2026-12-01 (branch `mac/stage2c-sources`): items 1, 2, 3, 4 and 8.** Code in `packages/leads/src` (`dns-tools.ts`, `phones.ts`, `feeds.ts`, `wayback.ts`, `crtsh.ts`, run together by `company-sources.ts`), wired into enrichment (alongside the people search, so it rarely adds a wait) and the weekly intent watch as the detectors `dns`, `feeds`, `wayback` and `crtsh`. Both share each source's last state in `company_intent_checks`; answers are cached in `worker_cache`; each source has a platform switch (`source_dns_records`, `source_phone_numbers`, `source_rss_feeds`, `source_wayback_machine`, `source_certificate_logs`, default on). Migration `20261201100000_free_sources.sql`. Live smoke test: `scripts/smoke-free-sources.mts`.

**Built 2026-12-01 (branch `mac/stage2c-batch2`): items 5, 9 and 10, plus two fixes.** `packages/leads/src/gov-awards.ts` (USAspending.gov recipient search then awards by UEI; Contracts Finder awarded notices by supplier name; names compared with the legal form set aside plus the country, never fuzzily, "probable match" when not exact; budget signals with amount and agency), `github-org.ts` (the account linked from the company's own site and pointing back to its domain or carrying its name; repositories, top languages into tech as source "github", activity and contributor counts; launch and expansion signals; GitHub's 60-an-hour limit remembered) and `hackernews.ts` (stories linking the domain, Launch HN by exact name, top-level "Who is hiring?" posts; launch, hiring and news signals). New signal kinds `budget` and `launch`; detectors `gov_contracts`, `github`, `hackernews`; switches `source_government_contracts`, `source_github`, `source_hacker_news` (default on). Migration `20261201110000_more_free_sources.sql`. Fixes: Wayback text comparisons leave out nav, header and footer and the link lists the home page archived at the same moment shares; crt.sh failures back off per company (2, 4, 8 weeks) instead of stopping the weekly detector, which stops only after 5 failures in a row. **Item 11 is blocked:** `api.patentsview.org` now redirects to the USPTO Open Data Portal transition guide, `search.patentsview.org` no longer resolves, and the Open Data Portal API (`api.uspto.gov`) answers 401 without a key. It needs an owner decision (register a free ODP key, kept admin-only) before it's built.

**Built 2026-12-01 (branch `mac/stage2c-batch3`): items 6 and 7.** CrUX in `packages/seo/src/crux.ts`: p75 LCP, INP, CLS, FCP and TTFB with the good / needs improvement / poor shares, origin and up to four key pages, phones and desktops, the 25-week History API trend, cached a day; a Google key without the CrUX API enabled falls back to the same field data through PageSpeed Insights (slower, no History). Key: Admin › API keys `crux`, else the PageSpeed key. Common Crawl in `packages/leads/src/commoncrawl.ts` (enrichment reads the newest of the last three crawls' captures through the website reader when the live site is down or turns bots away; facts marked `commoncrawl` with the capture date) and `packages/seo/src/cc-ranks.ts` (the web graph's domain rank file, 2.5 GiB, downloaded only when an Owner or Admin chooses to in Admin › Settings and kept as a 1.2 GB index on that Mac; lookups never download; host ranks 4.6 GiB would work the same way). Inbound host counts and "who links here" are left out: they need the 10.4 GiB edge files or the 4.7 GiB transposed BVGraph plus vertex names and a full pass, not sensible on a laptop. Readings live in `public.site_metrics` (one row per site, source and day: cache and trend history); competitors in `public.seo_competitors` (five at most). Shown on the growth plan ("Real visitors and links") and the company page. Switches `source_chrome_ux_report`, `source_common_crawl` (default on) and `source_common_crawl_ranks` (default off). Migration `20261201130000_site_metrics.sql`. Smoke: `scripts/smoke-crux-commoncrawl.mts`.

**Built 2026-12-01 (branch `mac/topic-clusters`): item 12, companies grouped by topic, similar companies and look-alikes.** The brief for this build was companies, not pages: grouping a site's and its competitors' pages for content gaps (the table's wording) is still to do and can reuse the same pieces.
- **Text and vectors.** After enrichment the site's own words are kept on the company (`companies.enrichment.site_text`: title, description and the start of the about page, at most 700 characters; lines that read like code dropped). A company's topic text is its category, registry industry, Qwen summary and site text (`packages/leads/src/topics/text.ts`); fewer than 4 words and it isn't grouped. e5 reads it with the `query: ` prefix (e5's prefix for symmetric tasks) and the vector is kept as **int8** (x·127, 384 bytes) in `public.company_embeddings` with a hash of the text, so unchanged companies are never embedded again. Why int8: a quarter of float32 and half of float16, cosines within 0.01 of float32 (tested), the shell's neighbour search works on int8 directly, and 50,000 companies are 19 MB. Why in the database rather than a sidecar file: it dies with the company, syncs to teammates like any row (one Mac embeds, every Mac shows the same groups and similar companies), and needs no file access from the engine (stage 5).
- **Centring.** e5's vectors all point roughly the same way, and multilingual e5 still sits texts of one language together. Before comparing, each vector has its language's mean taken away (the overall mean for languages with fewer than 8 companies; `centreBy`); the means are kept in `topic_state` so new companies and searches are centred the same way. This alone raised similar-company precision from 58% to 64% (below).
- **Grouping.** Each company's 15 nearest neighbours by an exact int8 scan in the Rust shell (`models.knn`, `src-tauri/src/models/knn.rs`: SDOT on Apple silicon, four rows per candidate load, half the cores up to four; the TypeScript `knnExact` for up to 3,000 companies without the shell), then **average-linkage clustering with a threshold** on that graph (`packages/leads/src/topics/linkage.ts`: groups join while their companies' average similarity is at least 0.10; no number of groups needed; groups under the minimum size stay ungrouped as noise; O(n·k) memory). HDBSCAN on the same graph (`hdbscan.ts`) was built and measured first: on raw text embeddings it chains and grouped at most 32% of companies, so it isn't the default. The smallest group is 3 up to 1,500 companies, then n/500.
- **Names.** Class-based TF-IDF over each group's words (words and word pairs the group's companies use clearly more than the others, one per stem, a multilingual stop list), counted a page of companies at a time; the name is the top three terms. With the switch "Topic names by Qwen" (off by default; 16 GB Macs) Qwen writes a 2-4 word name from the terms and five typical companies, kept only when it shares a word stem with the terms (`checkGroupLabel`).
- **Links to intent topics.** Rules on the group's terms (two of a topic's phrases), else e5 between the group's raw centroid and each **industry** topic's description (at least 0.82 and clearly nearest). e5 against services and products picked wrong ones, so it links industries only.
- **Incremental.** The hourly `topic_refresh` (queue `topics`, Mac only) embeds new and changed companies (64 at a time, 10 minutes a run, pausing on battery and memory pressure like the other model steps), then either rebuilds (first time, weekly, after 20% growth, or **Regroup now**, job kind `topic_rebuild` with a progress bar) or lets each new company join the group whose average similarity to it reaches 0.15 (stricter than the build threshold; the rest wait for the rebuild). A rebuild keeps a group's id (and Qwen's name) when the new group is mostly the old one (Jaccard 0.5), so links and filters survive. Without e5 installed or on the Fly worker the task does nothing and `topic_state.note` says why.
- **Where it shows.** Leads › Companies: a List / Group by topic switch (cards: name, size, top terms, linked industry, three typical companies, See all; Regroup now with its progress bar; how many aren't grouped and why) and a **Topic** filter (a group, or "Not in a group") added to `companies_matching()` as it stood. Each company's Overview: its group, its six most similar companies with their similarity, **Find more like this**, and "Example customer" (autosaved). Leads › Companies › Similar companies (`/leads/companies/similar?to=<ids>` or `?from=customers`): the 100 most similar by an exact scan in the engine (RPC override `climbos_similar_companies`, run as the caller, the workspace's centred vectors cached until they change). Leads › Scoring: **Similar to your customers** (autosaved switch, how many example customers, the thresholds). Each new page has its `page.desktop.tsx`; the actions (`topic-actions.ts`) have their desktop twin.
- **Look-alikes in the fit score.** Optional and off by default: example customers are the companies chosen on their page plus the companies of won deals (`lookalike_seeds()`); with two or more, every company's highest similarity to one of them is stored (`company_topics.lookalike`, `lookalike_nearest`) and the fit score gets a bonus of up to 10 points (`SCORE_BONUS.lookalike`; none at 0.15 or below, all from 0.21, in proportion between). The reason names the customer and says how it was measured ("Reads like your customer "Acme" (similarity 0.23 by website text, local model, 4 example customers)."), a company too thin to compare is marked as missing that data, and when the factor is off or not worked out yet it is left out rather than guessed. Every scorer that reads stored companies loads it (rescore, intelligence, enrichment, Make it happen).
- **Schema** (`20261205100000_topic_clusters.sql`): `company_embeddings`, `topic_clusters`, `company_topics`, `topic_state` (members read, only the jobs write), `lead_settings.lookalike_on` and `lookalike_seeds`, `lookalike_seeds()`, `save_lookalike_settings()`, `set_lookalike_seed()`, the topic filter patched into `companies_matching()` from its current definition, job kind `topic_rebuild` added to the constraint and `enqueue_job()` as they stand (and to `MIGRATION_JOB_KINDS`). Model switches `topic_groups` (on) and `topic_labels` (off).

**Quality** (`node packages/leads/quality/run-topics.mjs [--qwen 16gb]`, results in `results-topics.json`): the quality gate's 201 real companies (168 English sites, 33 in other languages; all ten intent industries: professional services 57, technology 47, finance 19, manufacturing 19, healthcare 18, construction and property 14, hospitality 7, logistics 4, retail 4, education 4, other 8), with the industry written down by hand. Settings were chosen on the even half and checked on the odd half.

| Measure | Result |
|---|---|
| Similar companies: the 5 nearest share the sector, raw vectors / centred / centred per language | 58.1% / 63.4% / **64.4%** (English 64.8%, other languages 62.4%) |
| Similar companies: the 5 nearest share the exact industry (of ~50) | 39.3% raw, **44.6%** centred per language |
| Text recipe: e5's guessed industries added / company name taken out / e5's "passage:" prefix | 58.9% / 61.9% / 55.3% (all worse, not used) |
| Groups, held-out half (100 companies): grouped, sector purity, exact-industry purity, groups | **74%, 81.1%, 68.9%, 16** |
| Groups, all 201: grouped, sector purity, industry purity, groups | 94%, 77.8%, 63.0%, 29 |
| HDBSCAN, best setting on the tuning half: grouped, sector purity | 31.7%, 71.9% (not used) |
| New companies joining between rebuilds (odd half into the even half's groups) at 0.15 / 0.10 | 32% placed, 68.8% right / 64% placed, 59.4% right |
| Group to intent industry: linked, right | 31% of groups, 100% (9 of 9; e5 at 0.80-0.82 the same) |
| Look-alikes (2-3 customers per industry, held-out industries): same-industry companies with points / others with points | **69.5% / 5.9%** (mean 5.9 points against 0.3) |
| Look-alike ranking precision (the top n are the customers' own industry) | 59.2% |
| Similar companies by sector (precision at min(5, peers)) | healthcare 83.3%, technology 75.7%, professional services 74.7%, construction and property 62.9%, manufacturing 53.7%, finance 52.6%, hospitality 31.4%, logistics 33.3%, education 33.3%, retail 25.0% (the last four have 4-7 companies each) |
| Qwen3-1.7B names kept by the terms check (all 201) | 19 of 29 (65.5%), 263 ms a group: "Dental care", "Legal services", "Plumbing & Roofing Services", but also "Innovation Hub" and "Agentic Revenue Platforms"; names listing company names were refused. Off by default until people have judged them. |

**Performance** (`node packages/leads/quality/run-topics-perf.mjs`, results in `results-topics-perf.json`; M5 Pro under load average 28-33 from other builds, so times are pessimistic). The companies are synthetic, for this measurement only: each copies the site text of one of the 201 real companies and its vector is that company's real e5 vector plus noise. Everything but e5 itself runs as in the app (PGlite with all migrations, the worker task, the shell's `models.knn` through the models CLI, the engine's RPC).

| | 10,000 companies | 50,000 companies |
|---|---|---|
| e5 embedding (real texts, 64 a call, CLI 865 MB with e5 loaded) | ~1.8 min (94 texts a second) | ~9 min, spread over the hourly runs (10 minutes each) |
| Neighbour search alone, Rust (SDOT, 4 threads) / TypeScript | 0.11 s / 49 s | 2.4-3.8 s / not run |
| First full grouping after embedding (load, centre, kNN, linkage, names, save) | 4.0 s | 21.4 s (kNN 3.8, linkage 2.6, names 4.4, load 1.4, save 0.6, writing vectors the rest) |
| Next run with 100 new companies (check every company's text, embed 100, join groups) | 0.5 s | 2.8 s |
| Similar companies: first call / later calls | 0.32 s / 8 ms | 1.1 s / 27 ms |
| Look-alikes against 10 customers, every company's fit score rescored | 2.1 s | 5.6 s |
| Job's JavaScript memory at its peak (heap and buffers, above the idle engine) | +153 MB | +243 MB (int8 vectors 19 MB, linkage sums 77 MB, neighbours 6 MB, the rest pages of rows) |
| Shell (models CLI) during the search | about 430 MB (it keeps the pages e5 freed) | about 430 MB |

The test database is in memory, so the rows written (vectors, groups, 50,000 rescored companies) also show as process memory there (+313 MB grouping, +974 MB look-alikes with rescoring at 50,000); on the Mac PGlite keeps them on disk. Before this pass the same 50,000 run took 96 s (the kNN scan without SDOT, eager average linkage that recomputed every neighbour on each join, and pages sorted without an index) and similar companies took 15.9 s cold / 4.8 s warm (row-level security checked per row).

Order: 1, 4, 8, 2, 3 first (cheap, high value for leads and intent), then 5, 9, 10, 11, then 6, 7, 12. Items 1 to 11 don't depend on stages 2 to 5 and can be built alongside them in `packages/leads` and the worker tasks; 12 needs stage 2b's embeddings.

### 3. Database and sync in the window
- PGlite runs in the window, with data on disk, the same migrations and the same files.
- The local Supabase stand-in is called in-process, with row-level security claims set per call as today.
- Sync (HLC, last writer wins, sending lease) runs in TypeScript in the background window, with Web Crypto for encryption, the HTTP plugin for the relay and Rust mDNS for the local network.
- Google sign-in (Convex) moves into the window too: a loopback callback via the opener and HTTP plugins.
- **Done when:** sync between two Macs, over the local network and over the relay, matches today's tests.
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
- **Status (2026-12-01):** integrated in `mac/stage4-integration` (foundation plus Leads, Outreach, Grow, Engage and Understand, Settings and Admin; not merged). Every area's pages load from the bundle and the suite and a headless click-through of every area pass. Left: OAuth for ad, commerce, social and Livoform connections in the engine; billing and web push stay out of the Mac app. Next: ship `CLIMBOS_UI=hybrid`, then `vite` once those connections move and the Next.js server can go.

### 5. Remove Node
- Nothing runs in Node any more; drop the bundled binary and the engine process.
- Move updates to Tauri's updater, on the same R2 feed with a new signing key. The last Sparkle release points Macs at it.
- **Done when:** the app is one process; download and memory are measured and recorded.

### 6. Windows
- Build with WebView2 and make an MSI or setup.exe with Tauri.
- Windows code signing (Microsoft Trusted Signing).
- The same update feed through Tauri's updater, and the data folder under `%APPDATA%`.
- **Done when:** a Windows PC signs in with Google, joins the team and syncs with a Mac.

## Performance and memory (pass of 2026-12-01, branch `perf`)

The aim: fast, smooth and stable on the team's 8 GB and 16 GB Macs as well as larger ones, with the models on top. Everything below was measured on an M5 Pro (48 GB) that was heavily loaded at the time (load average 13-20, 16 GB of swap in use), so absolute times are pessimistic; comparisons were run back to back on the same machine.

**How it's measured:** `node apps/mac/scripts/perf-check.mjs [--app <climbOS.app>] [--soak 10]`. It runs the app (or the engine alone) on a new scratch data folder with a seeded workspace (2,000 companies, 4,000 people; dev sign-in, local network off, relay on a closed port), and records time to the first window, time until the engine answers, time until the web app shows, memory per process at idle (after 30 s), after two rounds of 15 main pages, and over a 10-minute soak of page tours plus background jobs (new companies and a re-score every minute). Memory is **physical footprint** (what Activity Monitor shows: dirty and compressed pages, no shared libraries), not RSS. It never touches `/Applications/climbOS.app` or the owner's data folder. With `CLIMBOS_PERF_TRACE=1` (set by the script) the engine also reports how long its event loop was held up and logs database statements over 80 ms; the shell prints `[perf]` timings and follows a page-tour file. Budgets are in `apps/mac/perf-budgets.json`; `release.mjs` runs the check on the signed app and refuses a build over budget (`--skip-perf` only for dry runs).

**Before and after (app, scratch data, footprint MB):**

Before: a build of main from before stage 2 (DuckDB still in its own Node process). After: this branch with stage 2 merged (DuckDB in the shell). Same scratch workspace, tour ending on the Overview, medians of two runs; soak over 10 minutes (one run each).

| | shell | engine | interface (Next.js) | DuckDB process | window (WebContent) | WebKit GPU/network | **total** |
|---|---|---|---|---|---|---|---|
| idle, before | 30 | 423 | 183 | 34 | 170 | 30 | **870** |
| idle, after | 39 | 266 | 156 | – | 194 | 31 | **686** |
| after pages, before | 30 | 504 | 235 | 34 | 195 | 41 | **1,039** |
| after pages, after | 40 | 255 | 195 | – | 186 | 41 | **715** |
| 10-minute soak growth, before | +2 | +10 | +31 | 0 | +207 | +10 | **+199** |
| 10-minute soak growth, after | +3 | +9 | +50 | – | −24 | +6 | **+31** |

| Launch (ms) | first window | engine answers | web app ready |
|---|---|---|---|
| before | 372-668 | 1,228-1,436 | 2,343-2,539 |
| after | 332-342 | 1,017-1,224 | 2,018-2,245 |

The window's memory swings by about 100 MB between runs (75-265 MB across seven runs of the same build) with what WebKit has collected; the engine and the interface server are steady to within ~20 MB. The owner's earlier 620 MB was RSS and left out the Next.js server; in footprint the installed 1.0.01 app was engine 356 + interface 150 + window 82 + shell 36 MB at idle. The ~450 MB idle target isn't reached while the Next.js server and the window's ~190 MB remain: engine plus shell are now about 300 MB.

**Engine alone, same code base before and after this pass (stage 2 merged), 5-minute soak:**

| MB | engine | interface (Next.js) | total |
|---|---|---|---|
| idle, before | 413 | 156 | 581 |
| idle, after | 264 | 142 | 418 |
| after pages, before | 453 | 158 | 623 |
| after pages, after | 271 | 210 | 493 |
| end of soak, before | 604 | 303 | 919 |
| end of soak, after | 345 | 221 | 578 |
| soak growth, before | +45 | +68 | +113 |
| soak growth, after | +25 | +13 | +38 |

**What was done**

| Change | Where | Measured effect |
|---|---|---|
| PGlite buffer pool 32 MB instead of Postgres's 128 MB (its WebAssembly memory never shrinks) | `local-supabase/pg-core.ts` `PG_SETTINGS`, both runtimes | engine external memory 235 → 172 MB; pages no slower |
| Node young generation capped at 4 MB per half (`--max-semi-space-size=4`) for the engine and the Next.js server | `src-tauri/src/lib.rs` `ENGINE_NODE_FLAGS`, `main.ts` `startWeb` | engine about 55 MB lower at idle (heap was mostly empty young space: 50-60 MB used of 116-183 MB) |
| Duplicates checks planned without nested loops | migration `20261201140000_duplicates_hash_joins.sql` | `has_duplicates` 554 → 50 ms on every Companies and People page (it grew with the square of the list and held up the whole engine); Duplicates page scan 830 → 340 ms |
| Local models: ONNX Runtime without its arena or memory pattern | `models/mod.rs` `session_builder` | e5 655 → 561 MB; e5 + GLiNER 1,268 → 1,030 MB; e5 + GLiNER + Qwen3-4B 1,444 → 1,129 MB, peak 2,120 → 1,567 MB |
| Language model context sized to the call (prompt + answer, rounded to 256), not 4,096 | `models/llm.rs` `fitted_ctx` | part of the peak drop above; KV cache ~110-140 MB per 1,000 tokens |
| A load is refused when macOS hasn't the memory (idle models let go first), with a message saying how much is needed and free | `models/mod.rs` `ensure_room`, `system.rs` `available_memory` | – |
| Under memory pressure, models unused for 30 s are let go (5 minutes otherwise); unload returns the memory (1,444 → 147 MB measured) | `models/mod.rs` reaper | – |
| Every model unloaded before the app quits: llama.cpp's Metal teardown aborted (SIGABRT, a crash report) when a language model was still loaded | `lib.rs` `RunEvent::Exit`, models CLI | bug fix |
| Model work runs one company at a time on battery (two on power; it already waits below 20% and under pressure) | `engine/models/service.ts` | – |
| The sidebar's sync indicator (every page, every 2 s) and the Devices and Local AI models pages poll only while the window is visible, never overlap, re-render only on change | `apps/web/src/lib/visible-poll.ts` | no polling while minimised or hidden |
| The desktop bundle's async-component stores are let go once their load is (they kept every page's props for the life of the window) | `apps/web/src/desktop/runtime/async-server.ts` | bounded at 400 plus what's on screen |

**Budgets** (`apps/mac/perf-budgets.json`, a little above what the loaded machine measured; every after run passes them and every before run fails): app launch 1 s to the first window, 4 s until the engine answers, 6 s until the web app shows; idle shell 60, engine 320, interface 220, total 850 MB; after pages engine 340, interface 280, total 950 MB; soak growth engine 40, interface 80, total 150 MB. The engine-alone run has its own (idle total 560 MB, soak growth 100 MB). Tighten them after measuring on an unloaded Mac.

**Checked and fine:** only one language model is ever loaded (the slot drops the previous one before loading); idle models are dropped after 5 minutes and the memory comes back; ONNX sessions use half the cores, at most 4, one inter-op thread; the job runner runs 4 jobs at a time and polls the queue once a second when idle; Next.js's in-memory caches are small (a heap snapshot of the interface server after a soak: 97 MB of heap, of which 33 MB is the server's own source code and 25 MB compiled code, almost nothing cached); every listener and observer in the interface is cleaned up; lists are paged (100 rows) rather than virtualised, which is fine at that size; DuckDB no longer has its own process (stage 2).

**Left, with reasons**

- **The two multilingual tokenizers hold ~340 MB each** (Hugging Face `tokenizers`' Unigram model builds a trie of hash maps for 250,000 pieces; measured: e5's tokenizer alone 337 MB of the 561 MB). A compact tokenizer (a sorted vocabulary and Viterbi over it) would roughly halve the models' memory, but it must reproduce the normaliser and pre-tokeniser exactly; worth doing before the 8 GB tier turns GLiNER on by default for everyone.
- **The Next.js server (~150-220 MB)** is mostly its own code; it goes when the `vite` interface becomes the default (stage 4), which is the real win for the interface.
- **PGlite runs on the engine's thread**, so any long statement stalls every request. `CLIMBOS_PERF_TRACE=1` now logs them; after the duplicates fix the slowest page statement is `contact_search` (~145 ms with 4,000 people). Bulk inserts of 500 contacts take 0.2-0.6 s and should stay in background jobs.
- **PGlite's WebAssembly memory can't start below 128 MB** (smaller `initialMemory` fails to start), so the engine's floor is about 250 MB until stage 5.
- **The window (WebContent, 75-265 MB)** depends on the page shown and on when WebKit last collected; the perf check's full-page navigations sometimes leave a second WebContent process for the back-forward cache (the before build's +207 MB soak growth). It levels off; in-app (client-side) navigation doesn't swap processes. The `vite` interface (stage 4) is where the window's own memory gets worked on.
- **Pausing background enrichment when the window is hidden** isn't done: the engine doesn't know whether the window is visible; the shell could tell it on focus and blur events.
- **The event loop's longest hold-ups (0.5-0.7 s)** lined up with the duplicates check and big inserts; p99 is 12-23 ms. Re-measure on an unloaded Mac before giving them a budget.

## Languages (owner, 2026-12-01)

- **No Python in the app.** It would add a runtime of 100 MB or more and more signing and packaging on both platforms.
  - Intent and signals are network work and stay in TypeScript.
  - Analysis is DuckDB SQL.
  - Forecasting stays in `packages/forecast`.
  - Machine learning (lead scoring, classifying titles or industries, embeddings for look-alike companies) runs as ONNX models through ONNX Runtime in Rust: models can be trained in Python outside the app, but only the model file ships.
  - A Python-only library is ported (with credit) or runs as an optional cloud job.
- **Rust only where the work is CPU-heavy:** imports, the clean-up rules over hundreds of millions of rows, the directory, and mDNS. Network-bound work (enrichment, intent, outreach, AI) and the interface stay TypeScript; Rust wouldn't make them faster.

## Interface (owner, 2026-12-01)

The interface stays React in the Tauri window, with the web app's components and look. Considered and rejected: egui and other Rust interface toolkits, Qt, SwiftUI (Mac-only), Svelte/Solid and Preact. All would mean rewriting every screen and losing the web app's look, for a small memory saving; the real gains come from stages 2 to 5 behind the interface. Stage 4 only replaces what Next.js does (server rendering, routing) so the same pages run from the bundle.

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
