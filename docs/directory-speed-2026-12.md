# Directory search speed on the real Directory (2026-12-06)

Read-only measurement on the owner's Mac (18 cores, 48 GB) against his Directory: people v18, 137.0M people, search table
v18 with 114.6M visible rows. Approved by the owner 2026-12-06 as a read-only test. Nothing in the data folder was written,
locked or opened read-write: DuckDB ran in memory (spill folder in a scratch directory) and read the Parquet files with
`read_parquet()`; the keyword index opened through a read-only Tantivy directory (no lock files, every write refused).
No personal data below: counts, timings, sizes and plans only. The full-name case uses a name picked by the bench from the
sample that has exactly one match; it is never printed.

Bench: `apps/mac/src-tauri/directory/tests/real_search_bench.rs` (ignored test):

```
REAL_DIR="<data>/directory" OUT=<scratch> [THREADS=4] [MEM=6GB] [REPS=3] [LAYOUT=1] [EXPLAIN=1] [WHATIF=1] [ONLY=a,b]
cargo test --release -p climbos-directory --test real_search_bench -- --ignored --nocapture
```

It rebuilds the app's SQL as it stood at native/1.5 495718c8 (searchtable `sql()`/`sample_sql()`, `search_base()`,
`page_in()`, `page_phones()`, `page_others()`, `page_extras()`, store `visible_sql()`, `batches()`/`scan_sql()`, and
`count_all()` on a big Mac: facets from the 1% sample, the exact total on its own with the 2 s deadline). It leaves out the
Postgres calls (workspace check, suppressions, contacts, held count), the page's companies lookup and
`overlay_pending_rows`.

**Caveat on wall times.** Other agents were compiling the whole time: load average 45-80 during the first 4-thread run,
14-25 later. Wall times swing by 2-3x between runs. The CPU seconds per step (process user + system time) don't depend
on the load, so the ranking below leans on them. With 4 or 8 threads and nothing else running, wall time is about
CPU seconds / threads for the scans, and about the same as now for the people lookups (they wait on opening files).

## Results

Page = what the app does before "Found in N s": keyword match, page query, then phones, other emails and extras for the
page's people. Counts (app) = what the counts part takes with the app's rules: the exact count's time when it finishes
within 2 s; otherwise 2 s and the sample's estimate when the sample has 400+ hits; otherwise 2 s plus another exact count.
Cold = first run on a fresh DuckDB; warm = median of 3. All times in ms.

### 8 threads, 6 GB (the app's everyday settings), load average 16-25

| case | cold page | warm page | of which page query | of which people lookups | cold counts | warm counts | warm exact count | page CPU s | counts CPU s | keyword hits |
|---|---|---|---|---|---|---|---|---|---|---|
| no filter (opening screen) | 14,701 | 20,988 | 10,264 | others 5,828, extras 4,895 | 1,050 | 2,000 | 2,062 | 43.4 | 6.2 | |
| box: marketing | 30,620 | 25,323 | 11,910 | phones 4,222, others 3,063, extras 3,487 | 2,000 | 2,000 | 2,372 | 63.5 | 7.8 | 1,359,169 |
| box: sales director | 22,302 | 22,540 | 13,501 | others 4,069, extras 4,864 | 2,000 | 2,000 | 2,192 | 67.8 | 7.5 | 200,313 |
| Job titles filter: marketing | 18,547 | 15,740 | 5,601 | phones 3,517, others 3,345, extras 3,357 | 2,000 | 2,000 | 2,170 | 33.9 | 8.0 | |
| country US | 9,213 | 9,686 | 3,242 | others 3,269, extras 3,175 | 562 | 714 | 714 | 21.7 | 2.8 | |
| seniority director | 12,960 | 12,053 | 5,912 | phones 1,572, others 1,545, extras 1,714 | 809 | 753 | 753 | 28.5 | 2.7 | |
| can reach (email + phone + LinkedIn) | 11,827 | 6,762 | 2,085 | phones 1,480, others 1,545, extras 1,649 | 1,165 | 1,080 | 1,080 | 27.7 | 7.4 | |
| US + director + title marketing | 5,694 | 5,861 | 1,134 | phones 1,595, others 1,633, extras 1,561 | 583 | 585 | 585 | 21.4 | 4.2 | |
| company name: consulting | 5,038 | 4,991 | 392 | phones 1,458, others 1,544, extras 1,623 | 352 | 345 | 345 | 14.9 | 1.7 | |
| industry: software | 403 | 394 | 426 | (no rows) | 345 | 325 | 325 | 1.9 | 1.6 | |
| box: first name "john" | 10,124 | 9,956 | 5,062 | phones 1,469, others 1,563, extras 1,764 | 1,034 | 1,073 | 1,073 | 52.7 | 6.7 | 2,172,660 |
| box: last name "smith" | 10,305 | 10,319 | 5,321 | phones 1,492, others 1,730, extras 1,766 | 1,101 | 1,122 | 1,122 | 54.1 | 7.6 | 524,270 |
| US, sorted by name | 6,427 | 6,431 | 1,477 | phones 1,591, others 1,622, extras 1,825 | 371 | 377 | 377 | 24.3 | 2.4 | |
| box: full name, 1 match | 8,875 | 9,419 | 6,439 | others 2,588, extras 2,280 | 818 | 934 | 934 | 51.2 | 5.6 | 1 |

The load fell during this run, so the later rows look better than the earlier ones; compare CPU seconds.

### 4 threads, 6 GB, load average 45-80 (the main capped run)

