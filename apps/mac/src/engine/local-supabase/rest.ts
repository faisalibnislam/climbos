import type { Claims, LocalPg, Role, Tx } from "./pg";
import type { Fn, ForeignKey, SchemaCache } from "./schema";

// A local stand-in for PostgREST, Supabase's REST API, covering what
// supabase-js sends: selects with embedded related tables (including
// `rel(count)` and `!hint`/`!inner`), filters (eq, neq, gt, gte, lt, lte,
// like, ilike, is, in, cs, cd, ov, not., or=, and=), order, limit/offset,
// counts, single objects, insert/upsert/update/delete with returning, and
// RPC. Every query runs as the caller's role with their JWT claims, so
// row-level security applies exactly as on Supabase.

export class RestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: string | null = null,
    readonly hint: string | null = null,
  ) {
    super(message);
  }
  body() {
    return { code: this.code, message: this.message, details: this.details, hint: this.hint };
  }
}

export type RestRequest = {
  method: string;
  /** Path after /rest/v1/, e.g. "contacts" or "rpc/find_leads". */
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | undefined>;
  body: unknown;
  role: Role;
  claims: Claims;
};

export type RestResponse = { status: number; headers: Record<string, string>; body: unknown };

/** Who is calling an RPC override: the request's role and JWT claims. */
export type RpcCaller = { role: Role; claims: Claims };

/**
 * An RPC the engine answers itself instead of the database function of the
 * same name (or one only the Mac app has): it gets the call's arguments and
 * returns the JSON body. Used for data that lives outside PGlite, like the
 * Directory's Parquet files. Handlers check access themselves, usually by
 * calling the database's own check as the caller.
 */
export type RpcOverride = (args: Record<string, unknown>, caller: RpcCaller) => Promise<unknown>;
export type RpcOverrides = ReadonlyMap<string, RpcOverride>;

function rpcArgs(req: RestRequest): Record<string, unknown> {
  if (req.method === "GET" || req.method === "HEAD") return Object.fromEntries([...req.query].filter(([k]) => !["select", "order", "limit", "offset"].includes(k)));
  return req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const q = (name: string) => {
  if (!IDENT.test(name)) throw new RestError(400, "PGRST100", `"${name}" isn't a valid name`);
  return `"${name}"`;
};

// ---------------------------------------------------------------- select list

type SelectNode =
  | { kind: "col"; path: string; alias: string; cast?: string }
  | { kind: "star" }
  | { kind: "count"; alias: string }
  | { kind: "embed"; name: string; alias: string; hint?: string; inner: boolean; children: SelectNode[] };

/** Splits on commas that aren't inside parentheses or quotes. */
function splitTop(s: string, sep = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' && s[i - 1] !== "\\") quoted = !quoted;
    if (!quoted) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === sep && depth === 0) {
        out.push(cur);
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.length || out.length) out.push(cur);
  return out;
}

export function parseSelect(raw: string): SelectNode[] {
  const text = raw.replace(/\s+/g, "");
  if (!text) return [{ kind: "star" }];
  return splitTop(text).map((item): SelectNode => {
    if (item === "*") return { kind: "star" };
    const open = item.indexOf("(");
    if (open > 0 && item.endsWith(")")) {
      let head = item.slice(0, open);
      const inside = item.slice(open + 1, -1);
      let alias: string | undefined;
      const colon = head.indexOf(":");
      if (colon >= 0) {
        alias = head.slice(0, colon);
        head = head.slice(colon + 1);
      }
      if (head === "count" && inside === "") return { kind: "count", alias: alias ?? "count" };
      const [name, ...mods] = head.split("!");
      let inner = false;
      let hint: string | undefined;
      for (const m of mods) {
        if (m === "inner") inner = true;
        else if (m === "left") inner = false;
        else hint = m;
      }
      return { kind: "embed", name: name!, alias: alias ?? name!, hint, inner, children: parseSelect(inside) };
    }
    let expr = item;
    let alias: string | undefined;
    const colon = expr.indexOf(":");
    if (colon >= 0 && expr[colon + 1] !== ":") {
      alias = expr.slice(0, colon);
      expr = expr.slice(colon + 1);
    }
    let cast: string | undefined;
    const castAt = expr.indexOf("::");
    if (castAt >= 0) {
      cast = expr.slice(castAt + 2);
      expr = expr.slice(0, castAt);
    }
    if (expr === "count" && cast === undefined && !alias) return { kind: "count", alias: "count" };
    const last = expr.split(/->>?/).pop()!;
    return { kind: "col", path: expr, alias: alias ?? last, cast };
  });
}

