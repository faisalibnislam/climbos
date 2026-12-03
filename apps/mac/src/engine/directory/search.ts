import { cleanNear, cleanTimeInRole, nearSql, TIME_IN_ROLE_PRESETS, timeInRoleRange, type Near, type TimeInRole } from "@climbos/leads/directory-fields";
import { pageExtras, type PageExtras } from "./linkedin-review";
import type { DuckDBConnection } from "./duck";
import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import { everydayLimitFor, lit, rows } from "./duck";
import { dirHost } from "./host";
import type { DirectoryModel } from "./merged";
import type { DirectoryStore } from "./store";
import { searchRowsSql } from "./searchtable";
import { cleanTitle, nameVariants, TITLE_ABBREVIATIONS } from "@climbos/leads/clean";
import { checkPhone } from "@climbos/leads";
import { EMPLOYEE_BANDS, REVENUE_BANDS } from "./taxonomy";

// Apollo-style search over the merged directory (Mac app only):
//   climbos_directory_search        filters, facets, sorting, cursor paging
//   climbos_directory_add_matching  a background job adding up to N matching people to leads
// Same visibility as directory_search: members only (checked as the caller),
// region-blocked people and invalid emails never shown, the platform and
// workspace suppression lists applied. climbOS is team-only, so the full
// email, phone and LinkedIn link are shown for everyone a member can see
// (email_masked stays for older callers). Seniority, department, industry and
// bands come from the adapter in taxonomy.ts.

type StrList = { include?: string[]; exclude?: string[] };
type Range = { min?: number; max?: number; bands?: string[] };
export type SearchBody = {
  ws?: string;
  /** Just these people (a view reloading the records an action changed, e.g. Find's person sheet), up to 100. */
  ids?: number[];
  keywords?: string;
  person?: {
    titles?: StrList;
    /** Exact job titles (smart search's "Title like" chip: the nearest titles by meaning), up to 100. */
    titleValues?: string[];
    seniority?: string[];
    department?: string[];
    countries?: string[];
    states?: string[];
    cities?: string[];
    hasEmail?: boolean;
    hasPhone?: boolean;
    emailStatus?: string[];
    hasLinkedin?: boolean;
    hasWorkEmail?: boolean;
    personalEmailOnly?: boolean;
    /** Show rows the AI clean-up flagged as junk or team inboxes (left out by default). */
    showFlagged?: boolean;
    /** Time in role: a preset ("3m", "6m", "12m", "1-3y", "3y+") or a custom range of start days. */
    timeInRole?: TimeInRole;
    /** Within a distance of a place (directory-fields/geo.ts Near). */
    near?: Near;
  };
  company?: { names?: StrList; domains?: StrList; industries?: StrList; employees?: Range; revenue?: Range; technologies?: string[]; founded?: Range };
  sort?: { field?: SortField; dir?: "asc" | "desc" };
  facets?: string[];
  cursor?: string | null;
  limit?: number;
};
type SortField = "relevance" | "name" | "company" | "employees" | "revenue" | "updated";

/** Above this many people, facet counts come from the search table's 1% sample. */
export const SAMPLE_FACETS_ABOVE = 5_000_000;

export const FACETS = ["seniority", "department", "industry", "country", "state", "employees_band", "revenue_band", "email_status", "technologies", "email_class", "time_in_role"] as const;
type Facet = (typeof FACETS)[number];

/** Time in role counts: one count per preset (they overlap: the last 3 months are inside the last 12). */
export function timeInRoleCountsSql(now: Date = new Date()): string {
  return TIME_IN_ROLE_PRESETS.map((preset) => `count(*) filter (where ${timeInRoleSql({ preset }, now)}) as "${preset}"`).join(", ");
}
/** A Time in role filter on job_start_d (a month's 1st, a year's 1 January). */
export function timeInRoleSql(t: TimeInRole, now: Date = new Date()): string {
  const r = timeInRoleRange(t, now);
  const c = ["job_start_d is not null"];
  if (r.from) c.push(`job_start_d >= date ${lit(r.from)}`);
  if (r.to) c.push(`job_start_d <= date ${lit(r.to)}`);
  return c.join(" and ");
}

const FACET_EXPR: Record<Exclude<Facet, "time_in_role">, string> = {
  seniority: "seniority",
  department: "department",
  industry: "industry",
  country: "country",
  state: "state",
  employees_band: "employees_band(employees_n)",
  revenue_band: "revenue_band(revenue_n)",
  email_status: "email_status",
  technologies: "unnest(technologies)",
  email_class: "email_class",
};
const COMPANY_FACETS = new Set<Facet>(["industry", "employees_band", "revenue_band"]);

const strs = (v: unknown, max = 50): string[] =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "").trim()).filter((x) => x && x.length <= 200))].slice(0, max) : [];
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const list = (xs: string[]) => `[${xs.map(lit).join(", ")}]::varchar[]`;

type Cond = { group: Facet | "other"; sql: string; company?: boolean };
/** One keyword for the search index: words starting with `prefix`, or first-name words in `exact` (nicknames). */
export type WordQuery = { prefix: string; exact: string[] };

