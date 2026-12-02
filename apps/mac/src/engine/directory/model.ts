import type { DuckDBConnection } from "./duck";
import { nameVariants, NICKNAME_LINKS, ROLE_LOCALS } from "@climbos/leads/clean";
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
  // Added 2026-12-02 (job start date and geo location): files written before them read these as empty through the
  // schema stubs (schema.ts).
  // When the person started in their role, with its precision ("2017-06-01", "2017-06", "2017").
  "job_start_date",
  // A seniority or department column of a file (standard values); searches fall back to the title's.
  "seniority",
  "department",
  // Coordinates rounded to about 1 km: "lat,lng" or "lat,lng;s,w,n,e" (directory-fields/geo.ts).
  "geo",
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
  ["job_start_date", "job_start_date"],
];

/** Every address a person has (merged.ts keeps them all). */
export const EMAILS_TYPE = "struct(email varchar, kind varchar, source varchar, status varchar)[]";

export const PROV_TYPE = `struct(${MERGE_FIELDS.map((f) => `${f} varchar`).join(", ")})`;

/** Company fields (companies.ts), with provenance like people. */
export const COMPANY_FIELDS = ["name", "domain", "website", "phone", "city", "state", "country", "industry", "employees", "revenue", "founded", "linkedin_url"] as const;
export type CompanyField = (typeof COMPANY_FIELDS)[number];
export const COMPANY_PROV_TYPE = `struct(${COMPANY_FIELDS.map((f) => `${f} varchar`).join(", ")})`;

/** Sources and their default trust (0-999); the owner can change any of them, and any dataset ("ds:<id>"). */
export const DEFAULT_TRUST: Record<string, number> = {
  // A company domain worked out from a business email address ("email:<source>"), below any real domain.
  from_email: 20,
  // A city, region or country filled from coordinates ("geo:<source>"), below the file's own columns.
  from_geo: 25,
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
  if (source.startsWith("email:")) return trust.from_email ?? DEFAULT_TRUST.from_email!;
  if (source.startsWith("geo:")) return trust.from_geo ?? DEFAULT_TRUST.from_geo!;
  if (source.startsWith("ds:")) return trust.dataset ?? DEFAULT_TRUST.dataset!;
  return trust[source] ?? DEFAULT_TRUST[source] ?? OTHER_TRUST;
}

/**
 * The SQL macros that rank tokens, with the trust ranking baked in. Macros
 * live in the DuckDB instance's catalog, so every connection sees a change.
 */
// First names with nicknames, as two parallel SQL lists (nameVariants()).
const NICK_NAMES = [...NICKNAME_LINKS.keys()].sort();
const nickKeys = `[${NICK_NAMES.map(lit).join(", ")}]`;
const nickValues = `[${NICK_NAMES.map((n) => `[${nameVariants(n).map(lit).join(", ")}]`).join(", ")}]`;