// ---------------------------------------------------------------- filters

type Cond = { kind: "leaf"; col: string; op: string; value: string; not: boolean } | { kind: "group"; op: "and" | "or"; not: boolean; items: Cond[] };

const OPS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "match", "imatch", "is", "isdistinct", "in", "cs", "cd", "ov", "sl", "sr", "nxr", "nxl", "adj", "fts", "plfts", "phfts", "wfts"]);

function parseOpValue(col: string, s: string): Cond {
  let not = false;
  let rest = s;
  if (rest.startsWith("not.")) {
    not = true;
    rest = rest.slice(4);
  }
  const dot = rest.indexOf(".");
  let op = dot >= 0 ? rest.slice(0, dot) : rest;
  let value = dot >= 0 ? rest.slice(dot + 1) : "";
  // Full-text ops may carry a config: fts(english).term
  const cfg = /^(fts|plfts|phfts|wfts)\(([^)]+)\)$/.exec(op);
  if (cfg) {
    op = cfg[1]!;
    value = `${cfg[2]}\u0000${value}`;
  }
  if (!OPS.has(op)) throw new RestError(400, "PGRST100", `Unknown filter operator "${op}"`);
  return { kind: "leaf", col, op, value, not };
}

/** Parses a logic tree like `(a.eq.1,and(b.gt.2,c.is.null))`. */
function parseLogic(op: "and" | "or", not: boolean, inside: string): Cond {
  const body = inside.startsWith("(") && inside.endsWith(")") ? inside.slice(1, -1) : inside;
  const items = splitTop(body).map((part): Cond => {
    const m = /^(not\.)?(and|or)(\(.*\))$/.exec(part);
    if (m) return parseLogic(m[2] as "and" | "or", Boolean(m[1]), m[3]!);
    const dot = part.indexOf(".");
    if (dot < 0) throw new RestError(400, "PGRST100", `Couldn't read the filter "${part}"`);
    return parseOpValue(part.slice(0, dot), part.slice(dot + 1));
  });
  return { kind: "group", op, not, items };
}

type ParsedQuery = {
  select: SelectNode[];
  /** Filters keyed by embed path ("" for the main table, "plan_items" for an embed). */
  filters: Map<string, Cond[]>;
  order: Map<string, { col: string; dir: "asc" | "desc"; nulls?: "first" | "last" }[]>;
  limit: Map<string, number>;
  offset: Map<string, number>;
};

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

export function parseQuery(params: URLSearchParams, skip: Set<string> = new Set()): ParsedQuery {
  const parsed: ParsedQuery = { select: parseSelect(params.get("select") ?? "*"), filters: new Map(), order: new Map(), limit: new Map(), offset: new Map() };
  const add = (path: string, c: Cond) => parsed.filters.set(path, [...(parsed.filters.get(path) ?? []), c]);
  for (const [key, value] of params) {
    if (skip.has(key)) continue;
    const parts = key.split(".");
    const last = parts[parts.length - 1]!;
    const embedPath = parts.slice(0, -1).join(".");
    if (last === "select" && !embedPath) continue;
    if (last === "order") {
      parsed.order.set(
        embedPath,
        splitTop(value).map((o) => {
          const bits = o.split(".");
          const col = bits[0]!;
          const dir = bits.includes("desc") ? "desc" : "asc";
          const nulls = bits.includes("nullsfirst") ? "first" : bits.includes("nullslast") ? "last" : undefined;
          return { col, dir, nulls };
        }),
      );
    } else if (last === "limit") parsed.limit.set(embedPath, Number(value));
    else if (last === "offset") parsed.offset.set(embedPath, Number(value));
    else if (RESERVED.has(last) && !embedPath) continue;
    else if (last === "or" || last === "and" || last === "not.or" || last === "not.and") {
      add(embedPath, parseLogic(last.endsWith("or") ? "or" : "and", last.startsWith("not."), value));
    } else if (parts.length >= 2 && (parts[parts.length - 2] === "not") && (last === "or" || last === "and")) {
      add(parts.slice(0, -2).join("."), parseLogic(last as "and" | "or", true, value));
    } else {
      // A column filter: the key may be an embed path plus a column (companies.name) or a JSON path (data->>x).
      const embedPrefix = key.includes("->") ? "" : parts.slice(0, -1).join(".");
      const col = key.includes("->") ? key : last;
      add(embedPrefix, parseOpValue(col, value));
    }
  }
  return parsed;
}