/** Fills temp table kw_hits on this connection with the people the search index matches for these keywords. */
export async function matchWords(c: DuckDBConnection, textPath: string, words: readonly WordQuery[]): Promise<number> {
  const r = await dirHost().request<{ count: number }>("dir.index.match", { conn: c.id, path: textPath, table: "kw_hits", words });
  return r.count;
}

/** The filters as SQL conditions, each tagged with the facet it narrows (a facet's counts leave out its own filter). */
/**
 * The filters as SQL conditions. With `text` (the search table has its Tantivy index, searchtable.ts), keywords become
 * one condition on `kw_hits`, the temp table matchWords() fills on the query's connection, instead of a scan of every
 * person's words.
 */
export function compileFilters(b: SearchBody, opts: { text?: boolean } = {}): { conds: Cond[]; words: string[]; wordQueries: WordQuery[]; needsCompany: boolean } {
  const conds: Cond[] = [];
  const add = (group: Cond["group"], sql: string, company = false) => conds.push({ group, sql, company });
  if (Array.isArray(b.ids)) {
    const ids = [...new Set(b.ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 100);
    add("other", ids.length ? `id in (${ids.join(", ")})` : "false");
  }
  const words = String(b.keywords ?? "")
    .slice(0, 200)
    .toLowerCase()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean)
    .slice(0, 8);
  const wordQueries: WordQuery[] = [];
  for (const w of words) {
    // A word of the name, title or company starting with the keyword (the search table keeps them as " word word ");
    // a first name also finds its nicknames and the names it's short for ("bob" finds Robert), as whole words.
    const alts = /^\p{L}{2,}$/u.test(w) ? nameVariants(w).filter((v) => v !== w) : [];
    wordQueries.push({ prefix: w, exact: alts });
    if (!opts.text) add("other", [`contains(kn || kt || kc, ${lit(` ${w}`)})`, ...alts.map((v) => `contains(kn, ${lit(` ${v} `)})`)].join(" or "));
  }
  if (opts.text && words.length) add("other", "id in (select id from kw_hits)");
  const p = b.person ?? {};
  const c = b.company ?? {};
  const incl = (col: string, l: StrList | undefined, group: Cond["group"], company = false, exact = false) => {
    const inc = strs(l?.include).map((x) => x.toLowerCase());
    const exc = strs(l?.exclude).map((x) => x.toLowerCase());
    // Imported titles have their abbreviations written out (packages/leads clean-up), so "vp" also finds "vice president".
    const one = (x: string) => {
      if (exact) return `lower(${col}) = ${lit(x)}`;
      const long = TITLE_ABBREVIATIONS[x.replace(/\./g, "")];
      return long ? `(contains(lower(${col}), ${lit(x)}) or contains(lower(${col}), ${lit(long.toLowerCase())}))` : `contains(lower(${col}), ${lit(x)})`;
    };
    if (inc.length) add(group, `(${inc.map(one).join(" or ")})`, company);
    if (exc.length) add(group, `(${col} is null or not (${exc.map(one).join(" or ")}))`, company);
  };
  incl("title", p.titles, "other");
  // As typed and as the import stores titles (abbreviations written out: "VP Sales" is "Vice President Sales").
  const exactTitles = [...new Set(strs(p.titleValues, 100).flatMap((x) => [x, cleanTitle(x).title ?? x]).map((x) => x.toLowerCase()))];
  if (exactTitles.length) add("other", `lower(title) in (${exactTitles.map(lit).join(", ")})`);
  const inList = (col: string, vals: string[], group: Cond["group"], upper = false) => {
    if (vals.length) add(group, `${upper ? col : `lower(${col})`} in (${vals.map((v) => lit(upper ? v.toUpperCase() : v.toLowerCase())).join(", ")})`);
  };
  inList("seniority", strs(p.seniority), "seniority");
  inList("department", strs(p.department), "department");
  const countries = strs(p.countries).filter((x) => /^[A-Za-z]{2}$/.test(x)).map((x) => x.toUpperCase());
  // part: the country folder of the search table, so only those folders are read.
  if (countries.length) add("country", `part in (${countries.map(lit).join(", ")}) and country in (${countries.map(lit).join(", ")})`);
  // "TX", "US:TX" or "US:TX:Austin" (country, state and city as the facets show them).
  const place = (vals: string[], group: Cond["group"], level: "state" | "city") => {
    const parts = vals.map((v) => v.split(":").map((x) => x.trim()));
    const one = (ps: string[]) => {
      const c: string[] = [];
      if (ps.length > 1 && /^[A-Za-z]{2}$/.test(ps[0]!)) c.push(`country = ${lit(ps[0]!.toUpperCase())}`);
      if (level === "state") c.push(`lower(state) = ${lit(ps[ps.length - 1]!.toLowerCase())}`);
      else {
        c.push(`lower(city) = ${lit(ps[ps.length - 1]!.toLowerCase())}`);
        if (ps.length === 3) c.push(`lower(state) = ${lit(ps[1]!.toLowerCase())}`);
      }
      return `(${c.join(" and ")})`;
    };
    if (parts.length) add(group, `(${parts.map(one).join(" or ")})`);
  };
  place(strs(p.states), "state", "state");
  place(strs(p.cities), "other", "city");
  inList("email_status", strs(p.emailStatus).filter((x) => ["unverified", "valid", "risky"].includes(x)), "email_status");
  if (typeof p.hasEmail === "boolean") add("other", p.hasEmail ? "email is not null" : "email is null");
  if (typeof p.hasPhone === "boolean") add("other", p.hasPhone ? "has_phone" : "not has_phone");
  if (typeof p.hasLinkedin === "boolean") add("other", p.hasLinkedin ? "linkedin_url is not null" : "linkedin_url is null");
  if (p.hasWorkEmail === true) add("email_class", "has_work_email");
  if (p.hasWorkEmail === false) add("email_class", "not has_work_email");
  if (p.personalEmailOnly === true) add("email_class", "email_class in ('personal', 'sole_trader') and not has_work_email");
  const tir = cleanTimeInRole(p.timeInRole);
  if (tir) add("time_in_role", timeInRoleSql(tir));
  const near = cleanNear(p.near);
  // A box on the rounded columns first (cheap, and row groups outside it are skipped), then the exact distance.
  if (near) add("other", nearSql(near, "geo_lat", "geo_lng"));

  incl("company_name", c.names, "other");
  const di = strs(c.domains?.include).map((d) => d.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").replace(/\/.*$/, ""));
  const de = strs(c.domains?.exclude).map((d) => d.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").replace(/\/.*$/, ""));
  if (di.length) add("other", `company_domain in (${di.map(lit).join(", ")})`);
  if (de.length) add("other", `(company_domain is null or company_domain not in (${de.map(lit).join(", ")}))`);
  incl("industry", c.industries, "industry", true, false);
  const range = (col: string, r: Range | undefined, group: Cond["group"]) => {
    const lo = num(r?.min);
    const hi = num(r?.max);
    if (lo !== null) add(group, `${col} >= ${lo}`, true);
    if (hi !== null) add(group, `${col} <= ${hi}`, true);
  };
  range("employees_n", c.employees, "employees_band");
  range("revenue_n", c.revenue, "revenue_band");
  const bands = (expr: string, vals: string[], allowed: readonly string[], group: Cond["group"]) => {
    const ok = vals.filter((v) => allowed.includes(v));
    if (ok.length) add(group, `${expr} in (${ok.map(lit).join(", ")})`, true);
  };
  bands("employees_band(employees_n)", strs(c.employees?.bands), EMPLOYEE_BANDS, "employees_band");
  bands("revenue_band(revenue_n)", strs(c.revenue?.bands), REVENUE_BANDS, "revenue_band");
  range("founded_y", c.founded, "other");
  const tech = strs(c.technologies).map((t) => t.toLowerCase());
  if (tech.length) add("technologies", `list_has_any(technologies, ${list(tech)})`);
  const needsCompany = conds.some((x) => x.company);
  return { conds, words, wordQueries, needsCompany };
}

const SORTS: Record<SortField, { expr: string; dir: "asc" | "desc"; company?: boolean; text?: boolean }> = {
  relevance: { expr: "score", dir: "desc" },
  name: { expr: "coalesce(lower(full_name), '')", dir: "asc", text: true },
  company: { expr: "coalesce(lower(company_name), '')", dir: "asc", text: true },
  employees: { expr: "coalesce(employees_n, -1)", dir: "desc", company: true },
  revenue: { expr: "coalesce(revenue_n, -1)", dir: "desc", company: true },
  updated: { expr: "epoch_ms(updated_at)", dir: "desc" },
};

type Cursor = { s: SortField; d: "asc" | "desc"; v: string | number; id: number };
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: unknown): Cursor | null {
  if (typeof s !== "string" || !s || s.length > 2000) return null;
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as Cursor;
    return c && typeof c.id === "number" && (typeof c.v === "string" || typeof c.v === "number") ? c : null;
  } catch {
    return null;
  }
}