| case | cold page | warm page | page query (warm) | people lookups (warm) | cold counts | warm counts | warm exact count | exact total |
|---|---|---|---|---|---|---|---|---|
| no filter (opening screen) | 24,084 | 15,583 | 10,270 | others 4,615, extras 4,980 | 2,000 | 2,000 | 2,254 | 113,751,952 |
| box: marketing | 33,131 | 37,726 | 14,839 | phones 3,359, others 6,668, extras 13,830 | 2,000 | 2,000 | 3,814 | 1,357,905 |
| box: sales director | 144,164 | 73,599 | 62,197 | others 17,974, extras 15,304 | 2,000 | 2,000 | 8,435 | 200,241 |
| Job titles filter: marketing | 29,182 | 15,648 | 5,305 | phones 2,767, others 4,283, extras 3,292 | 2,000 | 2,000 | 2,855 | 1,366,459 |
| country US | 8,467 | 11,028 | 2,876 | others 2,956, extras 3,026 | 691 | 821 | 821 | 34,077,755 |
| seniority director | 11,064 | 11,454 | 3,732 | phones 2,319, others 2,678, extras 2,725 | 1,423 | 804 | 804 | 3,225,266 |
| can reach | 20,033 | 16,994 | 6,816 | phones 3,459, others 3,847, extras 2,872 | 2,000 | 2,000 | 3,950 | 2,484,745 |
| US + director + title marketing | 35,964 | 29,883 | 6,360 | phones 9,301, others 7,254, extras 8,180 | 2,000 | 2,000 | 3,540 | 158,765 |
| company name: consulting | 26,404 | 21,726 | 1,661 | phones 6,412, others 8,742, extras 8,377 | 1,595 | 1,727 | 1,727 | 29 |
| industry: software | 1,653 | 1,450 | 1,379 | (no rows) | 1,080 | 1,144 | 1,144 | 0 |
| box: first name "john" | 39,922 | 43,692 | 28,293 | phones 8,156, others 10,010, extras 4,780 | 2,000 | 2,000 | 3,912 | 2,169,228 |
| box: last name "smith" | 18,844 | 36,862 | 14,986 | phones 2,687, others 2,407, extras 2,624 | 2,000 | 2,000 | 2,812 | 523,875 |
| US, sorted by name | 9,545 | 9,174 | 2,706 | phones 2,019, others 2,183, extras 2,266 | 634 | 685 | 685 | 34,077,755 |
| box: full name, 1 match | 16,348 | 20,946 | 25,703 | others 5,418, extras 4,548 | 1,597 | 5,084 | 3,084 | 1 |

A 4-thread profile pass at lower load (14-20) gave, warm: no filter page 24.4 s (37 CPU s), box marketing 19.5 s (57
CPU s), Job titles marketing 13.3 s (30 CPU s), country US 6.6 s (18 CPU s), full name 1 match 15.7 s (51 CPU s). The
owner's "Found in 19.64 s" for a one-match full name sits inside this range.

**Cold vs warm.** No consistent gap. The app was running and the Mac has 48 GB, so the OS file cache already held the
hot files; a truly cold disk read would need `purge`, which would also hit the running app, so it wasn't done. A fresh
DuckDB costs nothing extra because DuckDB doesn't keep Parquet metadata between queries by default: every query reads
the footers again, so every search is "cold" for metadata.

## After the dir-speed changes (branch dir-speed, 2026-12-06)

What changed, in the order built (recommendations 1, 2, 3, 4, 6 and 8 below; 5 and 7 skipped on purpose):

1. **Conditions below the delta union.** `search_base_where()` puts the filter conditions, keyword ids, pending erases
   and flags inside both branches (base files and live delta rows); the delta is still anti-joined unfiltered, so a row
   that a delta moved out of the filter stays hidden. Score is computed on what's left. The counts' one-scan statement
   uses the same base. `search_equiv_tests.rs` checks old SQL against new (rows, order, facet counts) on a Directory
   with a changed title in a search delta, a person hidden by an invalid email and an AI clean-up flag.
2. **A log line per search** in climbos.log: `[search] <kind> | sort | part | page: query X ms, people Y ms, N rows |
   counts Z ms (estimate) | T ms in all`. Kind is "no filter", "keywords" and/or the filter names; never the text typed
   or any person's data. Errors log the error code only.
3. **One people lookup per page.** Phones, other emails/phones and the LinkedIn review extras come from one query
   (`page_people`) that reads only the people files holding the page's ids: the people version is laid out as
   `part=<country>/block=<id/4M>`, so the page's (id, country) pairs name the exact leaf files (5-21 of 7,185 on the
   real Directory). Ids not found there (moved country) get a second pass over that block in every country; a version
   not in block layout falls back to the old full read. `parquet_metadata_cache` is on for the Directory's DuckDB.
   No schema change and no side file: the targeted read already brings the lookup to 20-100 ms, so neither was worth
   a rebuild.
4. **Late columns.** The page first picks id, country folder and sort value (`limit 75`), then reads the shown columns
   for those ids only (`id in (...) and part in (...)`, same delta/flags rules) and puts them back in the picked order.
5. **Cheaper deltas.** Search deltas are folded into one file once there are 4 (`SEARCH_DELTA_COMPACT_AT`, at the end
   of the next refresh), people deltas at 4 instead of 24, and a single delta file skips the newest-per-id group step.
   Flags stay an `id not in` list, now applied inside the branches.
6. **count_all() keeps its exact count.** The exact count runs on its own thread; the 2 s wait applies only when the
   sample can give an estimate. When it can't (fewer than 400 sample hits), the running count is awaited instead of
   being cancelled at 2 s and started again.

**No rebuild needed.** Nothing in the search table or people files changed shape. Existing Directories compact their
search deltas at the next change batch (an enrichment save, an edit, an import), in the background like today. The
people block layout is what every version since the block import already has.

### Real Directory, read-only (114.6M search rows, 137.4M people, 8 threads, 6 GB, load average 13-20)