// ---------------------------------------------------------------- SQL building

class Sql {
  params: unknown[] = [];
  bind(v: unknown, cast?: string): string {
    this.params.push(v);
    return `$${this.params.length}${cast ? `::${cast}` : ""}`;
  }
}

function colType(schema: SchemaCache, table: string, col: string): string | undefined {
  return schema.columns.get(table)?.find((c) => c.name === col)?.type;
}

/** `payload->>audit_id` → `"t0"."payload"->>'audit_id'`; returns the SQL and whether the result is text. */
function colExpr(alias: string, path: string): { sql: string; base: string; jsonText: boolean; json: boolean } {
  const parts = path.split(/(->>?)/);
  const base = parts[0]!;
  let sql = `"${alias}".${q(base)}`;
  let jsonText = false;
  let json = false;
  for (let i = 1; i < parts.length; i += 2) {
    const arrow = parts[i]!;
    const key = parts[i + 1]!;
    sql += /^\d+$/.test(key) ? `${arrow}${key}` : `${arrow}'${key.replace(/'/g, "''")}'`;
    jsonText = arrow === "->>";
    json = arrow === "->";
  }
  return { sql, base, jsonText, json };
}

function unquote(v: string): string {
  return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\"/g, '"') : v;
}

function leafSql(sql: Sql, schema: SchemaCache, table: string, alias: string, c: Extract<Cond, { kind: "leaf" }>): string {
  const e = colExpr(alias, c.col);
  const type = e.jsonText ? "text" : e.json ? "jsonb" : (colType(schema, table, e.base) ?? "text");
  const value = unquote(c.value);
  let out: string;
  switch (c.op) {
    case "eq":
      out = `${e.sql} = ${sql.bind(value, type)}`;
      break;
    case "neq":
      out = `${e.sql} <> ${sql.bind(value, type)}`;
      break;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const sym = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[c.op];
      out = `${e.sql} ${sym} ${sql.bind(value, type)}`;
      break;
    }
    case "like":
    case "ilike":
      out = `${e.sql}::text ${c.op === "like" ? "like" : "ilike"} ${sql.bind(value.replace(/\*/g, "%"), "text")}`;
      break;
    case "match":
    case "imatch":
      out = `${e.sql}::text ${c.op === "match" ? "~" : "~*"} ${sql.bind(value, "text")}`;
      break;
    case "is": {
      const v = value.toLowerCase();
      if (!["null", "true", "false", "unknown"].includes(v)) throw new RestError(400, "PGRST100", `"is" only takes null, true, false or unknown`);
      out = `${e.sql} is ${v}`;
      break;
    }
    case "isdistinct":
      out = `${e.sql} is distinct from ${sql.bind(value, type)}`;
      break;
    case "in": {
      const inner = value.startsWith("(") && value.endsWith(")") ? value.slice(1, -1) : value;
      const items = inner === "" ? [] : splitTop(inner).map(unquote);
      out = items.length === 0 ? "false" : `${e.sql} = any(${sql.bind(items, "text[]")}::${type}[])`;
      break;
    }
    case "cs":
    case "cd":
    case "ov": {
      const sym = { cs: "@>", cd: "<@", ov: "&&" }[c.op];
      const lit = type === "jsonb" || type === "json" ? sql.bind(value, "jsonb") : sql.bind(value.startsWith("(") ? `{${value.slice(1, -1)}}` : value, type);
      out = `${e.sql} ${sym} ${lit}`;
      break;
    }
    case "fts":
    case "plfts":
    case "phfts":
    case "wfts": {
      const [cfg, term] = value.includes("\u0000") ? value.split("\u0000") : [null, value];
      const fn = { fts: "to_tsquery", plfts: "plainto_tsquery", phfts: "phraseto_tsquery", wfts: "websearch_to_tsquery" }[c.op];
      const vec = type === "tsvector" ? e.sql : `to_tsvector(${e.sql}::text)`;
      out = `${vec} @@ ${fn}(${cfg ? `${sql.bind(cfg, "regconfig")}, ` : ""}${sql.bind(term, "text")})`;
      break;
    }
    default:
      throw new RestError(400, "PGRST100", `The filter "${c.op}" isn't supported here`);
  }
  return c.not ? `not (${out})` : out;
}