/**
 * The rows search filters run on: the pre-built search table (searchtable.ts)
 * when it's there, else the same columns worked out from the people (and
 * companies, when a filter, sort or facet needs them), plus `score` for the
 * keywords: a name match counts 3, title 2, company 1.
 */
export function searchBase(store: DirectoryStore, model: DirectoryModel | null, words: string[], company: boolean, opts: { sample?: boolean; showFlagged?: boolean } = {}): string {
  const score = words.length
    ? words.map((w) => `(case when contains(kn, ${lit(` ${w}`)}) then 3 else 0 end + case when contains(kt, ${lit(` ${w}`)}) then 2 else 0 end + case when contains(kc, ${lit(` ${w}`)}) then 1 else 0 end)`).join(" + ")
    : "0";
  const table = model?.search.ready ? (opts.sample ? model.search.sampleSql() : null) ?? model.search.sql() : null;
  const rel = table ?? `(select *, coalesce(country, 'none') as part from ${searchRowsSql(store.visibleSql(), company && model ? model.companies.sql() : null)})`;
  const erased = store.manifest.pending_erase;
  const ids = store.manifest.pending_erase_ids ?? [];
  // People erased but not yet removed from the files stay out.
  // Rows the AI clean-up flagged as junk or a team inbox stay out unless someone asks to see them.
  const flags = !opts.showFlagged && model?.search.ready ? model.clean.flagsSql() : null;
  const hide = [
    erased.length ? `(email is null or email not in (${erased.map(lit).join(", ")}))` : "",
    ids.length ? `id not in (${ids.join(", ")})` : "",
    flags ? `id not in (select id from ${flags})` : "",
  ].filter(Boolean);
  return `(select *, ${score} as score from ${rel} ${hide.length ? `where ${hide.join(" and ")}` : ""})`;
}