export function rankMacros(trust: Record<string, number>, freeMail: readonly string[] = []): string {
  const all = { ...DEFAULT_TRUST, ...trust };
  const cases = Object.entries(all)
    .filter(([k]) => k !== "dataset" && k !== "from_email" && k !== "from_geo")
    .map(([k, v]) => `when ${lit(k)} then ${Math.round(v)}`)
    .join(" ");
  return `
-- The email class (owner, 2026-11-30), as emailClass() in packages/leads/src/clean/emails.ts: 'role' (team inbox: info@,
-- sales@...), 'work', 'personal', or 'sole_trader' (a personal provider used by a business with no domain of its own,
-- unless the address spells only the person's name); and how well the address fits the name (emailNameMatch()).
create or replace macro email_role(e) as list_contains([${[...ROLE_LOCALS].map(lit).join(", ")}], split_part(split_part(e, '@', 1), '+', 1));
-- nameVariants(): a first name and its nicknames (only worked out where the email class needs it: free mail on a business without a domain).
create or replace macro first_variants(f) as case when f is null or f = '' then []::varchar[]
  else coalesce(${nickValues}[list_position(${nickKeys}, f)], [f]) end;
create or replace macro email_name_match(e, first, last) as case when e is null or email_role(e) then null else list_transform([{
    'base': split_part(split_part(e, '@', 1), '+', 1),
    'loc': regexp_replace(split_part(split_part(e, '@', 1), '+', 1), '[^a-z]', '', 'g'),
    'f': name_part(split_part(coalesce(first, ''), ' ', 1)), 'l': name_part(regexp_extract(coalesce(last, ''), '([^ ]*)$', 1))}], z ->
  list_transform([first_variants(z.f)], fs ->
  case when z.f = '' and z.l = '' then null
    when z.loc = '' then 'none'
    when z.l <> '' and len(list_filter(fs, v -> z.loc in (v || z.l, z.l || v, left(v, 1) || z.l, v || left(z.l, 1), z.l || left(v, 1)))) > 0 then 'high'
    when list_contains(fs, z.loc) or (z.l <> '' and z.loc = z.l) then 'medium'
    when z.l <> '' and length(z.loc) > 2 and len(list_filter(fs, v -> z.loc = left(v, 1) || left(z.l, 1) || z.l or z.loc = v || left(z.l, 2))) > 0 then 'medium'
    when len(list_filter(fs, v -> length(v) >= 3 and contains(z.loc, v))) > 0 or (length(z.l) >= 3 and contains(z.loc, z.l)) then 'low'
    when z.f <> '' and z.l <> '' and list_transform([regexp_extract(regexp_replace(z.base, '\\d+$', ''), '^([a-z]+)[._-]([a-z]{2,})$', ['a', 'b'])], p ->
        p.a <> '' and not (p.a in (z.l, left(z.l, 1)) or starts_with(z.l, p.a) or starts_with(p.a, z.l) or len(list_filter(fs, v -> p.a = v or p.a = left(v, 1) or starts_with(v, p.a) or starts_with(p.a, v))) > 0)
        and not (p.b in (z.l, left(z.l, 1)) or starts_with(z.l, p.b) or starts_with(p.b, z.l) or len(list_filter(fs, v -> p.b = v or p.b = left(v, 1) or starts_with(v, p.b) or starts_with(p.b, v))) > 0))[1] then 'other'
    else 'none' end)[1])[1] end;
-- The address spells a word (3+ letters) of the business's name: joesplumbing@ for "Joe's Plumbing".
create or replace macro email_names_business(e, co_name) as coalesce(list_transform([regexp_replace(split_part(split_part(e, '@', 1), '+', 1), '[^a-z]', '', 'g')], loc ->
  len(list_filter(string_split(coalesce(co_key(replace(replace(co_name, '''', ''), '’', '')), ''), ' '), w -> length(w) >= 3 and w <> 'and' and (contains(loc, w) or (length(loc) >= 3 and starts_with(w, loc))))) > 0)[1], false);
create or replace macro email_class_named(e, co_domain, co_name, first, last) as case when e is null then null
  when email_role(e) then 'role'
  when not free_mail_domain(split_part(e, '@', 2)) then 'work'
  when (co_domain is not null and not free_mail_domain(co_domain)) or nullif(trim(co_name), '') is null then 'personal'
  when email_name_match(e, first, last) in ('high', 'medium') and not email_names_business(e, co_name) then 'personal'
  else 'sole_trader' end;
create or replace macro email_class(e, co_domain, co_name) as email_class_named(e, co_domain, co_name, null, null);
create or replace macro email_kind(e) as email_class(e, null, null);
create or replace macro email_name_fit(e, first, last) as
  (case when name_part(coalesce(last, '')) <> '' and contains(regexp_replace(split_part(e, '@', 1), '[^a-z]', '', 'g'), name_part(last)) then 0.6 else 0 end)
  + (case when name_part(coalesce(first, '')) <> '' and contains(regexp_replace(split_part(e, '@', 1), '[^a-z]', '', 'g'), name_part(first)) then 0.4
          when name_part(coalesce(first, '')) <> '' and starts_with(split_part(e, '@', 1), left(name_part(first), 1)) then 0.1 else 0 end);
-- Distinct values of a list, first occurrence first (list_distinct doesn't keep the order): sorted by value and place, the
-- first of each run kept, back in place order. No lambda reads the list itself (that copied it for every entry: 10,000 rows
-- of one person took 5 GB).
create or replace macro lod_runs(s) as list_transform(list_filter(list_zip(s, list_prepend(null, s)[1:len(s)]), p -> p[2] is null or p[1].x is distinct from p[2].x), p -> {'i': p[1].i, 'x': p[1].x});
create or replace macro list_ordered_distinct(l) as list_transform(list_sort(lod_runs(list_sort(list_filter(list_transform(l, (x, i) -> {'x': x, 'i': i}), y -> y.x is not null)))), y -> y.x);
create or replace macro trust_of(s) as case s ${cases} else (case when starts_with(s, 'email:') then ${Math.round(all.from_email ?? 20)} when starts_with(s, 'geo:') then ${Math.round(all.from_geo ?? 25)} when starts_with(s, 'ds:') then ${Math.round(all.dataset ?? 50)} else ${OTHER_TRUST} end) end;
-- Free and consumer mail providers (public.is_free_mail()): their domain is never a company's.
create or replace macro free_mail_domain(d) as list_contains([${freeMail.length ? freeMail.map(lit).join(", ") : "''"}], d);
-- A token's rank as one HUGEINT (verified, then trust, then time, then the earlier row): arg_max with a plain
-- number keeps small fixed-size state per group, where a struct key costs a heap allocation per field and group.
create or replace macro tok_rank(tok, o) as (((case when split_part(tok, '|', 3) = '1' then 1024 else 0 end + trust_of(split_part(tok, '|', 1)))::hugeint * 4398046511104::hugeint
  + least(greatest(coalesce(try_cast(split_part(tok, '|', 2) as bigint), 0), 0), 4398046511103)::hugeint) * 2251799813685248::hugeint
  + (2251799813685247 + greatest(o, -2251799813685247))::hugeint);
-- A field's token from sparse provenance: its own, else the record's common one (src_tok) when it has a value.
create or replace macro eff_tok(t, s, v) as coalesce(t, case when v is not null then s end);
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

export async function installRankMacros(c: DuckDBConnection, trust: Record<string, number>, freeMail: readonly string[] = []): Promise<void> {
  await c.run(rankMacros(trust, freeMail));
}

/** Source rows' tokens, expanded: a row's own token per field (tk, sparse) else its common one (tok). */
export const sourceTkSql = (a: string) => `{${MERGE_FIELDS.map((f) => `'${f}': eff_tok(${a}.tk.${f}, ${a}.tok, ${a}.${f})`).join(", ")}}::${PROV_TYPE}`;

/** A struct literal of tokens: `tok` for every field whose value (an expression per field) is present. */
export function tokStruct(tok: string, present: (f: MergeField) => string | null, tokenOf: Partial<Record<MergeField, string>> = {}): string {
  return `{${MERGE_FIELDS.map((f) => {
    const p = present(f);
    return `'${f}': ${p ? `case when ${p} is not null then ${tokenOf[f] ?? tok} end` : "null::varchar"}`;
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
  const fields = MERGE_FIELDS.filter((f) => f !== "email" && f !== "email_status" && f !== "company_domain");
  // Sparse provenance: one token for the record (src_tok, the source of its email, else LinkedIn, else name) and a
  // field's own token only where it differs or the field was cleared. Most people have one source, so prov is
  // nearly all nulls, which costs almost nothing to read or write.
  const sparse = `{${MERGE_FIELDS.map((f) => `'${f}': case when fp.${f} is not null and (fp.${f} is distinct from src_tok or ${f === "email_status" ? "email_status = 'unverified'" : `${f} is null`}) then fp.${f} end`).join(", ")}}::${PROV_TYPE}`;
  return `
select * exclude (fp), ${sparse} as prov from (
select *, coalesce(case when email is not null then fp.email end, case when linkedin_url is not null then fp.linkedin_url end, case when full_name is not null then fp.full_name end) as src_tok from (
select g, old_id, first_row,
  best.email as email,
  ${fields.map((f) => `nullif(v_${f}, '') as ${f}`).join(", ")},
  -- No company domain from any source (and not cleared): the business email's domain, marked as from the email.
  coalesce(nullif(v_company_domain, ''), case when v_company_domain is null then email_co_domain end) as company_domain,
  status_now as email_status,
  {${MERGE_FIELDS.map((f) =>
    f === "company_domain"
      ? `'${f}': coalesce(p_${f}, case when email_co_domain is not null then 'email:' || split_part(coalesce(best.source, p_email), '|', 1) || '|' || split_part(coalesce(best.source, p_email), '|', 2) || '|0|1|' end)`
      : f === "email"
        ? `'email': case when best.email is not null then coalesce(best.source, p_email) end`
        : `'${f}': p_${f}`,
  ).join(", ")}}::${PROV_TYPE} as fp,
  region_blocked,
  case when strlen(extra_all) <= 4000 then extra_all else coalesce(extras[1], '{}') end as extra,
  coalesce(ds_all[1:100], []::varchar[]) as dataset_ids,
  nullif(list_filter(list_transform(em, e -> e.email), e -> e <> coalesce(best.email, '')), []) as other_emails,
  case when v_phone = '' then null else nullif(list_filter(phones_all, p -> p <> coalesce(v_phone, '')), []) end as other_phones,
  nullif(list_filter(ids_all, i -> i <> old_id), []) as merged_ids,
  -- Every address seen, kept as a list only when there is more than the person's own (one address is just email + prov).
  case when len(em) > 1 or best.email is null then
    nullif(list_transform(em, e -> {'email': e.email, 'kind': email_class_named(e.email, coalesce(nullif(v_company_domain, ''), email_co_domain), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')), 'source': e.source,
      'status': case when e.email = best.email then status_now when list_contains(valid_emails, e.email) then 'valid' else 'unverified' end}), [])::${EMAILS_TYPE} end as emails,
  created_at, old_updated, changed${extra.map(([, n]) => `, ${n}`).join("")}
from (
  select m.*,
    case when best.email is not null and (best.email = prev_email or prev_email is null) then coalesce(nullif(v_email_status, ''), 'unverified')
      when list_contains(valid_emails, best.email) then 'valid' else 'unverified' end as status_now,
    case when coalesce(best.email, em[1].email) is not null and not free_mail_domain(split_part(coalesce(best.email, em[1].email), '@', 2))
      then split_part(coalesce(best.email, em[1].email), '@', 2) end as email_co_domain
  from (
    select e.*,
      -- The best address (owner, 2026-11-30): verified work, then work (the address that fits the name best, then the
      -- company's own domain), then sole trader, then personal; never a role inbox.
      case when len(em) = 1 then (case when email_role(em[1].email) then null else {'a': 0, 'b': 0, 'c': 0.0, 'd': 0, 'i': 1, 'email': em[1].email, 'source': em[1].source} end)
      else list_sort(list_transform(list_filter(em, x -> email_class_named(x.email, nullif(v_company_domain, ''), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')) <> 'role'), (x, i) -> {
        'a': case when email_class_named(x.email, nullif(v_company_domain, ''), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')) = 'work' and list_contains(valid_emails, x.email) then 0 else 1 end,
        'b': case email_class_named(x.email, nullif(v_company_domain, ''), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')) when 'work' then 0 when 'sole_trader' then 1 else 2 end,
        'c': -email_name_fit(x.email, nullif(v_first_name, ''), coalesce(nullif(v_last_name, ''), nullif(v_full_name, ''))),
        'd': case when split_part(x.email, '@', 2) = nullif(v_company_domain, '') then 0 else 1 end,
        'i': i, 'email': x.email, 'source': x.source}))[1] end as best
    from (
      select g.*, case when len(extras) is null or len(extras) = 0 then '{}' when len(extras) = 1 then extras[1]
          else list_reduce(extras, (a, x) -> json_merge_patch(x, a)::varchar) end as extra_all,
        -- Every address once, the best-sourced first: sorted by address, each one's best entry starts its run, found by pairing
        -- each entry with the one before (the old way built a list of every address for each address: 10 addresses on 10,000 rows
        -- each took 29 s; no lambda reads the list itself either, see list_ordered_distinct).
        list_sort(list_transform(list_filter(list_zip(em_by, list_prepend(null, em_by)[1:len(em_by)]), p -> p[2] is null or p[1].email is distinct from p[2].email),
          p -> {'r': p[1].r, 'email': p[1].email, 'source': p[1].source}), 'DESC', 'NULLS LAST') as em
      from (select *, list_sort(list_transform(em_sorted, y -> {'email': y.email, 'r': y.r, 'source': y.source}), 'DESC', 'NULLS LAST') as em_by from (
        select g,
          coalesce(min(id) filter (where src = 'record'), min(id) filter (where src = 'row')) as old_id,
          min(sk) filter (where src <> 'record') as first_row,
          ${MERGE_FIELDS.map(pick).join(",\n          ")},
          bool_or(region_blocked) as region_blocked,
          list(extra order by sk) filter (where extra is not null and extra <> '{}') as extras,
          list_ordered_distinct(flatten(list(dataset_ids order by sk) filter (where dataset_ids is not null))) as ds_all,
          list_sort(
            coalesce(flatten(list(list_transform(emails, e -> {'r': tok_rank(e.source, 0), 'email': e.email, 'source': e.source})) filter (where emails is not null)), [])
            || coalesce(list({'r': tok_rank(tk.email, -sk), 'email': email, 'source': tk.email}) filter (where email is not null and tk.email is not null), [])
            || coalesce(flatten(list(list_transform(other_emails, e -> {'r': tok_rank(null::varchar, 0), 'email': e, 'source': null::varchar})) filter (where other_emails is not null)), []),
            'DESC', 'NULLS LAST') as em_sorted,
          list_distinct(coalesce(flatten(list(list_transform(list_filter(emails, e -> e.status = 'valid'), e -> e.email)) filter (where emails is not null)), [])
            || coalesce(list(email) filter (where src = 'record' and email_status = 'valid' and email is not null), [])) as valid_emails,
          min(email) filter (where src = 'record') as prev_email,
          list_distinct(coalesce(flatten(list(other_phones) filter (where other_phones is not null)), []) || coalesce(list(phone) filter (where starts_with(phone, '+') and src <> 'change'), [])) as phones_all,
          list_distinct(coalesce(flatten(list(merged_ids) filter (where merged_ids is not null)), []) || coalesce(list(id) filter (where id is not null and src <> 'change'), [])) as ids_all,
          min(created_at) as created_at,
          max(updated_at) filter (where src = 'record') as old_updated,
          count(*) filter (where src <> 'record') > 0 or count(*) filter (where src = 'record') > 1 as changed
          ${extra.map(([e, n]) => `, ${e} as ${n}`).join("")}
        from ${input}
        group by g
      )) g
    ) e
  ) m
)))`;
}

/** The record columns of a stored person as candidate rows (src 'record'), with stored tokens (or legacy ones for files written before provenance). */
export function recordCandidates(relation: string, gExpr = "'i:' || id"): string {
  return `(select ${gExpr} as g, 0::bigint as sk, 'record' as src, id, ${MERGE_FIELDS.join(", ")},
    {${MERGE_FIELDS.map((f) => `'${f}': coalesce(prov.${f}, case when ${f} is not null${f === "email_status" ? " and email_status <> 'unverified'" : ""} then coalesce(src_tok, legacy_tok(dataset_ids, created_at)) end)`).join(", ")}}::${PROV_TYPE} as tk,
    region_blocked, extra, dataset_ids, other_emails, other_phones, merged_ids, emails, created_at, updated_at
  from ${relation})`;
}

// ---------------------------------------------------------------------------
// PGlite: change rows, trust, review list, workspace links
// ---------------------------------------------------------------------------

/**
 * The kinds directory_jobs may hold: the Directory's own, and Admin › Data's data_* jobs (data/index.ts, which
 * queues data_retention on a schedule, data_backup and others). Every launch sets the check again, so it has to
 * allow every row a past launch could have written: a narrower check fails on such a row and stopped climbOS
 * opening ("directory_jobs_kind_check … is violated by some row") once the first scheduled data_retention had run.
 */
export const DIRECTORY_JOB_KINDS_SQL = `
alter table public.directory_jobs drop constraint if exists directory_jobs_kind_check;
alter table public.directory_jobs add constraint directory_jobs_kind_check check (kind in ('directory_import', 'directory_enrich', 'directory_delete', 'directory_rebuild', 'directory_company_import', 'directory_bulk_decide', 'directory_ai_clean', 'directory_unmerge', 'directory_promote_extras') or kind ~ '^data_[a-z_]{1,40}$');
`;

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
  -- unmerge: undoes the merge row named in detail.merge (docs/ux-audit.md decision 7).
  kind text not null check (kind in ('edit', 'note', 'finding', 'merge', 'separate', 'unmerge')),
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
create index if not exists directory_changes_unmerge_idx on public.directory_changes ((detail ->> 'merge')) where kind = 'unmerge';
-- A directory made before undo for merges: its kind check gains 'unmerge' (once).
do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint where conname = 'directory_changes_kind_check' and pg_catalog.pg_get_constraintdef(oid) like '%unmerge%') then
    alter table public.directory_changes drop constraint if exists directory_changes_kind_check;
    alter table public.directory_changes add constraint directory_changes_kind_check check (kind in ('edit', 'note', 'finding', 'merge', 'separate', 'unmerge'));
  end if;
end;
$$;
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

-- Both sides of each person merge as it was folded in on this Mac: the smallest source-row person id of each
-- record (ids are per Mac; keys are what syncs). Rebuilds join records by these, and undo splits them again.
create table if not exists climbos_local.directory_merge_ids (change_id uuid primary key, a_id bigint not null, b_id bigint not null);

-- The pairs a bulk "Merge" or "Not the same" that runs as a job (directory_bulk_decide) works through, and what
-- became of each (not synced: the decisions themselves travel as change rows).
create table if not exists climbos_local.directory_bulk_items (
  job_id uuid not null,
  candidate_id uuid not null,
  outcome text,
  primary key (job_id, candidate_id)
);

${DIRECTORY_JOB_KINDS_SQL}
`;