function condSql(sql: Sql, schema: SchemaCache, table: string, alias: string, c: Cond): string {
  if (c.kind === "leaf") return leafSql(sql, schema, table, alias, c);
  const parts = c.items.map((i) => condSql(sql, schema, table, alias, i));
  const joined = parts.length ? `(${parts.join(` ${c.op} `)})` : c.op === "and" ? "true" : "false";
  return c.not ? `not ${joined}` : joined;
}

type Rel = { table: string; card: "one" | "many"; on: (parent: string, child: string) => string };

function findRelation(schema: SchemaCache, parentTable: string, embed: string, hint?: string): Rel {
  const matches: Rel[] = [];
  const join = (fk: ForeignKey, parent: string, child: string, parentIsReferencing: boolean) =>
    fk.columns
      .map((c, i) => (parentIsReferencing ? `"${child}".${q(fk.refColumns[i]!)} = "${parent}".${q(c)}` : `"${child}".${q(c)} = "${parent}".${q(fk.refColumns[i]!)}`))
      .join(" and ");
  for (const fk of schema.foreignKeys) {
    const hintOk = (cols: string[]) => !hint || hint === fk.name || (cols.length === 1 && cols[0] === hint);
    // Many-to-one: the parent row points at one row of `embed`.
    if (fk.table === parentTable && fk.refTable === embed && hintOk(fk.columns)) {
      matches.push({ table: embed, card: "one", on: (p, c) => join(fk, p, c, true) });
    }
    // One-to-many: rows of `embed` point at the parent row.
    if (fk.table === embed && fk.refTable === parentTable && hintOk(fk.columns)) {
      matches.push({ table: embed, card: "many", on: (p, c) => join(fk, p, c, false) });
    }
  }
  // An embed may also be named after the foreign key column (`approver:approved_by(...)` style).
  if (matches.length === 0) {
    for (const fk of schema.foreignKeys) {
      if (fk.table === parentTable && fk.columns.length === 1 && (fk.columns[0] === embed || fk.name === embed)) {
        matches.push({ table: fk.refTable, card: "one", on: (p, c) => join(fk, p, c, true) });
      }
    }
  }
  if (matches.length === 0) throw new RestError(400, "PGRST200", `Could not find a relationship between '${parentTable}' and '${embed}' in the schema cache`);
  if (matches.length > 1) throw new RestError(300, "PGRST201", `Could not embed because more than one relationship was found for '${parentTable}' and '${embed}'`);
  return matches[0]!;
}

let aliasCounter = 0;
const nextAlias = () => `t${++aliasCounter}`;

/**
 * Builds `select <list> from <source> as <alias> where ... order ... limit ...`
 * for a table (or a function call / CTE when `source` is given) and its embeds.
 */