export type SearchContext = {
  pg: LocalPg;
  store: DirectoryStore;
  model: DirectoryModel | null;
  requireMember: (caller: RpcCaller, ws: unknown) => Promise<unknown>;
  canEdit: (caller: RpcCaller, ws: string) => Promise<boolean>;
  suppressed: (ws: string, people: { email: string | null; email_domain: string | null }[]) => Promise<Set<string>>;
  addToLeads: RpcOverride;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maskEmail = (e: string | null) => (!e || e.indexOf("@") < 1 ? null : `${e[0]}•••@${e.split("@")[1]}`);

/** A stored number for people to read: "+1 512 555 0001" (as stored when it doesn't parse). */
export function phoneDisplay(phone: string | null | undefined, country?: string | null): string | null {
  if (!phone) return null;
  const v = checkPhone(phone, country && /^[A-Z]{2}$/.test(country) ? country : null);
  return v.valid ? v.display + (v.ext ? ` ext. ${v.ext}` : "") : phone;
}

/** The phone numbers of these people (one small query per page: the search table holds only has_phone). */
export async function pagePhones(c: DuckDBConnection, store: DirectoryStore, ids: readonly number[]): Promise<Map<number, string>> {
  const safe = ids.filter((x) => Number.isSafeInteger(x));
  if (!safe.length) return new Map();
  const got = await rows<{ id: number; phone: string | null }>(c, `select id, phone from ${store.visibleSql()} where id in (${safe.join(", ")}) and phone is not null`);
  return new Map(got.map((r) => [Number(r.id), r.phone!]));
}

type Row = {
  id: number;
  full_name: string | null;
  title: string | null;
  seniority: string | null;
  department: string | null;
  linkedin_url: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  email: string | null;
  email_domain: string | null;
  email_status: string;
  email_class: string | null;
  has_phone: boolean;
  company_name: string | null;
  company_domain: string | null;
  sources: number;
  updated_at: string;
  job_start_date: string | null;
  _s: string | number;
};

export type AddMatchingTask = (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }) => Promise<void>;

