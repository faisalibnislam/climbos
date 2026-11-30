import { cpus, totalmem } from "node:os";
import { mkdirSync } from "node:fs";
import { DuckDBInstance, type DuckDBConnection, type DuckDBValue } from "@duckdb/node-api";

// DuckDB for the Directory (docs/Plan.md 10.7, 10.14, 10.17): one in-process
// instance with a memory cap and a spill folder, so a 30 GB import or a scan
// of 300M rows never needs the data in memory. PGlite keeps the directory's
// metadata (datasets, jobs, reveals); the people live in Parquet files.

export type Duck = {
  instance: DuckDBInstance;
  /** A new connection (one per concurrent query: imports and searches each use their own). */
  connect(): Promise<DuckDBConnection>;
  close(): void;
  memoryLimit: string;
  threads: number;
};

/** About a fifth of this computer's memory, between 1 and 8 GB (3 GB on a 16 GB Mac, as 10.14 plans). */
export function defaultMemoryLimit(total = totalmem()): string {
  const gb = Math.min(8, Math.max(1, Math.floor((total / 1024 ** 3) * 0.2)));
  return `${gb}GB`;
}

export async function openDuck(opts: { tempDir: string; memoryLimit?: string; threads?: number }): Promise<Duck> {
  mkdirSync(opts.tempDir, { recursive: true });
  const memoryLimit = opts.memoryLimit || defaultMemoryLimit();
  // Leave a core or two for the interface and the rest of the engine.
  const threads = opts.threads ?? Math.max(1, cpus().length - 2);
  const instance = await DuckDBInstance.create(":memory:", {
    memory_limit: memoryLimit,
    threads: String(threads),
    temp_directory: opts.tempDir,
    // Never fetch extensions from the internet behind the user's back.
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "true",
  });
  const setup = await instance.connect();
  await setup.run(MACROS);
  setup.closeSync();
  return { instance, connect: () => instance.connect(), close: () => instance.closeSync(), memoryLimit, threads };
}

/** A SQL string literal. */
export const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Rows as plain JSON-friendly objects (BIGINT and HUGEINT as numbers when they fit, lists as arrays). */
export async function rows<T = Record<string, unknown>>(c: DuckDBConnection, sql: string, params?: DuckDBValue[]): Promise<T[]> {
  const r = await c.runAndReadAll(sql, params);
  return r.getRowObjectsJS().map((o) => plain(o) as T);
}