function buildRows(
  sql: Sql,
  schema: SchemaCache,
  table: string,
  nodes: SelectNode[],
  pq: ParsedQuery,
  embedPath: string,
  opts: { source?: string; alias?: string; extraWhere?: string[]; noLimit?: boolean },
): { sql: string; alias: string } {
  const alias = opts.alias ?? nextAlias();
  const items: string[] = [];
  const where: string[] = [...(opts.extraWhere ?? [])];
  for (const n of nodes) {
    if (n.kind === "star") items.push(`"${alias}".*`);
    else if (n.kind === "col") {
      const e = colExpr(alias, n.path);
      items.push(`${e.sql}${n.cast ? `::${n.cast}` : ""} as ${q(n.alias)}`);
    } else if (n.kind === "count") items.push(`count(*) over () as ${q(n.alias)}`);
    else {
      const rel = findRelation(schema, table, n.name, n.hint);
      const childPath = embedPath ? `${embedPath}.${n.alias}` : n.alias;
      const childAlias = nextAlias();
      const onlyCount = n.children.length === 1 && n.children[0]!.kind === "count";
      const childFilters = (pq.filters.get(childPath) ?? []).concat(n.alias !== n.name ? (pq.filters.get(embedPath ? `${embedPath}.${n.name}` : n.name) ?? []) : []);
      const childWhere = [rel.on(alias, childAlias), ...childFilters.map((c) => condSql(sql, schema, rel.table, childAlias, c))];
      let expr: string;
      if (onlyCount) {
        const countAlias = (n.children[0] as { alias: string }).alias;
        expr = `(select jsonb_build_array(jsonb_build_object(${sqlString(countAlias)}, count(*))) from public.${q(rel.table)} as "${childAlias}" where ${childWhere.join(" and ")})`;
      } else {
        const inner = buildRows(sql, schema, rel.table, n.children, pq, childPath, { alias: childAlias, extraWhere: childWhere });
        const r = nextAlias();
        expr = rel.card === "one" ? `(select to_jsonb("${r}") from (${inner.sql}) as "${r}" limit 1)` : `(select coalesce(jsonb_agg(to_jsonb("${r}")), '[]'::jsonb) from (${inner.sql}) as "${r}")`;
      }
      items.push(`${expr} as ${q(n.alias)}`);
      if (n.inner) {
        where.push(rel.card === "one" ? `exists (select 1 from public.${q(rel.table)} as "${childAlias}" where ${childWhere.join(" and ")})` : `exists (select 1 from public.${q(rel.table)} as "${childAlias}" where ${childWhere.join(" and ")})`);
      }
    }
  }
  const conds = embedPath === "" || opts.extraWhere ? (pq.filters.get(embedPath) ?? []) : [];
  if (embedPath === "") for (const c of conds) where.push(condSql(sql, schema, table, alias, c));
  const from = opts.source ? `${opts.source} as "${alias}"` : `public.${q(table)} as "${alias}"`;
  let text = `select ${items.join(", ") || `"${alias}".*`} from ${from}`;
  if (where.length) text += ` where ${where.join(" and ")}`;
  const order = pq.order.get(embedPath);
  if (order?.length) text += ` order by ${order.map((o) => `${colExpr(alias, o.col).sql} ${o.dir}${o.nulls ? ` nulls ${o.nulls}` : ""}`).join(", ")}`;
  if (!opts.noLimit) {
    const limit = pq.limit.get(embedPath);
    const offset = pq.offset.get(embedPath);
    if (limit !== undefined && Number.isFinite(limit)) text += ` limit ${Math.max(0, Math.floor(limit))}`;
    if (offset !== undefined && Number.isFinite(offset)) text += ` offset ${Math.max(0, Math.floor(offset))}`;
  }
  return { sql: text, alias };
}

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

// ---------------------------------------------------------------- handlers

function prefer(headers: RestRequest["headers"]): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of (headers["prefer"] ?? "").split(",")) {
    const [k, v] = part.trim().split("=");
    if (k) m.set(k, v ?? "true");
  }
  return m;
}

function wantsObject(headers: RestRequest["headers"]): boolean {
  return (headers["accept"] ?? "").includes("application/vnd.pgrst.object+json");
}

