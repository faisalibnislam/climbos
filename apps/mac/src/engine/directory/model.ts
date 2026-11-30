import type { DuckDBConnection } from "@duckdb/node-api";
import { lit } from "./duck";

// The Directory's data model at 300 million people (docs/Plan.md 10.17):
//
//   1. Source rows     every imported row as it arrived (Parquet under source/), never changed
//   2. Change rows     shared edits, notes, enrichment findings and merge decisions
//                      (public.directory_changes in PGlite, so team sync carries them)
//   3. Merged records  one person per real person, one company per company
//                      (people/ and companies/ Parquet), built from 1 and 2 by field rules
//   4. Key indexes     one bucketed Parquet table per match key (index/), see keys.ts
//
// Field rules: for every field the candidate values (from source rows, change
// rows and, when folding incrementally, the merged record itself) are ranked
//   verified beats unverified, then the more trusted source (an owner-adjustable
//   ranking, public.directory_source_trust), then the newer value, then the
//   earlier row of a file,
// and the best one wins. Every merged field keeps a provenance token saying
// which source it came from, when, and how sure it is:
//
//   <source>|<epoch ms>|<verified 0/1>|<confidence 0-1>|<change id or empty>
//
// e.g. "ds:6f1c…|1764460800000|0|1|" for a dataset's row, or
// "reacher|1764470000000|1|0.98|1b2c…" for an enrichment finding. Because the
// rank is a total order fixed by the token, folding new candidates into a
// merged record gives the same answer as rebuilding it from every source,
// so imports and change batches recompute only the records they touch. Only
// a change to the trust ranking needs a full rebuild (merged.ts).
//
// A value of '' from a change row means "cleared": it wins like any value and
// the field shows as empty, with the edit as its source.

/** Fields chosen by the rules, each with a provenance token. */
export const MERGE_FIELDS = [
  "email",
  "full_name",
  "first_name",
  "last_name",
  "title",
  "company_name",
  "company_domain",
  "website",
  "phone",
  "linkedin_url",
  "city",
  "state",
  "country",
  "email_status",
] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

/** Fields a person in a workspace shares with the merged record (contact column -> directory field). */
export const SHARED_CONTACT_FIELDS: readonly (readonly [string, MergeField])[] = [
  ["full_name", "full_name"],
  ["first_name", "first_name"],
  ["last_name", "last_name"],
  ["role", "title"],
  ["phone", "phone"],
  ["linkedin_url", "linkedin_url"],
  ["email_status", "email_status"],
];

export const PROV_TYPE = `struct(${MERGE_FIELDS.map((f) => `${f} varchar`).join(", ")})`;

/** Company fields (companies.ts), with provenance like people. */
export const COMPANY_FIELDS = ["name", "domain", "website", "phone", "city", "state", "country", "industry", "employees", "revenue", "founded", "linkedin_url"] as const;
export type CompanyField = (typeof COMPANY_FIELDS)[number];
export const COMPANY_PROV_TYPE = `struct(${COMPANY_FIELDS.map((f) => `${f} varchar`).join(", ")})`;

/** Sources and their default trust (0-999); the owner can change any of them, and any dataset ("ds:<id>"). */
export const DEFAULT_TRUST: Record<string, number> = {
  edit: 90,
  workspace: 80,
  reacher: 75,
  email_check: 60,
  directory: 55,
  match: 55,
  dataset: 50,
  site: 45,
  web_search: 40,
};
export const OTHER_TRUST = 30;

export type Token = { source: string; at: number; verified: boolean; confidence: number; ref: string };

export function token(t: Partial<Token> & { source: string; at: number }): string {
  const conf = Math.round(Math.min(1, Math.max(0, t.confidence ?? 1)) * 1000) / 1000;
  return `${t.source.replace(/\|/g, "")}|${Math.floor(t.at)}|${t.verified ? 1 : 0}|${conf}|${t.ref ?? ""}`;
}