`directory/tests/real_search_bench.rs` with `AFTER=1`: the new SQL mirrored on the owner's files (in-memory DuckDB,
read_parquet, read-only Tantivy, no writes in the app's folder). Warm = median of 3; page = keyword match + ids + columns +
people lookup. "Same ids" compares the page with the old SQL's page: true in every case. "Compacted" folds the current
search and people deltas into one file each (copies under the bench's OUT folder), which is what the app will have after
its next refresh.

| case | before: warm page | after: warm page (ids / columns / people) | after, deltas compacted | page CPU s before / after / compacted | people files read | exact count before / after |
|---|---|---|---|---|---|---|
| no filter (opening screen) | 20,988 | 926 (728 / 162 / 36) | 745 | 43.4 / 6.1 / 4.8 | 5 | 2,062 / 668 |
| box: marketing | 25,323 | 2,142 (1,597 / 465 / 81) | 1,966 | 63.5 / 15.0 / 13.6 | 20 | 2,372 / 754 |
| box: sales director | 22,540 | 2,859 (1,555 / 1,207 / 97) | 2,661 | 67.8 / 20.7 / 19.2 | 21 | 2,192 / 751 |
| job title filter: marketing | 15,740 | 1,196 (958 / 199 / 39) | 1,035 | 33.9 / 8.1 / 6.9 | 7 | 2,170 / 954 |
| country US | 9,686 | 492 (306 / 152 / 34) | 458 | 21.7 / 3.1 / 2.7 | 1 | 714 / 291 |
| seniority director | 12,053 | 579 (363 / 175 / 41) | 432 | 28.5 / 3.3 / 2.1 | 5 | 753 / 359 |
| can reach (email + phone + LinkedIn) | 6,762 | 1,247 (1,027 / 182 / 38) | 1,060 | 27.7 / 8.5 / 7.0 | 2 | 1,080 / 1,023 |
| US + director + title marketing | 5,861 | 776 (530 / 196 / 50) | 608 | 21.4 / 5.3 / 4.0 | 1 | 585 / 580 |
| company name: consulting | 4,991 | 578 (285 / 233 / 60) | 430 | 14.9 / 3.3 / 2.0 | 6 | 345 / 288 |
| industry: software | 394 | 276 | 212 | 1.9 / 1.4 / 0.9 | 0 | 325 / 284 |
| box: first name "john" | 9,956 | 2,307 (1,645 / 574 / 87) | 2,099 | 52.7 / 16.0 / 14.5 | 10 | 1,073 / 793 |
| box: last name "smith" | 10,319 | 2,585 (1,657 / 835 / 93) | 2,356 | 54.1 / 18.8 / 17.0 | 13 | 1,122 / 815 |
| US, sorted by name | 6,431 | 737 (519 / 181 / 37) | 703 | 24.3 / 5.1 / 4.9 | 1 | 377 / 293 |
| box: full name, 1 match | 9,419 | 580 (354 / 190 / 36) | 268 | 51.2 / 3.1 / 0.9 | 1 | 934 / 294 |

The "before" column is the 8-thread run above (load average 16-25), so wall times are only roughly comparable; CPU
seconds are the steadier measure (3-17x less per page). Not in either column: the Postgres parts of a search and the
page's companies lookup. The broad keyword searches ("sales director", "smith") are now the slowest: most of their time
is the keyword hits' id list (200k-2M ids) and the columns read for rows spread over many row groups.

### Synthetic bench (search_bench.rs, 8M rows imported, 6.6M in the search table, 17 search deltas, flags)

Small data, so fixed costs of 100-150 ms dominate the wall times; CPU s is page + open-groups counts. Each step was
built on top of the last; steps 4-5 weren't benched alone here (the real run above splits ids/columns instead).

| search | before (first page ms / CPU s) | after step 1 | after steps 1-3 | after all |
|---|---|---|---|---|
| no filter | 236 / 1.5 | 199 / 1.4 | 177 / 1.4 | 159 / 0.7 |
| narrow keyword (20 people) | 285 / 1.6 | 56 / 0.3 | 41 / 0.2 | 107 / 0.3 |
| one country | 147 / 0.9 | 151 / 0.9 | 110 / 0.8 | 134 / 0.4 |
| title words | 333 / 2.3 | 393 / 2.1 | 268 / 1.8 | 278 / 1.2 |
| seniority + department | 181 / 1.3 | 204 / 1.3 | 147 / 1.2 | 136 / 0.6 |
| company size + industry | 152 / 1.0 | 155 / 1.0 | 140 / 0.9 | 108 / 0.4 |
| can reach | 146 / 1.2 | 149 / 1.2 | 134 / 1.1 | 180 / 0.9 |
| deep page (10th, by name) | 161 / 9.4 | 155 / 9.7 | 149 / 8.6 | 134 / 4.4 |

The narrow keyword's 41 to 107 ms in the last column is the late-columns second query's fixed cost on a 20-row page
(CPU unchanged); on the real Directory the same shape (full name, 1 match) went 9.4 s to 0.3-0.6 s.

## Layout

| set | files | row groups | rows | compressed (uncompressed) | rows per row group (min / median / max) |
|---|---|---|---|---|---|
| search rows v18 | 466 in 183 country folders | 3,659 | 114,576,557 | 5.74 GB (16.69 GB) | 1 / 36,691 / 38,538 |
| search deltas | 17 | 67 | 5,699,634 | 0.20 GB | 1 / 101,215 / 124,848 |
| sample | 1 | 10 | 1,145,766 | 0.07 GB | 122,880 median |
| people v18 | **7,185** | 8,156 | 137,364,912 | 8.80 GB (33.25 GB) | 1 / **139** / 101,905 |
| people deltas | 9 | 35 | 629,479 | 0.07 GB | 21,024 median |
| companies v18 | 31 | 62 | 1,903,189 | 0.04 GB | 30,639 median |
| keyword index (Tantivy) | 14 segments | | | 3.2 GB | |

All ZSTD. Search row columns by compressed size: email 0.97 GB, linkedin_url 0.91, kn 0.88, full_name 0.87, kt 0.47,
title 0.46, company_domain 0.30, email_domain 0.27, id 0.15 (0.92 uncompressed), city 0.09; every facet column
(seniority, department, country, email_status, email_class, has_phone) is 0.00-0.03 GB.

Zone maps on the search rows (row groups min/max can't rule out):
- country = US: 964 of 3,659 (the country folders already prune; 2,264 row groups hold a single country).
- seniority = director: 2,762 of 3,659; department = marketing: 2,967; has_phone = true: 3,523. Rows aren't sorted by
  any facet inside a country folder, so these filters read nearly every row group.
- id: the median row group covers 0.83% of the id range (people files: 1.60%), so id lookups do prune row groups.

Column fill (from footer null counts): `company_name` is **0% filled** in both the search rows and the people files,
`industry` and `employees_n` 0% in the search rows, `company_domain` 79%, `title` 56%, `full_name` 99.7%, phone 11.5% of
people. So the company-name and industry filters can't find anyone today (29 and 0 matches above); their timings say
nothing about those filters on real data. Worth a separate look (import mapping or the companies join), not a speed issue.

## Where the time goes

1. **The page query reads every column of every row.** `search_base()` wraps the search table as `(base anti join delta)
   union all delta`, then `not in` the AI clean-up flags, then computes `score`, and the search's own conditions sit on
   top. DuckDB doesn't push a condition below that union and anti-join, so the scan reads all 114.6M rows with all 31
   columns: in the no-filter and keyword profiles the Parquet scan alone is 23-29 s of CPU (467 files, 458M values
   scanned), the projection that computes `score` over 113.8M rows 5.6-11.9 s, the delta anti-join 2.8-4.0 s and the
   flags join 1.7-2.2 s. Only after all that does `id in (select id from kw_hits)` keep its rows. For the one-match full
   name the keyword index answers in 12-54 ms and returns 1 id; then the page query spends 11 s (42.8 CPU s) to return
   that 1 row. That is the 19.64 s, with the people lookups on top.
   - The country filter is the exception (the `part` folder filter is pushed into the file list): 2 files read, page
     query about 3 s.
   - With no filter the default sort is `score desc, id` where score is 0: a top-N over all rows with every column carried
     along.
2. **The page's people lookups open 7,185 files three times.** `page_phones`, `page_others` and `page_extras` each run
   `select ... from <people with deltas> where id in (25 ids)` one after another. The people files are tiny (median 139
   rows per row group) and DuckDB reads all 7,185 footers each time (3.4 s just to read the footers once at 4 threads,
   1.2 s at 8). Each lookup: 1.5-3.5 s at light load, up to 9-18 s under heavy load; 4.5-10 s per page, for 25 rows.
   They're the largest part of the page for every filtered search.
3. **Deltas and flags on every query.** 17 search delta files with 5.7M rows (5% of the table) are anti-joined, and the
   flags file (752k ids) mark-joined, in every page and count. The exact no-filter count takes 2.1 s (7.2 CPU s): the id
   scan is 0.85 s of it, the rest is the delta anti-join (1.5-2.2 s), the newest-per-id group (0.3 s) and the flags join
   (1.3-1.9 s). A plain count of the id column without them: 0.17 s (8 threads) to 0.75 s (4).
4. **Counts are not the problem.** The sample's facet scans take 30-300 ms. The exact total usually passes 2 s on broad
   searches and the app shows the estimate at 2 s; narrow searches count exactly in 0.3-1.1 s. One trap: when the sample
   has fewer than 400 hits (one-match name, small combinations) and the exact count passes 2 s, the app waits 2 s and then
   counts again from scratch (5.1 s warm for the one-match name at 4 threads).
5. **Keyword matching is cheap.** Tantivy: 12-800 ms (first call after opening 340-800 ms for broad words, then 30-250
   ms); copying hits into `kw_hits`: 0-100 ms for 2.2M ids. Each count scan repeats the match on its own connection; it
   costs little.

### Startup (first search after launch)

Open DuckDB 5-12 ms; open the keyword index 35-42 ms; read the 466 search footers 135-440 ms; read the 7,185 people
footers 1.2-4.9 s (paid again by every page's lookups, see 2); first full count through the app's base 1.3-5.6 s
(0.8-4.9 s warm). No index or sample needs loading: nothing is kept warm between queries, so the first search pays
little more than any other.

## What-ifs (same answers, different SQL; measured, not in the app)

4 threads, load 15-25, page query only (ids checked identical to the app's):

| case | app page query | conditions pushed below the delta union | pushed + late columns (top-75 ids first, then their columns) |
|---|---|---|---|
| full name, 1 match | 11,819 ms / 42.8 CPU s | **543 ms / 1.5 CPU s** | 1,180 ms / 3.4 CPU s |
| no filter | 9,878 / 29.0 | 9,775 / 29.4 | **2,794 / 8.3** |
| box: marketing | 11,415 / 40.0 | 9,955 / 31.6 | **6,029 / 18.8** |
| box: john | 10,250 / 38.9 | 7,348 / 27.5 | **5,600 / 19.9** |
| Job titles: marketing | 5,086 / 17.4 | 5,098 / 17.5 | **3,152 / 10.1** |
| country US | 3,155 / 11.0 | 3,624 / 11.2 | **1,667 / 4.6** |

(The late-columns fetch here still goes through the delta union; fetching 75 ids straight from the files would be
faster, since ids cluster per row group.)

People lookup for 25 ids: 3.5 s; again 3.4 s; with `parquet_metadata_cache` on and warm 2.0 s; all three lookups as one
query 2.3 s (instead of three).

## Recommendations, ranked

1. **Apply the search's conditions before the delta union and the score, and keyword hits as an id filter on the files**
   (`search_base()` takes the conditions and puts them inside both branches; `score` only on what's left). Measured: the
   one-match full name's page query 11.8 s to 0.5 s (28x less CPU); all keyword and filter searches gain once combined
   with 3. Do this first: it fixes the owner's 19.6 s case outright and is a contained change in `search_base()`/`page_in()`.
2. **One people lookup per page, on far fewer files.** Merge `page_phones`, `page_others` and `page_extras` into one query
   (3x fewer file opens: saves 3-7 s per page now), turn on `parquet_metadata_cache` for the Directory's DuckDB (3.4 to
   2.0 s per lookup), and compact the people version into a few hundred files with 100k+ rows per row group (the 7,185
   files with 139-row groups are why each lookup costs seconds). Better still: put phone and the other-email/phone
   lists the page needs into the search table or a small id-sorted side file, so the page never touches the people files.
   Expected: 5-10 s off every page with results.
3. **Late materialisation for the page.** Pick the 75 ids with only id and the sort column, then read the 25-75 rows'
   columns. Measured: no-filter page query 9.9 s to 2.8 s (29 to 8 CPU s), broad keywords 10-11 s to 5.6-6 s, country US
   3.2 to 1.7 s. For the opening screen, `order by id` (score is 0) on the id column alone is cheaper still.
4. **Fold the deltas in sooner.** 5.7M delta rows (5%) cost 1.5-4 CPU s in every query (anti-join plus newest-per-id
   group), and the flags join another 1.3-2 s. Compact search deltas into the version at a lower threshold (say over 1M
   rows or 8 files), and write flagged ids into the search rows as a boolean at rebuild so the flags join goes. Expected:
   the exact no-filter count from 2.1 s to well under 1 s; 3-6 CPU s off every page and count.
5. **Precomputed opening counts.** The opening screen's total and seniority counts can come from the manifest (rows minus
   flags) and a stored facet file per version, so the first screen shows exact numbers at once instead of after 2 s.
6. **A timing line per search in climbos.log** (parts, keyword hits, rows, ms per step: index, page query, each lookup,
   counts). The log has none today, so the owner's slow searches can't be read after the fact. Cheap; do it with 1.
7. **Sort search rows by seniority (then department) inside each country folder** so zone maps skip row groups: today
   75% of row groups can't be skipped for seniority = director. Smaller gain (seniority counts are already under 1 s);
   worth folding into the next rebuild, not a change of its own.
8. **Fix the 400-hit trap in `count_all()`**: when the sample has too few hits, keep the exact count that was already
   running instead of cancelling it at 2 s and starting over.

Not needed on this evidence: smaller row groups for the search rows (the scans aren't limited by row group size), more
threads (8 threads use about the same CPU seconds; the work, not the parallelism, is the problem), or warming at launch
(nothing is cached between queries, so warming has nothing to keep).

## Not measured

- The Postgres parts of a search (workspace check, suppression lists, contacts already in the workspace, held count)
  and the page's companies lookup; the bench has no access to the app's Postgres by design.
- A truly cold disk (would need `purge`, which affects the running app).
- The "Best fit" order: it reorders the loaded page in the window (`fit-order.ts`, local AI meaning scores), with no
  extra DuckDB work, so it isn't part of these numbers.
- Company-name and industry filters on real values: those columns are empty in this Directory.
- Clean wall times: other agents' builds loaded the Mac throughout (see the caveat).

## Raw results

Sanitised output of the runs (paths removed; no personal data).

### 4 threads, 6 GB (first full run; load average 45-80 on 18 cores)
```
== real Directory search bench: DuckDB 4 threads, 6GB; 3 warm runs; pause 1500 ms
startup: open DuckDB 12 ms | open keyword index 40 ms (14 segments) | count search rows from footers 438 ms (114576557) | count people from footers 4857 ms (137364912) | first full count through the app's base (delta anti-join + flags) 4628 ms (113751952)
startup: same full count again (warm) 4882 ms (113751952)
startup: plain scan of the id column, no deltas/flags 784 ms (114576557)
== layout
search rows  : files 466 | row groups 3659 | rows 114576557 | compressed 5.74 GB (uncompressed 16.69 GB) | rows per group min 1 median 36691 max 38538 | codecs ZSTD (330 ms to read the footers)
search delta : files 17 | row groups 67 | rows 5699634 | compressed 0.20 GB (uncompressed 0.62 GB) | rows per group min 1 median 101215 max 124848 | codecs ZSTD (10 ms to read the footers)
sample       : files 1 | row groups 10 | rows 1145766 | compressed 0.07 GB (uncompressed 0.19 GB) | rows per group min 39846 median 122880 max 122880 | codecs ZSTD (3 ms to read the footers)
people       : files 7185 | row groups 8156 | rows 137364912 | compressed 8.80 GB (uncompressed 33.25 GB) | rows per group min 1 median 139 max 101905 | codecs ZSTD (3438 ms to read the footers)
people delta : files 9 | row groups 35 | rows 629479 | compressed 0.07 GB (uncompressed 0.26 GB) | rows per group min 1 median 21024 max 29934 | codecs ZSTD (7 ms to read the footers)
companies    : files 31 | row groups 62 | rows 1903189 | compressed 0.04 GB (uncompressed 0.10 GB) | rows per group min 3843 median 30639 max 57499 | codecs ZSTD (9 ms to read the footers)
search rows columns (compressed GB / uncompressed GB):
   zone map seniority = director: 2762 of 3659 row groups can't be skipped by min/max; 402 hold a single value
   zone map country = US: 964 of 3659 row groups can't be skipped by min/max; 2264 hold a single value
   zone map department = marketing: 2967 of 3659 row groups can't be skipped by min/max; 401 hold a single value
   zone map email_status = valid: 0 of 3659 row groups can't be skipped by min/max; 3659 hold a single value
   zone map has_phone = true: 3523 of 3659 row groups can't be skipped by min/max; 198 hold a single value
   zone map industry = software: 0 of 3659 row groups can't be skipped by min/max; 0 hold a single value
   id per row group in search rows: median range 1897467 of a 228906743 id span (0.83%)
   id per row group in people: median range 3658543 of a 228906752 id span (1.60%)
   search rows: 183 country folders; search manifest rows 114576557, sample rows 1145766
case | cold page ms (index/copy/query/extras) | cold counts ms (app/exact/sample) | warm page ms | warm counts app ms | warm exact ms | warm sample ms | kw hits | exact n | sample hits | scans
no filter (opening screen) | cold page 24084 (index 0, copy 0, query 16767, others 4306, extras 3011) | cold counts app 2000 (wall 2322, exact 2321, sample 36) | warm page 15583 (last: index 0, copy 0, query 10270, others 4615, extras 4980) | warm counts app 2000 | exact 2254 | sample 39 | hits 0 | exact n 113751952 | sample hits 1138757 | scans 1 | page rows 75
box: marketing | cold page 33131 (index 640, copy 60, query 20795, phones 3919, others 3500, extras 4216) | cold counts app 2000 (wall 2929, exact 2927, sample 208) | warm page 37726 (last: index 56, copy 51, query 14839, phones 3359, others 6668, extras 13830) | warm counts app 2000 | exact 3814 | sample 244 | hits 1359169 | exact n 1357905 | sample hits 13619 | scans 1 | page rows 75
box: sales director | cold page 144164 (index 585, copy 11, query 78435, others 34403, extras 30731) | cold counts app 2000 (wall 10293, exact 10279, sample 1476) | warm page 73599 (last: index 250, copy 9, query 62197, others 17974, extras 15304) | warm counts app 2000 | exact 8435 | sample 289 | hits 200313 | exact n 200241 | sample hits 1992 | scans 1 | page rows 75
job title filter: marketing | cold page 29182 (index 0, copy 0, query 11533, phones 7186, others 5230, extras 5231) | cold counts app 2000 (wall 3586, exact 3586, sample 111) | warm page 15648 (last: index 0, copy 0, query 5305, phones 2767, others 4283, extras 3292) | warm counts app 2000 | exact 2855 | sample 51 | hits 0 | exact n 1366459 | sample hits 13849 | scans 1 | page rows 75
country US | cold page 8467 (index 0, copy 0, query 2872, others 2829, extras 2765) | cold counts app 691 (wall 692, exact 691, sample 51) | warm page 11028 (last: index 0, copy 0, query 2876, others 2956, extras 3026) | warm counts app 821 | exact 821 | sample 53 | hits 0 | exact n 34077755 | sample hits 343278 | scans 2 | page rows 75
seniority director | cold page 11064 (index 0, copy 0, query 4294, phones 2396, others 2145, extras 2229) | cold counts app 1423 (wall 1423, exact 1423, sample 46) | warm page 11454 (last: index 0, copy 0, query 3732, phones 2319, others 2678, extras 2725) | warm counts app 804 | exact 804 | sample 37 | hits 0 | exact n 3225266 | sample hits 32715 | scans 2 | page rows 75
can reach (email+phone+linkedin) | cold page 20033 (index 0, copy 0, query 6382, phones 4684, others 4490, extras 4477) | cold counts app 2000 (wall 5672, exact 5670, sample 188) | warm page 16994 (last: index 0, copy 0, query 6816, phones 3459, others 3847, extras 2872) | warm counts app 2000 | exact 3950 | sample 66 | hits 0 | exact n 2484745 | sample hits 25520 | scans 1 | page rows 75
US + director + title marketing | cold page 35964 (index 0, copy 0, query 7104, phones 11601, others 8594, extras 8664) | cold counts app 2000 (wall 4566, exact 4565, sample 381) | warm page 29883 (last: index 0, copy 0, query 6360, phones 9301, others 7254, extras 8180) | warm counts app 2000 | exact 3540 | sample 182 | hits 0 | exact n 158765 | sample hits 1695 | scans 3 | page rows 75
company name: consulting | cold page 26404 (index 0, copy 0, query 2833, phones 9128, others 6267, extras 8176) | cold counts app 1595 (wall 1595, exact 1595, sample 27) | warm page 21726 (last: index 0, copy 0, query 1661, phones 6412, others 8742, extras 8377) | warm counts app 1727 | exact 1727 | sample 30 | hits 0 | exact n 29 | sample hits 0 | scans 1 | page rows 29
industry: software | cold page 1653 (index 0, copy 0, query 1653, ) | cold counts app 1080 (wall 1080, exact 1080, sample 48) | warm page 1450 (last: index 0, copy 0, query 1379, ) | warm counts app 1144 | exact 1144 | sample 52 | hits 0 | exact n 0 | sample hits 0 | scans 2 | page rows 0
box: first name john | cold page 39922 (index 793, copy 100, query 25301, phones 4825, others 4301, extras 4602) | cold counts app 2000 (wall 3529, exact 3528, sample 239) | warm page 43692 (last: index 54, copy 80, query 28293, phones 8156, others 10010, extras 4780) | warm counts app 2000 | exact 3912 | sample 298 | hits 2172660 | exact n 2169228 | sample hits 21900 | scans 1 | page rows 75
box: last name smith | cold page 18844 (index 83, copy 18, query 11192, phones 2607, others 2369, extras 2574) | cold counts app 2000 (wall 4671, exact 4670, sample 143) | warm page 36862 (last: index 26, copy 20, query 14986, phones 2687, others 2407, extras 2624) | warm counts app 2000 | exact 2812 | sample 139 | hits 524270 | exact n 523875 | sample hits 5288 | scans 1 | page rows 75
US, sort by name | cold page 9545 (index 0, copy 0, query 2919, phones 2365, others 2081, extras 2179) | cold counts app 634 (wall 634, exact 634, sample 46) | warm page 9174 (last: index 0, copy 0, query 2706, phones 2019, others 2183, extras 2266) | warm counts app 685 | exact 685 | sample 40 | hits 0 | exact n 34077755 | sample hits 343278 | scans 2 | page rows 75
box: full name, 1 match | cold page 16348 (index 54, copy 0, query 11471, others 2484, extras 2339) | cold counts app 1597 (wall 1598, exact 1597, sample 36) | warm page 20946 (last: index 12, copy 1, query 25703, others 5418, extras 4548) | warm counts app 5084 | exact 3084 | sample 39 | hits 1 | exact n 1 | sample hits 1 | scans 1 | page rows 1
```

### 8 threads, 6 GB (app everyday settings; load average 16-25)
```
== real Directory search bench: DuckDB 8 threads, 6GB; 3 warm runs; pause 1500 ms
startup: open DuckDB 5 ms | open keyword index 40 ms (14 segments) | count search rows from footers 135 ms (114576557) | count people from footers 1171 ms (137364912) | first full count through the app's base (delta anti-join + flags) 1308 ms (113751952)
startup: same full count again (warm) 832 ms (113751952)
startup: plain scan of the id column, no deltas/flags 167 ms (114576557)
case | cold page ms (index/copy/query/extras) | cold counts ms (app/exact/sample) | warm page ms | warm counts app ms | warm exact ms | warm sample ms | kw hits | exact n | sample hits | scans
no filter (opening screen) | CPU s: cold page 44.5, cold counts 5.9, warm page 43.4, warm counts 6.2 | cold page 14701 (index 0, copy 0, query 8877, others 3182, extras 2642) | cold counts app 1050 (wall 1051, exact 1050, sample 43) | warm page 20988 (last: index 0, copy 0, query 10264, others 5828, extras 4895) | warm counts app 2000 | exact 2062 | sample 54 | hits 0 | exact n 113751952 | sample hits 1138757 | scans 1 | page rows 75
box: marketing | CPU s: cold page 66.5, cold counts 8.4, warm page 63.5, warm counts 7.8 | cold page 30620 (index 2151, copy 111, query 15075, phones 5426, others 3801, extras 4056) | cold counts app 2000 (wall 3779, exact 3777, sample 1134) | warm page 25323 (last: index 46, copy 110, query 11910, phones 4222, others 3063, extras 3487) | warm counts app 2000 | exact 2372 | sample 234 | hits 1359169 | exact n 1357905 | sample hits 13619 | scans 1 | page rows 75
box: sales director | CPU s: cold page 68.6, cold counts 7.8, warm page 67.8, warm counts 7.5 | cold page 22302 (index 439, copy 8, query 13183, others 5120, extras 3551) | cold counts app 2000 (wall 2243, exact 2240, sample 160) | warm page 22540 (last: index 95, copy 10, query 13501, others 4069, extras 4864) | warm counts app 2000 | exact 2192 | sample 165 | hits 200313 | exact n 200241 | sample hits 1992 | scans 1 | page rows 75
job title filter: marketing | CPU s: cold page 35.6, cold counts 8.5, warm page 33.9, warm counts 8.0 | cold page 18547 (index 0, copy 0, query 5844, phones 4503, others 3762, extras 4438) | cold counts app 2000 (wall 2456, exact 2456, sample 51) | warm page 15740 (last: index 0, copy 0, query 5601, phones 3517, others 3345, extras 3357) | warm counts app 2000 | exact 2170 | sample 38 | hits 0 | exact n 1366459 | sample hits 13849 | scans 1 | page rows 75
country US | CPU s: cold page 21.7, cold counts 2.6, warm page 21.7, warm counts 2.8 | cold page 9213 (index 0, copy 0, query 2579, others 3397, extras 3237) | cold counts app 562 (wall 563, exact 562, sample 47) | warm page 9686 (last: index 0, copy 0, query 3242, others 3269, extras 3175) | warm counts app 714 | exact 714 | sample 39 | hits 0 | exact n 34077755 | sample hits 343278 | scans 2 | page rows 75
seniority director | CPU s: cold page 30.8, cold counts 2.7, warm page 28.5, warm counts 2.7 | cold page 12960 (index 0, copy 0, query 4007, phones 2794, others 3086, extras 3073) | cold counts app 809 (wall 809, exact 809, sample 31) | warm page 12053 (last: index 0, copy 0, query 5912, phones 1572, others 1545, extras 1714) | warm counts app 753 | exact 753 | sample 32 | hits 0 | exact n 3225266 | sample hits 32715 | scans 2 | page rows 75
can reach (email+phone+linkedin) | CPU s: cold page 29.7, cold counts 7.8, warm page 27.7, warm counts 7.4 | cold page 11827 (index 0, copy 0, query 3531, phones 4053, others 2338, extras 1905) | cold counts app 1165 (wall 1166, exact 1165, sample 42) | warm page 6762 (last: index 0, copy 0, query 2085, phones 1480, others 1545, extras 1649) | warm counts app 1080 | exact 1080 | sample 31 | hits 0 | exact n 2484745 | sample hits 25520 | scans 1 | page rows 75
US + director + title marketing | CPU s: cold page 21.2, cold counts 4.2, warm page 21.4, warm counts 4.2 | cold page 5694 (index 0, copy 0, query 1146, phones 1497, others 1516, extras 1535) | cold counts app 583 (wall 584, exact 583, sample 54) | warm page 5861 (last: index 0, copy 0, query 1134, phones 1595, others 1633, extras 1561) | warm counts app 585 | exact 585 | sample 39 | hits 0 | exact n 158765 | sample hits 1695 | scans 3 | page rows 75
company name: consulting | CPU s: cold page 14.9, cold counts 1.7, warm page 14.9, warm counts 1.7 | cold page 5038 (index 0, copy 0, query 402, phones 1467, others 1620, extras 1549) | cold counts app 352 (wall 353, exact 352, sample 13) | warm page 4991 (last: index 0, copy 0, query 392, phones 1458, others 1544, extras 1623) | warm counts app 345 | exact 345 | sample 12 | hits 0 | exact n 29 | sample hits 0 | scans 1 | page rows 29
industry: software | CPU s: cold page 1.9, cold counts 1.7, warm page 1.9, warm counts 1.6 | cold page 403 (index 0, copy 0, query 403, ) | cold counts app 345 (wall 346, exact 345, sample 26) | warm page 394 (last: index 0, copy 0, query 426, ) | warm counts app 325 | exact 325 | sample 20 | hits 0 | exact n 0 | sample hits 0 | scans 2 | page rows 0
box: first name john | CPU s: cold page 51.9, cold counts 6.6, warm page 52.7, warm counts 6.7 | cold page 10124 (index 221, copy 58, query 5058, phones 1517, others 1563, extras 1707) | cold counts app 1034 (wall 1034, exact 1034, sample 138) | warm page 9956 (last: index 41, copy 56, query 5062, phones 1469, others 1563, extras 1764) | warm counts app 1073 | exact 1073 | sample 151 | hits 2172660 | exact n 2169228 | sample hits 21900 | scans 1 | page rows 75
box: last name smith | CPU s: cold page 54.1, cold counts 7.4, warm page 54.1, warm counts 7.6 | cold page 10305 (index 69, copy 16, query 5254, phones 1595, others 1599, extras 1771) | cold counts app 1101 (wall 1101, exact 1101, sample 73) | warm page 10319 (last: index 19, copy 14, query 5321, phones 1492, others 1730, extras 1766) | warm counts app 1122 | exact 1122 | sample 68 | hits 524270 | exact n 523875 | sample hits 5288 | scans 1 | page rows 75
US, sort by name | CPU s: cold page 23.9, cold counts 2.3, warm page 24.3, warm counts 2.4 | cold page 6427 (index 0, copy 0, query 1469, phones 1611, others 1607, extras 1741) | cold counts app 371 (wall 371, exact 371, sample 30) | warm page 6431 (last: index 0, copy 0, query 1477, phones 1591, others 1622, extras 1825) | warm counts app 377 | exact 377 | sample 30 | hits 0 | exact n 34077755 | sample hits 343278 | scans 2 | page rows 75
box: full name, 1 match | CPU s: cold page 50.2, cold counts 5.3, warm page 51.2, warm counts 5.6 | cold page 8875 (index 59, copy 0, query 5448, others 1682, extras 1685) | cold counts app 818 (wall 818, exact 818, sample 39) | warm page 9419 (last: index 12, copy 1, query 6439, others 2588, extras 2280) | warm counts app 934 | exact 934 | sample 32 | hits 1 | exact n 1 | sample hits 1 | scans 1 | page rows 1
```

### 4 threads profile pass (load average 14-20)
```
== real Directory search bench: DuckDB 4 threads, 6GB; 1 warm runs; pause 1000 ms
startup: open DuckDB 10 ms | open keyword index 35 ms (14 segments) | count search rows from footers 194 ms (114576557) | count people from footers 2038 ms (137364912) | first full count through the app's base (delta anti-join + flags) 2023 ms (113751952)
startup: same full count again (warm) 1597 ms (113751952)
startup: plain scan of the id column, no deltas/flags 286 ms (114576557)
case | cold page ms (index/copy/query/extras) | cold counts ms (app/exact/sample) | warm page ms | warm counts app ms | warm exact ms | warm sample ms | kw hits | exact n | sample hits | scans
no filter (opening screen) | CPU s: cold page 37.5, cold counts 5.9, warm page 37.4, warm counts 5.8 | cold page 16324 (index 0, copy 0, query 8648, others 4253, extras 3423) | cold counts app 2000 (wall 2298, exact 2298, sample 38) | warm page 24409 (last: index 0, copy 0, query 14263, others 4977, extras 5169) | warm counts app 2000 | exact 3007 | sample 55 | hits 0 | exact n 113751952 | sample hits 1138757 | scans 1 | page rows 75
box: marketing | CPU s: cold page 59.6, cold counts 7.3, warm page 56.7, warm counts 6.8 | cold page 28290 (index 343, copy 50, query 16335, phones 4688, others 3328, extras 3546) | cold counts app 2000 (wall 2178, exact 2177, sample 165) | warm page 19524 (last: index 33, copy 47, query 12408, phones 2214, others 2432, extras 2389) | warm counts app 1935 | exact 1935 | sample 126 | hits 1359169 | exact n 1357905 | sample hits 13619 | scans 1 | page rows 75
job title filter: marketing | CPU s: cold page 28.0, cold counts 6.9, warm page 30.4, warm counts 7.7 | cold page 10421 (index 0, copy 0, query 4248, phones 2156, others 1946, extras 2070) | cold counts app 1898 (wall 1898, exact 1898, sample 44) | warm page 13266 (last: index 0, copy 0, query 4248, phones 3034, others 3003, extras 2980) | warm counts app 2000 | exact 2874 | sample 57 | hits 0 | exact n 1366459 | sample hits 13849 | scans 1 | page rows 75
country US | CPU s: cold page 20.6, cold counts 2.4, warm page 18.0, warm counts 2.3 | cold page 8254 (index 0, copy 0, query 3087, others 2873, extras 2293) | cold counts app 680 (wall 681, exact 680, sample 46) | warm page 6597 (last: index 0, copy 0, query 2606, others 1939, extras 2052) | warm counts app 634 | exact 634 | sample 39 | hits 0 | exact n 34077755 | sample hits 343278 | scans 2 | page rows 75
box: full name, 1 match | CPU s: cold page 50.9, cold counts 5.5, warm page 51.2, warm counts 5.1 | cold page 15448 (index 51, copy 0, query 11052, others 2248, extras 2096) | cold counts app 1545 (wall 1545, exact 1545, sample 44) | warm page 15700 (last: index 12, copy 0, query 11187, others 2092, extras 2407) | warm counts app 1452 | exact 1452 | sample 34 | hits 1 | exact n 1 | sample hits 1 | scans 1 | page rows 1
```

### what-ifs and fill rates
```
== real Directory search bench: DuckDB 4 threads, 6GB; 3 warm runs; pause 1000 ms
startup: open DuckDB 10 ms | open keyword index 21 ms (14 segments) | count search rows from footers 158 ms (114576557) | count people from footers 1505 ms (137364912) | first full count through the app's base (delta anti-join + flags) 1718 ms (113751952)
startup: same full count again (warm) 1389 ms (113751952)
startup: plain scan of the id column, no deltas/flags 252 ms (114576557)
== layout
search rows  : files 466 | row groups 3659 | rows 114576557 | compressed 5.74 GB (uncompressed 16.69 GB) | rows per group min 1 median 36691 max 38538 | codecs ZSTD (148 ms to read the footers)
search delta : files 17 | row groups 67 | rows 5699634 | compressed 0.20 GB (uncompressed 0.62 GB) | rows per group min 1 median 101215 max 124848 | codecs ZSTD (7 ms to read the footers)
sample       : files 1 | row groups 10 | rows 1145766 | compressed 0.07 GB (uncompressed 0.19 GB) | rows per group min 39846 median 122880 max 122880 | codecs ZSTD (5 ms to read the footers)
people       : files 7185 | row groups 8156 | rows 137364912 | compressed 8.80 GB (uncompressed 33.25 GB) | rows per group min 1 median 139 max 101905 | codecs ZSTD (609 ms to read the footers)
people delta : files 9 | row groups 35 | rows 629479 | compressed 0.07 GB (uncompressed 0.26 GB) | rows per group min 1 median 21024 max 29934 | codecs ZSTD (7 ms to read the footers)
companies    : files 31 | row groups 62 | rows 1903189 | compressed 0.04 GB (uncompressed 0.10 GB) | rows per group min 3843 median 30639 max 57499 | codecs ZSTD (7 ms to read the footers)
search rows columns (compressed GB / uncompressed GB):
   zone map seniority = director: 2762 of 3659 row groups can't be skipped by min/max; 402 hold a single value
   zone map country = US: 964 of 3659 row groups can't be skipped by min/max; 2264 hold a single value
   zone map department = marketing: 2967 of 3659 row groups can't be skipped by min/max; 401 hold a single value
   zone map email_status = valid: 0 of 3659 row groups can't be skipped by min/max; 3659 hold a single value
   zone map has_phone = true: 3523 of 3659 row groups can't be skipped by min/max; 198 hold a single value
   zone map industry = software: 0 of 3659 row groups can't be skipped by min/max; 0 hold a single value
   id per row group in search rows: median range 1897467 of a 228906743 id span (0.83%)
   id per row group in people: median range 3658543 of a 228906752 id span (1.60%)
   fill in search rows: company_domain 79.2% filled; company_name 0.0% filled; employees_n 0.0% filled; full_name 99.7% filled; industry 0.0% filled; kc 100.0% filled; title 56.3% filled;
   fill in people: company_domain 76.1% filled; company_name 0.0% filled; full_name 99.7% filled; phone 11.5% filled; title 62.7% filled;
   search rows: 183 country folders; search manifest rows 114576557, sample rows 1145766
== what-ifs (same answers, different SQL; not the app's code)
box: first name john: app page query 10250 ms / 38.9 CPU s (75 rows, same ids: true); conditions pushed into each branch 7348 ms / 27.5 CPU s (75 rows, same ids: true); pushed + late columns: top ids 2842 ms, fetch them by id 2758 ms (19.9 CPU s, same ids: true);
box: full name, 1 match: app page query 11819 ms / 42.8 CPU s (1 rows, same ids: true); conditions pushed into each branch 543 ms / 1.5 CPU s (1 rows, same ids: true); pushed + late columns: top ids 604 ms, fetch them by id 576 ms (3.4 CPU s, same ids: true);
box: marketing: app page query 11415 ms / 40.0 CPU s (75 rows, same ids: true); conditions pushed into each branch 9955 ms / 31.6 CPU s (75 rows, same ids: true); pushed + late columns: top ids 3726 ms, fetch them by id 2303 ms (18.8 CPU s, same ids: true);
country US: app page query 3155 ms / 11.0 CPU s (75 rows, same ids: true); conditions pushed into each branch 3624 ms / 11.2 CPU s (75 rows, same ids: true); pushed + late columns: top ids 906 ms, fetch them by id 761 ms (4.6 CPU s, same ids: true);
job title filter: marketing: app page query 5086 ms / 17.4 CPU s (75 rows, same ids: true); conditions pushed into each branch 5098 ms / 17.5 CPU s (75 rows, same ids: true); pushed + late columns: top ids 2270 ms, fetch them by id 882 ms (10.1 CPU s, same ids: true);
no filter (opening screen): app page query 9878 ms / 29.0 CPU s (75 rows, same ids: true); conditions pushed into each branch 9775 ms / 29.4 CPU s (75 rows, same ids: true); pushed + late columns: top ids 2087 ms, fetch them by id 707 ms (8.3 CPU s, same ids: true);
people lookup (25 ids): 3545 ms, again 3366 ms; with parquet_metadata_cache warm 2028 ms; all three lookups as one query (cache on) 2315 ms
```