function finish(req: RestRequest, rows: unknown[], total: number | null, status = 200): RestResponse {
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
  const offset = Number(req.query.get("offset") ?? 0) || 0;
  headers["content-range"] = rows.length ? `${offset}-${offset + rows.length - 1}/${total ?? "*"}` : `*/${total ?? "*"}`;
  if (wantsObject(req.headers)) {
    if (rows.length !== 1) {
      throw new RestError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned", `The result contains ${rows.length} rows`);
    }
    return { status, headers, body: rows[0] };
  }
  return { status, headers, body: rows };
}

async function runRows(tx: Tx, text: string, params: unknown[]): Promise<unknown[]> {
  const r = await tx.query<{ j: unknown[] | null }>(`select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) as j from (${text}) as r`, params);
  return (r.rows[0]?.j ?? []) as unknown[];
}

async function handleRead(tx: Tx, schema: SchemaCache, req: RestRequest, table: string): Promise<RestResponse> {
  if (!schema.columns.has(table)) throw new RestError(404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
  const pq = parseQuery(req.query);
  const sql = new Sql();
  const built = buildRows(sql, schema, table, pq.select, pq, "", {});
  const p = prefer(req.headers);
  let total: number | null = null;
  if (p.get("count")) {
    const cs = new Sql();
    const counted = buildRows(cs, schema, table, [{ kind: "star" }], pq, "", { noLimit: true });
    total = Number((await tx.query<{ n: number }>(`select count(*)::int as n from (${counted.sql}) as c`, cs.params)).rows[0]!.n);
  }
  if (req.method === "HEAD") return { ...finish(req, [], total), body: null };
  const rows = await runRows(tx, built.sql, sql.params);
  return finish(req, rows, total);
}

function bodyRows(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && typeof body === "object") return [body as Record<string, unknown>];
  throw new RestError(400, "PGRST102", "Empty or invalid JSON body");
}

async function returning(tx: Tx, schema: SchemaCache, req: RestRequest, table: string, cte: string, params: unknown[], status: number): Promise<RestResponse> {
  const p = prefer(req.headers);
  if (p.get("return") !== "representation") {
    const n = (await tx.query<{ n: number }>(`with w as (${cte}) select count(*)::int as n from w`, params)).rows[0]!.n;
    return { status: status === 201 ? 201 : 204, headers: { "content-range": `*/${n}` }, body: null };
  }
  const pq = parseQuery(req.query, new Set(Object.keys(Object.fromEntries(req.query)).filter((k) => !["select", "order"].includes(k))));
  const sql = new Sql();
  sql.params = [...params];
  const built = buildRows(sql, schema, table, pq.select, pq, "", { source: "w" });
  const rows = (await tx.query<{ j: unknown[] }>(`with w as (${cte}) select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) as j from (${built.sql}) as r`, sql.params)).rows[0]!.j;
  return finish(req, rows, null, status);
}