export function searchOverrides(ctx: SearchContext): { rpc: Map<string, RpcOverride>; addMatchingTask: AddMatchingTask; matchingIds: (ws: string, filters: Record<string, unknown>, max: number) => Promise<number[]> } {
  const { pg, store, model } = ctx;
  // The search index on disk, when the search table has one (keywords then come from it, not from a scan).
  const textPath = () => (model?.search.ready ? model.search.textPath() : null);
  const compile = (b: SearchBody) => compileFilters(b, { text: !!textPath() });
  const once = async <T>(fn: (c: DuckDBConnection) => Promise<T>, words: readonly WordQuery[]): Promise<T> => {
    const c = model ? await model.connect() : await store.duck.connect();
    try {
      const path = textPath();
      if (path && words.length) await matchWords(c, path, words);
      return await fn(c);
    } finally {
      c.closeSync();
    }
  };
  const withConn = async <T>(fn: (c: DuckDBConnection) => Promise<T>, words: readonly WordQuery[] = []): Promise<T> => {
    // The search cap follows the directory's size (512 MB, 1 GB from 20M people).
    await store.duck.setEverydayLimit(everydayLimitFor(model?.search.manifest.rows || store.manifest.totals.people, store.duck.memoryLimit));
    try {
      return await once(fn, words);
    } catch (e) {
      // Past the search cap anyway: once more with the heavy-job cap rather than failing the search.
      if (!/out of memory/i.test(String((e as Error)?.message))) throw e;
      return store.duck.heavy(() => once(fn, words));
    }
  };

  /** One page of matching people (suppressed ones dropped), from a cursor. */
  async function page(ws: string, b: SearchBody, lim: number, cursor: Cursor | null, sortField: SortField, dir: "asc" | "desc") {
    const { conds, words, wordQueries, needsCompany } = compile(b);
    const sort = SORTS[sortField];
    const base = searchBase(store, model, words, needsCompany || !!sort.company, { showFlagged: b.person?.showFlagged === true });
    const where = conds.map((x) => `(${x.sql})`);
    const out: Row[] = [];
    let after = cursor;
    const batch = lim + 50;
    for (let round = 0; round < 50 && out.length < lim; round++) {
      const cur = after
        ? `and (${sort.expr} ${dir === "asc" ? ">" : "<"} ${typeof after.v === "number" ? after.v : lit(after.v)} or (${sort.expr} = ${typeof after.v === "number" ? after.v : lit(after.v)} and id > ${after.id}))`
        : "";
      const got = await withConn((c) =>
        rows<Row>(
          c,
          `select id, full_name, title, seniority, department, linkedin_url, city, state, country, email, email_domain, email_status, email_class, has_phone,
             company_name, company_domain, sources, updated_at, job_start_date, ${sort.expr} as _s
           from ${base} where true ${where.map((w) => `and ${w}`).join(" ")} ${cur}
           order by ${sort.expr} ${dir}, id limit ${batch}`,
        ),
        wordQueries,
      );
      if (!got.length) break;
      const sup = await ctx.suppressed(ws, got);
      for (const p of got) {
        after = { s: sortField, d: dir, v: p._s, id: p.id };
        if (p.email && sup.has(p.email)) continue;
        out.push(p);
        if (out.length === lim) break;
      }
      if (got.length < batch && out.length < lim) {
        after = null;
        break;
      }
    }
    return { rows: out, next: out.length === lim && after ? after : null };
  }

  const search: RpcOverride = async (a, caller) => {
    const t0 = Date.now();
    const b = a as SearchBody;
    const ws = b.ws as string;
    await ctx.requireMember(caller, ws);
    const lim = Math.min(Math.max(Math.floor(num(b.limit) ?? 25), 1), 100);
    const sortField: SortField = b.sort?.field && b.sort.field in SORTS ? b.sort.field : "relevance";
    const dir = b.sort?.dir === "asc" || b.sort?.dir === "desc" ? b.sort.dir : SORTS[sortField].dir;
    let cursor = decodeCursor(b.cursor);
    if (cursor && (cursor.s !== sortField || cursor.d !== dir)) cursor = null;
    const facets = [...new Set(strs(b.facets))].filter((f): f is Facet => (FACETS as readonly string[]).includes(f));
    const { conds, words, wordQueries, needsCompany } = compile(b);

    // The page, the total and each facet run side by side, each on its own connection.
    const countBase = searchBase(store, model, words, needsCompany, { showFlagged: b.person?.showFlagged === true });
    const totalQ = withConn((c) => rows<{ n: number }>(c, `select count(*) as n from ${countBase} where true ${conds.map((x) => `and (${x.sql})`).join(" ")}`), wordQueries);
    // On a very large directory facet counts come from the 1% sample, scaled up and marked as estimates.
    const sampled = !!model?.search.ready && !!model.search.sampleSql() && model.search.manifest.rows > SAMPLE_FACETS_ABOVE;
    const scale = sampled ? model!.search.manifest.rows / Math.max(1, model!.search.manifest.sample_rows) : 1;
    const facetQ = facets.map((f) =>
      withConn(async (c) => {
        const others = conds.filter((x) => x.group !== f);
        const fb = searchBase(store, model, words, others.some((x) => x.company) || COMPANY_FACETS.has(f), { sample: sampled, showFlagged: b.person?.showFlagged === true });
        if (f === "time_in_role") {
          const [r] = await rows<Record<string, number>>(c, `select ${timeInRoleCountsSql()} from ${fb} where true ${others.map((x) => `and (${x.sql})`).join(" ")}`);
          return TIME_IN_ROLE_PRESETS.map((value) => ({ value, count: sampled ? Math.round(Number(r?.[value] ?? 0) * scale) : Number(r?.[value] ?? 0) })).filter((x) => x.count > 0);
        }
        const got = await rows<{ value: string; count: number }>(
          c,
          `select value, count(*) as count from (select ${FACET_EXPR[f]} as value from ${fb} where true ${others.map((x) => `and (${x.sql})`).join(" ")})
           where value is not null and value <> '' group by value order by count desc, value limit 30`,
        );
        return sampled ? got.map((g) => ({ value: g.value, count: Math.max(1, Math.round(g.count * scale)) })) : got;
      }, wordQueries),
    );
    const pg1 = page(ws, b, lim, cursor, sortField, dir);
    const [res, [total], facetRows] = await Promise.all([pg1, totalQ, Promise.all(facetQ)]);

    // What the workspace already has, and the people's companies.
    const people = res.rows;
    const emails = people.flatMap((p) => (p.email ? [p.email] : []));
    const inWs = new Map<number, string>();
    if (people.length) {
      const r = await pg.db.query<{ e: string | null; pid: string | null; id: string }>(
        `select lower(c.email) as e, c.source ->> 'person_id' as pid, c.id from public.contacts c
          where c.workspace_id = $1 and (lower(c.email) = any($2::text[]) or (c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = any($3::text[])))`,
        [ws, emails, people.map((p) => String(p.id))],
      );
      const byEmail = new Map(r.rows.map((x) => [x.e, x.id]));
      const byId = new Map(r.rows.map((x) => [x.pid, x.id]));
      for (const p of people) {
        const cid = byId.get(String(p.id)) ?? (p.email ? byEmail.get(p.email) : undefined);
        if (cid) inWs.set(p.id, cid);
      }
    }
    // Phone numbers for just this page, read alongside the companies (the search table holds only has_phone).
    const withPhone = people.filter((p) => p.has_phone).map((p) => p.id);
    const domains = [...new Set(people.flatMap((p) => (p.company_domain ? [`d:${p.company_domain}`] : [])))];
    const ov = model?.clean.sql() ?? null;
    const [phones, extras, companyRows] = await Promise.all([
      withPhone.length ? withConn((c) => pagePhones(c, store, withPhone)) : new Map<number, string>(),
      // When each email was last checked, and a Possible LinkedIn waiting for review (linkedin-review.ts).
      people.length ? withConn((c) => pageExtras(c, store, pg.db, people)) : new Map<number, PageExtras>(),
      model && domains.length
        ? withConn((c) =>
            rows<Record<string, unknown>>(
              c,
              // The AI clean-up's company name (a domain's names grouped under one, without its legal ending) and industry.
              `select c.key, ${ov?.company ? "coalesce(oc.name, c.name)" : "c.name"} as name, c.domain,
                 ${ov?.industry ? "coalesce(oi.industry, industry_std(c.industry))" : "industry_std(c.industry)"} as industry,
                 employees_num(c.employees) as employees, revenue_num(c.revenue) as revenue, c.city, c.country
               from ${model.companies.sql()} c
               ${ov?.company ? `left join ${ov.company} oc on oc.key = aic_key(c.domain || '|' || c.name)` : ""}
               ${ov?.industry ? `left join ${ov.industry} oi on oi.key = aic_key(c.industry)` : ""}
               where c.key in (${domains.map(lit).join(", ")})`,
            ),
          )
        : [],
    ]);
    const companies = new Map(companyRows.map((co) => [String(co.key), co]));

    return {
      total: total!.n,
      // Suppressed people are dropped page by page, so the count can be a little high when suppression lists exist.
      totalIsEstimate: await hasSuppressions(ws),
      people: people.map((p) => {
        const co = p.company_domain ? companies.get(`d:${p.company_domain}`) : undefined;
        const added = inWs.has(p.id);
        return {
          id: p.id,
          full_name: p.full_name,
          job_title: p.title,
          seniority: p.seniority,
          department: p.department,
          linkedin_url: p.linkedin_url,
          has_linkedin: p.linkedin_url !== null,
          city: p.city,
          state: p.state,
          country: p.country,
          email: p.email,
          email_masked: maskEmail(p.email),
          email_status: p.email_status,
          email_class: p.email_class,
          has_email: p.email !== null,
          has_phone: p.has_phone,
          phone: phones.get(p.id) ?? null,
          phone_display: phoneDisplay(phones.get(p.id), p.country),
          company: {
            id: co ? String(co.key) : p.company_domain ? `d:${p.company_domain}` : null,
            name: (co?.name as string | undefined) ?? p.company_name,
            domain: (co?.domain as string | undefined) ?? p.company_domain,
            industry: (co?.industry as string | undefined) ?? null,
            employees: (co?.employees as number | undefined) ?? null,
            revenue: (co?.revenue as number | undefined) ?? null,
            city: (co?.city as string | undefined) ?? null,
            country: (co?.country as string | undefined) ?? null,
            logo_url: null,
          },
          sources: p.sources ?? 0,
          updated_at: p.updated_at,
          job_start_date: p.job_start_date ?? null,
          in_workspace: added,
          contact_id: inWs.get(p.id) ?? null,
          email_checked_at: extras.get(p.id)?.email_checked_at ?? null,
          linkedin_candidate: extras.get(p.id)?.linkedin_candidate ?? null,
        };
      }),
      facets: Object.fromEntries(facets.map((f, i) => [f, facetRows[i]!])),
      // Facet counts from the sample on very large directories (rounded estimates).
      facetsAreEstimates: sampled,
      nextCursor: res.next ? encodeCursor(res.next) : null,
      tookMs: Date.now() - t0,
    };
  };

  async function hasSuppressions(ws: string): Promise<boolean> {
    const r = await pg.db.query<{ v: boolean }>(
      "select exists (select 1 from public.outreach_platform_suppressions) or exists (select 1 from public.suppressions where workspace_id = $1) as v",
      [ws],
    );
    return !!r.rows[0]?.v;
  }

  const addMatching: RpcOverride = async (a, caller) => {
    const ws = a.ws;
    if (typeof ws !== "string" || !UUID.test(ws)) throw new RestError(403, "42501", "Workspace not found.");
    await ctx.requireMember(caller, ws);
    if (!(await ctx.canEdit(caller, ws))) throw new RestError(403, "42501", "Only people on the team can add leads.");
    const max = Math.floor(num(a.max) ?? 0);
    if (max < 1 || max > 50_000) throw new RestError(400, "22023", "Add between 1 and 50,000 people at a time.");
    const listId = a.list_id === undefined || a.list_id === null || a.list_id === "" ? null : String(a.list_id);
    if (listId && (!UUID.test(listId) || !(await pg.db.query("select 1 from public.lead_lists where id = $1 and workspace_id = $2", [listId, ws])).rows.length))
      throw new RestError(400, "22023", "That list isn't in this workspace.");
    const { ws: _w, max: _m, list_id: _l, cursor: _c, limit: _lim, facets: _f, sort: _s, ...filters } = a as Record<string, unknown>;
    const payload = { filters, max, list_id: listId };
    if (JSON.stringify(payload).length > 8000) throw new RestError(400, "22023", "Those filters are too long.");
    const id = (
      await pg.db.query<{ id: string }>(
        `insert into public.job_requests (workspace_id, kind, payload, requested_by, progress) values ($1, 'directory_add_matching', $2::jsonb, $3, $4::jsonb) returning id`,
        [ws, JSON.stringify(payload), caller.claims.sub ?? null, JSON.stringify({ stage: "Waiting to start", detail: `Adding up to ${max.toLocaleString("en-GB")} people`, history: [] })],
      )
    ).rows[0]!.id;
    await pg.db.query("select public.dispatch_job_request($1)", [id]);
    return { job_request_id: id };
  };

  /** The add-matching job: pages through the matches in id order and adds them 100 at a time with the add-to-leads rules. */
  const addMatchingTask = async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const rid = (payload as { request_id?: unknown } | null)?.request_id;
    if (typeof rid !== "string" || !UUID.test(rid)) return;
    const job = (
      await pg.db.query<{ id: string; workspace_id: string; payload: { filters: SearchBody; max: number; list_id: string | null }; requested_by: string | null; progress: Record<string, unknown> | null }>(
        `update public.job_requests set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_add_matching' and status in ('queued', 'running') returning id, workspace_id, payload, requested_by, progress`,
        [rid],
      )
    ).rows[0];
    if (!job) return;
    const ws = job.workspace_id;
    const caller: RpcCaller = { role: "authenticated", claims: { sub: job.requested_by ?? undefined } as RpcCaller["claims"] };
    const max = job.payload.max;
    const prev = job.progress ?? {};
    const counts = { added: Number(prev.added ?? 0), already: Number(prev.already ?? 0), skipped: Number(prev.skipped ?? 0), limited: Number(prev.limited ?? 0), listed: Number(prev.listed ?? 0) };
    let cursor = decodeCursor(prev.cursor);
    let seen = Number(prev.seen ?? 0);
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]) : [];
    const STAGE = { find: "Finding everyone who matches", add: "Adding people to your leads", list: "Adding their companies to your list" };
    const p = { stage: STAGE.find, detail: "Starting", percent: 0 };
    const to = (s: string) => {
      if (p.stage !== s && !history.includes(p.stage)) history.push(p.stage);
      p.stage = s;
    };
    const t0 = Date.now();
    const snapshot = () => ({ ...p, ...counts, seen, cursor: cursor ? encodeCursor(cursor) : null, history, at: new Date().toISOString() });
    const save = () => pg.db.query("update public.job_requests set progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(snapshot())]);
    let lastWrite: Promise<unknown> = Promise.resolve();
    const tick = setInterval(() => (lastWrite = lastWrite.then(save).catch(() => {})), 500);
    try {
      while (seen < max) {
        if (helpers.abortSignal?.aborted) throw new Error("Paused while climbOS closes; it carries on at the next launch.");
        const status = (await pg.db.query<{ status: string }>("select status from public.job_requests where id = $1", [job.id])).rows[0]?.status;
        if (status !== "running") return;
        to(STAGE.find);
        const pageRes = await page(ws, job.payload.filters, Math.min(100, max - seen), cursor, "name", "asc");
        if (!pageRes.rows.length) break;
        to(STAGE.add);
        const r = (await ctx.addToLeads({ ws, people: pageRes.rows.map((x) => x.id) }, caller)) as { added: number; already: number; skipped: number; limited: number; people?: { contact_id: string; added: boolean }[] };
        counts.added += r.added ?? 0;
        counts.already += r.already ?? 0;
        counts.skipped += r.skipped ?? 0;
        counts.limited += r.limited ?? 0;
        if (job.payload.list_id) {
          const contacts = (r.people ?? []).map((x) => x.contact_id).filter(Boolean);
          if (contacts.length) {
            to(STAGE.list);
            const l = await pg.db.query(
              `insert into public.lead_list_members (list_id, company_id, workspace_id)
               select distinct $1::uuid, c.company_id, $2::uuid from public.contacts c where c.id = any($3::uuid[]) and c.company_id is not null and c.workspace_id = $2
               on conflict do nothing`,
              [job.payload.list_id, ws, contacts],
            );
            counts.listed += l.affectedRows ?? 0;
          }
        }
        seen += pageRes.rows.length;
        cursor = pageRes.next;
        const rate = seen / Math.max(0.001, (Date.now() - t0) / 1000);
        const leftS = Math.round((max - seen) / Math.max(rate, 0.001));
        p.detail = [
          `${seen.toLocaleString("en-GB")} of up to ${max.toLocaleString("en-GB")} people`,
          `${counts.added.toLocaleString("en-GB")} added, ${counts.already.toLocaleString("en-GB")} already there, ${counts.skipped.toLocaleString("en-GB")} skipped`,
          counts.limited ? `${counts.limited.toLocaleString("en-GB")} over the monthly limit` : "",
          leftS > 1 ? `about ${leftS < 60 ? `${leftS} s` : `${Math.round(leftS / 60)} min`} left` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        p.percent = Math.min(99, Math.round((seen / max) * 100));
        if (!cursor || counts.limited > 0) break;
      }
      clearInterval(tick);
      await lastWrite;
      const { listed, ...result4 } = counts;
      const result = { ...snapshot(), ...result4, listed, stage: "Done", percent: 100, detail: `${counts.added.toLocaleString("en-GB")} people added to leads` };
      await pg.db.query(
        "update public.job_requests set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
        [job.id, JSON.stringify(result)],
      );
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const paused = !!helpers.abortSignal?.aborted;
      const final = !paused && helpers.job.attempts >= helpers.job.max_attempts;
      await pg.db.query(
        "update public.job_requests set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
        [job.id, final ? "failed" : "queued", e instanceof Error ? e.message : String(e), JSON.stringify(snapshot())],
      );
      if (!final) throw e;
    } finally {
      clearInterval(tick);
    }
  };

  /** Values starting with a prefix, most common first, for the filter boxes. */
  const suggest: RpcOverride = async (a, caller) => {
    await ctx.requireMember(caller, a.ws);
    const field = String(a.field ?? "");
    const prefix = String(a.prefix ?? "").trim().toLowerCase().slice(0, 100);
    const lim = Math.min(Math.max(Math.floor(num(a.limit) ?? 10), 1), 20);
    const expr: Record<string, { v: string; company?: boolean }> = {
      title: { v: "title" },
      company: { v: "company_name" },
      city: { v: "city" },
      state: { v: "state" },
      industry: { v: "industry", company: true },
      technology: { v: "unnest(technologies)" },
    };
    const e = expr[field];
    if (!e) throw new RestError(400, "22023", "Choose title, company, city, state, industry or technology.");
    return withConn((c) =>
      rows<{ value: string; count: number }>(
        c,
        `select value, count(*) as count from (select ${e.v} as value from ${searchBase(store, model, [], !!e.company)})
         where value is not null and value <> '' ${prefix ? `and starts_with(lower(value), ${lit(prefix)})` : ""}
         group by value order by count desc, value limit ${lim}`,
      ),
    );
  };

  return {
    rpc: new Map<string, RpcOverride>([
      ["climbos_directory_search", search],
      ["climbos_directory_add_matching", addMatching],
      ["climbos_directory_suggest", suggest],
    ]),
    addMatchingTask,
    /** Everyone a Find search matches (suppressed people left out), by id: "all matching" for Enrich. */
    matchingIds: async (ws, filters, max) => {
      const out: number[] = [];
      let cursor: Cursor | null = null;
      while (out.length < max) {
        const r = await page(ws, filters as SearchBody, Math.min(500, max - out.length), cursor, "name", "asc");
        out.push(...r.rows.map((x) => Number(x.id)));
        if (!r.next) break;
        cursor = r.next;
      }
      return out;
    },
  };
}