export function parseToken(s: string | null | undefined): Token | null {
  if (!s) return null;
  const [source = "", at = "0", v = "0", c = "1", ref = ""] = s.split("|");
  return { source, at: Number(at), verified: v === "1", confidence: Number(c), ref };
}

export const datasetSource = (id: string) => `ds:${id}`;

/** The trust a source gets under `trust` (overrides), else the defaults. */
export function trustOf(source: string, trust: Record<string, number>): number {
  if (trust[source] !== undefined) return trust[source]!;
  if (source.startsWith("ds:")) return trust.dataset ?? DEFAULT_TRUST.dataset!;
  return trust[source] ?? DEFAULT_TRUST[source] ?? OTHER_TRUST;
}

/**
 * The SQL macros that rank tokens, with the trust ranking baked in. Macros
 * live in the DuckDB instance's catalog, so every connection sees a change.
 */
export function rankMacros(trust: Record<string, number>): string {
  const all = { ...DEFAULT_TRUST, ...trust };
  const cases = Object.entries(all)
    .filter(([k]) => k !== "dataset")
    .map(([k, v]) => `when ${lit(k)} then ${Math.round(v)}`)
    .join(" ");
  return `
-- Distinct values of a list, first occurrence first (list_distinct doesn't keep the order).
create or replace macro list_ordered_distinct(l) as list_filter(l, (x, i) -> x is not null and list_position(l, x) = i);
create or replace macro trust_of(s) as case s ${cases} else (case when starts_with(s, 'ds:') then ${Math.round(all.dataset ?? 50)} else ${OTHER_TRUST} end) end;
create or replace macro tok_rank(tok, o) as {'v': split_part(tok, '|', 3) = '1', 't': trust_of(split_part(tok, '|', 1)), 'at': try_cast(split_part(tok, '|', 2) as bigint), 'o': o};
-- The token a stored value had before provenance was kept: the person's first dataset, when they were created.
create or replace macro legacy_tok(ds, created) as 'ds:' || coalesce(ds[1], 'legacy') || '|' || coalesce(epoch_ms(created), 0) || '|0|1|';
-- Name and company keys for matching (lower-case letters only, words in order).
create or replace macro name_key(n) as nullif(array_to_string(list_filter(list_transform(string_split(name_clean(coalesce(n, '')), ' '), w -> name_part(w)), w -> w <> ''), ' '), '');
create or replace macro co_key(n) as nullif(array_to_string(list_filter(list_transform(string_split(regexp_replace(lower(strip_accents(coalesce(n, ''))), '[^a-z0-9]+', ' ', 'g'), ' '), w -> w),
  w -> w <> '' and not list_contains(['the', 'inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'pty', 'lp', 'llp', 'pc', 'sa', 'ag', 'bv', 'group', 'holdings'], w)), ' '), '');
create or replace macro postcode_of(x) as case when x is null or x = '{}' then null else upper(regexp_replace(list_filter(list_transform(json_keys(x),
  k -> case when regexp_full_match(lower(k), '(post(al)?[ _-]?code|zip([ _-]?code)?|postcode)') then json_extract_string(x, '$."' || replace(k, '"', '\\"') || '"') end), v -> v is not null and v <> '')[1], '\\s+', '', 'g')) end;
create or replace macro extra_of(x, pat) as case when x is null or x = '{}' then null else list_filter(list_transform(json_keys(x),
  k -> case when regexp_full_match(lower(k), pat) then json_extract_string(x, '$."' || replace(k, '"', '\\"') || '"') end), v -> v is not null and v <> '')[1] end;
`;
}

export async function installRankMacros(c: DuckDBConnection, trust: Record<string, number>): Promise<void> {
  await c.run(rankMacros(trust));
}

/** A struct literal of tokens: `tok` for every field whose value (an expression per field) is present. */
export function tokStruct(tok: string, present: (f: MergeField) => string | null): string {
  return `{${MERGE_FIELDS.map((f) => {
    const p = present(f);
    return `'${f}': ${p ? `case when ${p} is not null then ${tok} end` : "null::varchar"}`;
  }).join(", ")}}::${PROV_TYPE}`;
}