async function handleInsert(tx: Tx, schema: SchemaCache, req: RestRequest, table: string): Promise<RestResponse> {
  const cols = schema.columns.get(table);
  if (!cols) throw new RestError(404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
  const rows = bodyRows(req.body);
  if (rows.length === 0) return { status: 201, headers: {}, body: prefer(req.headers).get("return") === "representation" ? [] : null };
  const known = new Set(cols.map((c) => c.name));
  // supabase-js quotes each name in ?columns= ("a","b") for multi-row inserts.
  const keys = req.query.get("columns")?.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1")) ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  for (const k of keys) if (!known.has(k)) throw new RestError(400, "PGRST204", `Could not find the '${k}' column of '${table}' in the schema cache`);
  const list = keys.map(q).join(", ");
  const p = prefer(req.headers);
  let text = `insert into public.${q(table)} as "t" (${list}) select ${list} from jsonb_populate_recordset(null::public.${q(table)}, $1::jsonb)`;
  const resolution = p.get("resolution");
  if (req.method === "POST" && resolution) {
    const target = req.query.get("on_conflict")?.split(",") ?? schema.primaryKeys.get(table) ?? [];
    if (!target.length) throw new RestError(400, "PGRST100", "Upsert needs a primary key or on_conflict");
    text += ` on conflict (${target.map(q).join(", ")}) `;
    const updatable = keys.filter((k) => !target.includes(k));
    text += resolution === "ignore-duplicates" || updatable.length === 0 ? "do nothing" : `do update set ${updatable.map((k) => `${q(k)} = excluded.${q(k)}`).join(", ")}`;
  }
  text += " returning *";
  return returning(tx, schema, req, table, text, [JSON.stringify(rows)], 201);
}

function mainWhere(schema: SchemaCache, req: RestRequest, table: string, sql: Sql): string {
  const pq = parseQuery(req.query);
  const conds = (pq.filters.get("") ?? []).map((c) => condSql(sql, schema, table, "t", c));
  return conds.length ? conds.join(" and ") : "true";
}

async function handleUpdate(tx: Tx, schema: SchemaCache, req: RestRequest, table: string): Promise<RestResponse> {
  const cols = schema.columns.get(table);
  if (!cols) throw new RestError(404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
  const patch = bodyRows(req.body)[0] ?? {};
  const keys = Object.keys(patch);
  const known = new Set(cols.map((c) => c.name));
  for (const k of keys) if (!known.has(k)) throw new RestError(400, "PGRST204", `Could not find the '${k}' column of '${table}' in the schema cache`);
  const sql = new Sql();
  const bodyParam = sql.bind(JSON.stringify(patch), "jsonb");
  const where = mainWhere(schema, req, table, sql);
  if (!keys.length) return { status: 204, headers: {}, body: null };
  const text = `update public.${q(table)} as "t" set ${keys.map((k) => `${q(k)} = "x".${q(k)}`).join(", ")} from (select * from jsonb_populate_record(null::public.${q(table)}, ${bodyParam})) as "x" where ${where} returning "t".*`;
  return returning(tx, schema, req, table, text, sql.params, 200);
}

async function handleDelete(tx: Tx, schema: SchemaCache, req: RestRequest, table: string): Promise<RestResponse> {
  if (!schema.columns.has(table)) throw new RestError(404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
  const sql = new Sql();
  const where = mainWhere(schema, req, table, sql);
  return returning(tx, schema, req, table, `delete from public.${q(table)} as "t" where ${where} returning "t".*`, sql.params, 200);
}

function pickFunction(schema: SchemaCache, name: string, argNames: string[]): Fn {
  const fns = schema.functions.get(name);
  if (!fns?.length) throw new RestError(404, "PGRST202", `Could not find the function public.${name} in the schema cache`);
  const given = new Set(argNames);
  const fit = fns.filter((f) => argNames.every((a) => f.args.some((x) => x.name === a)) && f.args.every((x) => x.hasDefault || given.has(x.name)));
  // A single unnamed json/jsonb argument takes the whole body (PostgREST's single-object call).
  const single = fns.find((f) => f.args.length === 1 && f.args[0]!.name === "" && /json/.test(f.args[0]!.type));
  const fn = fit[0] ?? single;
  if (!fn) throw new RestError(404, "PGRST202", `Could not find the function public.${name}(${argNames.join(", ")}) in the schema cache`);
  return fn;
}

async function handleRpc(tx: Tx, schema: SchemaCache, req: RestRequest, name: string): Promise<RestResponse> {
  let args: Record<string, unknown> = {};
  if (req.method === "GET" || req.method === "HEAD") {
    const pqKeys = new Set(["select", "order", "limit", "offset"]);
    const fnArgs = schema.functions.get(name)?.flatMap((f) => f.args.map((a) => a.name)) ?? [];
    for (const [k, v] of req.query) if (!pqKeys.has(k) && fnArgs.includes(k)) args[k] = v;
  } else if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) args = req.body as Record<string, unknown>;
  const fn = pickFunction(schema, name, Object.keys(args));
  const sql = new Sql();
  let call: string;
  if (fn.args.length === 1 && fn.args[0]!.name === "") call = `public.${q(name)}(${sql.bind(JSON.stringify(args), fn.args[0]!.type)})`;
  else {
    const named = Object.entries(args).map(([k, v]) => {
      const type = fn.args.find((a) => a.name === k)!.type;
      const value = v === null || v === undefined ? null : /json/.test(type) ? JSON.stringify(v) : Array.isArray(v) ? `{${v.map((x) => (x === null ? "NULL" : `"${String(x).replace(/["\\]/g, "\\$&")}"`)).join(",")}}` : typeof v === "object" ? JSON.stringify(v) : String(v);
      return `${q(k)} => ${sql.bind(value, type)}`;
    });
    call = `public.${q(name)}(${named.join(", ")})`;
  }

  if (fn.returnsVoid) {
    await tx.query(`select ${call}`, sql.params);
    return { status: 204, headers: {}, body: null };
  }
  if (!fn.returnsSet) {
    const r = await tx.query<{ v: unknown }>(`select to_jsonb(${call}) as v`, sql.params);
    const v = r.rows[0]?.v ?? null;
    if (wantsObject(req.headers) && (v === null || Array.isArray(v))) return finish(req, Array.isArray(v) ? v : [], null);
    return { status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body: v };
  }
  // Set-returning: select/filter/order/limit apply to its rows like a table's.
  const pq = parseQuery(req.query, new Set(fn.args.map((a) => a.name)));
  const source = fn.returnsRow ? call : `(select v from ${call} as f(v))`;
  const rowsSql = new Sql();
  rowsSql.params = [...sql.params];
  const nodes: SelectNode[] = fn.returnsRow ? pq.select : [{ kind: "col", path: "v", alias: "v" }];
  // A function returning a table's rows (`setof public.contacts`) embeds that table's relations, as PostgREST does.
  const rowTable = fn.returnType.replace(/^public\./, "").replace(/^"(.*)"$/, "$1");
  const table = fn.returnsRow && schema.columns.has(rowTable) ? rowTable : `__fn_${name}`;
  const built = buildRows(rowsSql, { ...schema, columns: new Map(schema.columns) }, table, nodes, pq, "", { source });
  const rows = (await runRows(tx, built.sql, rowsSql.params)) as unknown[];
  return finish(req, fn.returnsRow ? rows : rows.map((r) => (r as { v: unknown }).v), null);
}