/**
 * Every job_requests kind the migrations allow (a fresh database's job_requests_kind_check). The rebuild below puts
 * them all back: an earlier version read only the old `'kind'` form of the constraint and, once the outreach
 * migration printed it as `ANY ('{...}'::text[])`, dropped every kind but its own, so queueing enrichment, first
 * lines and domain checks failed in the Mac app. tests/job-kinds.test.ts keeps this list in step with the migrations.
 */
export const MIGRATION_JOB_KINDS = [
  "bulk_enrich", "commerce_sync", "enrich_company", "funding_search", "google_sync", "lead_search", "leads_import",
  "livoform_import", "openoutreach_sync", "outreach_domain_check", "outreach_personalise", "outreach_placement_test",
  "infra_check", "playbook_run", "profile_rerank", "profile_suggest", "rescore_companies", "site_audit", "topic_rebuild", "enrich_now", "intent_check_now",
  // feat/ai-profiles (20261216100000_ai_profiles.sql).
  "company_profile",
  // competitor-ideas (20261225200200_campaign_test_send.sql).
  "outreach_test_send",
] as const;

/** The Directory's own job_requests kinds (Mac only): adding matching people to leads, and Enrich on Directory people (enrich-now.ts). */
export const DIRECTORY_REQUEST_KINDS = ["directory_add_matching", "directory_enrich_now"] as const;

const KIND_LIST = [...MIGRATION_JOB_KINDS, ...DIRECTORY_REQUEST_KINDS].map((k) => `'${k}'`).join(", ");

/** Mac-only: add the directory's own job kind to job_requests_kind_check, keeping (and restoring) every other kind. */
export const SEARCH_SQL = `
do $$
declare def text; kinds text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds from (
    select (regexp_matches(coalesce(def, ''), '''([a-z_]+)''', 'g'))[1] as k
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\\{([a-z_,]*)\\}'''))[1], ','))
    union select unnest(array[${KIND_LIST}])
  ) x where x.k <> '';
  alter table public.job_requests drop constraint if exists job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);
end;
$$;
`;