/**
 * GROUP BY `g` over candidate rows, picking every field by the rules. Input
 * columns: g, sk (lower is preferred on a tie: earlier rows first), id
 * (null for new people), the MERGE_FIELDS, tk (a PROV_TYPE struct of each
 * field's token, null where the row offers nothing), region_blocked, extra,
 * dataset_ids, other_emails, other_phones, merged_ids, created_at,
 * updated_at, and `src` ('record' for a stored merged record, 'row' for a
 * source row, 'change' for a change row).
 * Output: g, old_id (the smallest stored id), first_row (smallest sk of a
 * non-record row), every field, prov, region_blocked, extra, dataset_ids,
 * other_emails, other_phones, merged_ids, created_at, old_updated, changed.
 */
export function mergeGroupSql(input: string, opts: { extra?: [expr: string, name: string][] } = {}): string {
  const extra = opts.extra ?? [];
  const pick = (f: MergeField) =>
    `arg_max(coalesce(${f}, ''), tok_rank(tk.${f}, -sk)) filter (where tk.${f} is not null) as v_${f},
    arg_max(tk.${f}, tok_rank(tk.${f}, -sk)) filter (where tk.${f} is not null) as p_${f}`;
  return `
select g, old_id, first_row,
  ${MERGE_FIELDS.filter((f) => f !== "email_status").map((f) => `nullif(v_${f}, '') as ${f}`).join(", ")},
  coalesce(nullif(v_email_status, ''), 'unverified') as email_status,
  {${MERGE_FIELDS.map((f) => `'${f}': p_${f}`).join(", ")}}::${PROV_TYPE} as prov,
  region_blocked,
  case when strlen(extra_all) <= 4000 then extra_all else coalesce(extras[1], '{}') end as extra,
  coalesce(ds_all[1:100], []::varchar[]) as dataset_ids,
  nullif(list_filter(emails_all, e -> e <> coalesce(nullif(v_email, ''), '')), []) as other_emails,
  case when v_phone = '' then null else nullif(list_filter(phones_all, p -> p <> coalesce(v_phone, '')), []) end as other_phones,
  nullif(list_filter(ids_all, i -> i <> old_id), []) as merged_ids,
  created_at, old_updated, changed${extra.map(([, n]) => `, ${n}`).join("")}
from (
  select g.*, case when len(extras) is null or len(extras) = 0 then '{}' when len(extras) = 1 then extras[1]
      else list_reduce(extras, (a, x) -> json_merge_patch(x, a)::varchar) end as extra_all
  from (
    select g,
      coalesce(min(id) filter (where src = 'record'), min(id) filter (where src = 'row')) as old_id,
      min(sk) filter (where src <> 'record') as first_row,
      ${MERGE_FIELDS.map(pick).join(",\n      ")},
      bool_or(region_blocked) as region_blocked,
      list(extra order by sk) filter (where extra is not null and extra <> '{}') as extras,
      list_ordered_distinct(flatten(list(dataset_ids order by sk) filter (where dataset_ids is not null))) as ds_all,
      list_distinct(coalesce(flatten(list(other_emails) filter (where other_emails is not null)), []) || coalesce(list(email) filter (where email is not null and src <> 'change'), [])) as emails_all,
      list_distinct(coalesce(flatten(list(other_phones) filter (where other_phones is not null)), []) || coalesce(list(phone) filter (where starts_with(phone, '+') and src <> 'change'), [])) as phones_all,
      list_distinct(coalesce(flatten(list(merged_ids) filter (where merged_ids is not null)), []) || coalesce(list(id) filter (where id is not null and src = 'record'), [])) as ids_all,
      min(created_at) as created_at,
      max(updated_at) filter (where src = 'record') as old_updated,
      count(*) filter (where src <> 'record') > 0 or count(*) filter (where src = 'record') > 1 as changed
      ${extra.map(([e, n]) => `, ${e} as ${n}`).join("")}
    from ${input}
    group by g
  ) g
)`;
}