export async function handleRest(pg: LocalPg, getSchema: () => SchemaCache, req: RestRequest, overrides?: RpcOverrides): Promise<RestResponse> {
  const schema = getSchema();
  const [first, second] = req.path.split("/");
  try {
    const override = first === "rpc" && second ? overrides?.get(second) : undefined;
    if (override) {
      const body = await override(rpcArgs(req), { role: req.role, claims: req.claims });
      if (body === undefined) return { status: 204, headers: {}, body: null };
      if (wantsObject(req.headers) && Array.isArray(body)) return finish(req, body, null);
      return { status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body };
    }
    return await pg.as(req.role, req.claims, async (tx) => {
      if (first === "rpc" && second) return handleRpc(tx, schema, req, second);
      if (!first) throw new RestError(404, "PGRST125", "Invalid path");
      switch (req.method) {
        case "GET":
        case "HEAD":
          return handleRead(tx, schema, req, first);
        case "POST":
          return handleInsert(tx, schema, req, first);
        case "PATCH":
          return handleUpdate(tx, schema, req, first);
        case "DELETE":
          return handleDelete(tx, schema, req, first);
        default:
          throw new RestError(405, "PGRST117", `Unsupported HTTP method: ${req.method}`);
      }
    });
  } catch (e) {
    if (e instanceof RestError) throw e;
    throw pgError(e, req.role);
  }
}

/** Maps a Postgres error to PostgREST's status codes and error body. */
export function pgError(e: unknown, role: Role): RestError {
  const err = e as { code?: string; message?: string; detail?: string; hint?: string };
  const code = err.code ?? "XX000";
  let status = 400;
  if (code === "42501") status = role === "anon" ? 401 : 403;
  else if (code === "23505" || code === "23503") status = 409;
  else if (code === "42P01" || code === "42883") status = 404;
  else if (code === "P0001" || code.startsWith("22") || code.startsWith("23") || code === "42703") status = 400;
  else if (/^PT\d{3}$/.test(code)) status = Number(code.slice(2));
  else if (code === "57014") status = 500;
  return new RestError(status, code, err.message ?? String(e), err.detail ?? null, err.hint ?? null);
}