function plain(v: unknown): unknown {
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

export type QueryProgress = { percent: number | null; rows: number; total: number };

/**
 * Runs a long statement and calls onProgress about every `everyMs` with DuckDB's
 * own estimate, so a 300M-row step still moves a progress bar. `cancel` lets the
 * caller stop it (the statement then fails with an interrupt error).
 */
export async function runWithProgress(
  c: DuckDBConnection,
  sql: string,
  onProgress: (p: QueryProgress) => void,
  opts: { everyMs?: number; params?: DuckDBValue[]; shouldStop?: () => boolean } = {},
): Promise<void> {
  const timer = setInterval(() => {
    if (opts.shouldStop?.()) {
      c.interrupt();
      return;
    }
    const p = c.progress;
    onProgress({ percent: p.percentage >= 0 ? p.percentage : null, rows: Number(p.rows_processed), total: Number(p.total_rows_to_process) });
  }, opts.everyMs ?? 500);
  try {
    await c.run(sql, opts.params);
  } finally {
    clearInterval(timer);
  }
}

// Text clean-up shared by the import and the search, kept identical to
// packages/leads/src/directory.ts (directory-normalise.test.ts checks them
// against normaliseDirectoryRow on tricky rows).
const WS = String.raw`[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]`;
const EMAIL_RE = String.raw`[a-z0-9.!#$%&''*+/=?^_` + "`" + String.raw`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)`;
const DOMAIN_RE = String.raw`[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}`;

export const MACROS = String.raw`
create or replace macro jtrim(s) as regexp_replace(s, '^${WS}+|${WS}+$', '', 'g');
create or replace macro field(s) as nullif(jtrim(s), '');
create or replace macro cut(s, n) as nullif(left(trim(regexp_replace(s, '${WS}+', ' ', 'g')), n), '');

create or replace macro email_pick(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(raw, '^mailto:', '', 'i'), '[;,${WS.slice(1, -1)}]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
create or replace macro email_ok(e) as case when length(e) <= 254 and regexp_full_match(e, '${EMAIL_RE}') and length(split_part(e, '@', 1)) <= 64 then e end;
create or replace macro norm_email(raw) as email_ok(email_pick(raw));

create or replace macro domain_pick(raw) as regexp_replace(regexp_replace(regexp_extract(regexp_replace(regexp_replace(lower(jtrim(raw)), '^[a-z][a-z0-9+.-]*://', ''), '^[^@/]*@', ''), '^[^/?#:${WS.slice(1, -1)}]*'), '^www\d?\.', ''), '\.$', '');
create or replace macro domain_ok(d) as case when length(d) <= 253 and regexp_full_match(d, '${DOMAIN_RE}') then d end;
create or replace macro domain_from(raw) as domain_ok(domain_pick(raw));

create or replace macro url_of(t) as case when regexp_matches(t, '^https?://', 'i') then t else 'https://' || t end;
create or replace macro url_rest(u) as regexp_replace(u, '^[a-zA-Z][a-zA-Z0-9+.-]*://', '');
create or replace macro url_host(u) as lower(regexp_replace(regexp_replace(regexp_extract(url_rest(u), '^[^/?#]*'), '^.*@', ''), ':\d*$', ''));
create or replace macro url_path(u) as regexp_extract(url_rest(u), '^[^/?#]*(/[^?#]*)?', 1);
create or replace macro norm_website(raw) as case when domain_from(raw) is not null then left(
  (case when regexp_matches(jtrim(raw), '^http://', 'i') then 'http' else 'https' end) || '://' || url_host(url_of(jtrim(raw)))
  || (case when url_path(url_of(jtrim(raw))) in ('', '/') then '' else url_path(url_of(jtrim(raw))) end), 300) end;

create or replace macro phone_t(raw) as regexp_replace(jtrim(raw), '\s*(?:ext\.?|x|#)\s*\d+$', '', 'i');
create or replace macro phone_d1(plus, d) as case when not plus and starts_with(d, '00') then substr(d, 3) else d end;
create or replace macro phone_p1(plus, d) as plus or starts_with(d, '00');
create or replace macro phone_p2(p1, d1, cc) as p1 or (cc in ('US', 'CA') and (length(d1) = 10 or (length(d1) = 11 and starts_with(d1, '1'))));
create or replace macro phone_d2(p1, d1, cc) as case when not p1 and cc in ('US', 'CA') and length(d1) = 10 then '1' || d1 else d1 end;
create or replace macro phone_fin(p, d) as case when length(d) between 6 and 15 then (case when p then '+' || d else d end) end;
create or replace macro phone_x(plus, d, cc) as phone_fin(phone_p2(phone_p1(plus, d), phone_d1(plus, d), cc), phone_d2(phone_p1(plus, d), phone_d1(plus, d), cc));
create or replace macro norm_phone(raw, cc) as case when raw is not null then phone_x(starts_with(phone_t(raw), '+'), regexp_replace(phone_t(raw), '\D', '', 'g'), cc) end;

create or replace macro li_slug(raw) as lower(try(url_decode(regexp_extract(url_path(url_of(jtrim(raw))), '^/[iI][nN]/([^/?#]+)', 1))));
create or replace macro norm_linkedin(raw) as case when raw is not null
  and regexp_full_match(url_host(url_of(jtrim(raw))), '(?:.*\.)?linkedin\.com')
  and length(li_slug(raw)) between 2 and 100 and regexp_full_match(li_slug(raw), '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug(raw) end;

create or replace macro name_part(s) as regexp_replace(lower(replace(replace(replace(replace(replace(replace(replace(strip_accents(s), 'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'ø', 'o'), 'Ø', 'o'), 'ł', 'l'), 'Ł', 'l')), '[^a-z]', '', 'g');
create or replace macro name_clean(nm) as trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(nm, '\s*\([^)]*\)', '', 'g'), ',\s*(jr|sr)\.?\b', '', 'i'), ',.*$', ''), '\s+', ' ', 'g'));
create or replace macro name_bare(w) as regexp_replace(lower(w), '\.$', '');
create or replace macro name_words(nm) as list_filter(string_split(name_clean(nm), ' '), w -> w <> '' and not list_contains(['dr', 'mr', 'mrs', 'ms', 'miss', 'mx', 'prof', 'professor', 'sir', 'dame', 'rev', 'gov', 'sen', 'rep', 'hon', 'col', 'gen', 'lt', 'ret', 'capt', 'cpt', 'maj', 'sgt', 'adm', 'cmdr', 'fr', 'judge', 'amb'], name_bare(w)));
-- Drops trailing "Jr", "III"... but keeps at least one word. Takes a column, not an expression: macros repeat their arguments.
create or replace macro name_pop(ws) as ws[1:greatest(coalesce(list_max(list_transform(ws, (w, i) -> case when list_contains(['jr', 'sr', 'ii', 'iii', 'iv'], name_bare(w)) then 0 else i end)), 0), least(len(ws), 1))];
create or replace macro name_kept(ws) as list_filter(ws, (w, i) -> i = 1 or i = len(ws) or not regexp_full_match(w, '\p{Lu}\.?'));
create or replace macro split_first(k) as case when len(k) > 0 and name_part(k[1]) <> '' then k[1] end;
create or replace macro split_last(k) as case when len(k) > 1 and name_part(k[1]) <> '' and name_part(k[-1]) <> '' then k[-1] end;

create or replace macro tld_of(d) as lower(regexp_extract(d, '\.([^.]*)$', 1));
create or replace macro mask_email(e) as case when e is null or strpos(e, '@') < 2 then null else left(e, 1) || '•••@' || split_part(e, '@', 2) end;
`;