/** The record columns of a stored person as candidate rows (src 'record'), with stored tokens (or legacy ones for files written before provenance). */
export function recordCandidates(relation: string, gExpr = "'i:' || id"): string {
  return `(select ${gExpr} as g, 0::bigint as sk, 'record' as src, id, ${MERGE_FIELDS.join(", ")},
    {${MERGE_FIELDS.map((f) => `'${f}': coalesce(prov.${f}, case when ${f} is not null${f === "email_status" ? " and email_status <> 'unverified'" : ""} then legacy_tok(dataset_ids, created_at) end)`).join(", ")}}::${PROV_TYPE} as tk,
    region_blocked, extra, dataset_ids, other_emails, other_phones, merged_ids, created_at, updated_at
  from ${relation})`;
}

// ---------------------------------------------------------------------------
// PGlite: change rows, trust, review list, workspace links
// ---------------------------------------------------------------------------

export const MODEL_SQL = `
create schema if not exists climbos_local;

-- Change rows (Plan 10.17, layer 2): shared edits, notes, enrichment findings
-- and merge decisions. Never updated; a newer row supersedes an older one, so
-- the table is the history. Synced to the team like any public table.
create table if not exists public.directory_changes (
  id uuid primary key default gen_random_uuid(),
  record_type text not null default 'person' check (record_type in ('person', 'company')),
  -- Stable key of the record, the same on every Mac: 'e:<email>' or 'l:<linkedin url>' for people,
  -- 'd:<domain>' or 'n:<name>|<country>|<city>' for companies.
  record_key text not null check (char_length(record_key) between 3 and 400),
  -- The merged record's id on the Mac that made the change (a hint; the key is what counts).
  person_id bigint,
  kind text not null check (kind in ('edit', 'note', 'finding', 'merge', 'separate')),
  field text check (char_length(field) <= 40),
  -- The new value ('' clears the field); for merge and separate, the other record's key.
  value text check (char_length(value) <= 4000),
  source text not null check (char_length(source) between 1 and 60),
  confidence real not null default 1 check (confidence between 0 and 1),
  verified boolean not null default false,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 4000),
  made_by uuid,
  workspace_id uuid,
  made_at timestamptz not null default now()
);
create index if not exists directory_changes_key_idx on public.directory_changes (record_key, made_at);
create index if not exists directory_changes_person_idx on public.directory_changes (person_id);
alter table public.directory_changes enable row level security;

-- The owner's per-source trust ranking (0-999); sources not listed use the defaults.
create table if not exists public.directory_source_trust (
  source text primary key check (char_length(source) between 1 and 60),
  trust integer not null check (trust between 0 and 999),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.directory_source_trust enable row level security;

-- Possible duplicates below the automatic-merge threshold, for staff to decide.
create table if not exists public.directory_match_candidates (
  id uuid primary key default gen_random_uuid(),
  record_type text not null check (record_type in ('person', 'company')),
  a_key text not null,
  b_key text not null,
  a_id bigint,
  b_id bigint,
  score real not null check (score between 0 and 1),
  reasons jsonb not null default '[]',
  status text not null default 'open' check (status in ('open', 'merged', 'separate')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (record_type, a_key, b_key)
);
create index if not exists directory_match_candidates_open_idx on public.directory_match_candidates (score desc) where status = 'open';
alter table public.directory_match_candidates enable row level security;

-- Change rows already folded into this computer's merged records (not synced:
-- each Mac applies what it receives, in whatever order it arrives).
create table if not exists climbos_local.directory_applied (change_id uuid primary key, record_key text not null, resolved boolean not null default true);
create index if not exists directory_applied_key_idx on climbos_local.directory_applied (record_key);

alter table public.directory_jobs drop constraint if exists directory_jobs_kind_check;
alter table public.directory_jobs add constraint directory_jobs_kind_check check (kind in ('directory_import', 'directory_enrich', 'directory_rebuild'));
`;
