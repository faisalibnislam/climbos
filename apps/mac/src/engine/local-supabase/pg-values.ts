// How values look when they come out of the database, the same everywhere climbOS reads it: PGlite's rules (0.6.1),
// which every module and test was written against. Shared by the Node driver adapter (pg-native.ts) and the
// background window's client over the Rust database service (src/window/db-native.ts); src-tauri/src/db/values.rs
// follows the same table.
//
//   bool → boolean · int2/int4/oid/float4/float8 → number · int8 → number when it fits exactly, else bigint
//   json/jsonb → parsed · date/timestamp/timestamptz → Date (±infinity → ±Infinity) · bytea → Uint8Array
//   text/varchar/bpchar → string · arrays of these → arrays · everything else (numeric, uuid, interval…) → its text
// No Node APIs: the window bundles it.

export const OID = {
  bool: 16,
  bytea: 17,
  int8: 20,
  int2: 21,
  int4: 23,
  text: 25,
  oid: 26,
  json: 114,
  float4: 700,
  float8: 701,
  bpchar: 1042,
  varchar: 1043,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  jsonb: 3802,
} as const;

type Parse = (text: string) => unknown;

const parseBigint: Parse = (s) => {
  const n = BigInt(s);
  return n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER) ? n : Number(n);
};
const parseDate: Parse = (s) => (s === "infinity" ? Infinity : s === "-infinity" ? -Infinity : new Date(s));
const parseBytea: Parse = (s) => {
  const hex = s.slice(2);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  return out;
};

const SCALAR: Record<number, Parse> = {
  [OID.bool]: (s) => s === "t",
  [OID.bytea]: parseBytea,
  [OID.int8]: parseBigint,
  [OID.int2]: (s) => +s,
  [OID.int4]: (s) => +s,
  [OID.oid]: (s) => +s,
  [OID.float4]: (s) => +s,
  [OID.float8]: (s) => +s,
  [OID.json]: (s) => JSON.parse(s),
  [OID.jsonb]: (s) => JSON.parse(s),
  [OID.date]: parseDate,
  [OID.timestamp]: parseDate,
  [OID.timestamptz]: parseDate,
  [OID.text]: (s) => s,
  [OID.varchar]: (s) => s,
  [OID.bpchar]: (s) => s,
};

/** Array type → its element type, for the element types above. */
export const ARRAY_ELEMENT: Record<number, number> = {
  1000: OID.bool,
  1001: OID.bytea,
  1016: OID.int8,
  1005: OID.int2,
  1007: OID.int4,
  1028: OID.oid,
  1021: OID.float4,
  1022: OID.float8,
  199: OID.json,
  3807: OID.jsonb,
  1182: OID.date,
  1115: OID.timestamp,
  1185: OID.timestamptz,
  1009: OID.text,
  1015: OID.varchar,
  1014: OID.bpchar,
};

/** Parses a Postgres array literal ({a,"b c",NULL,{1,2}}), each element through `parse`. PGlite's parser, unminified. */
export function parseArray(text: string, parse: Parse = (s) => s): unknown[] {
  const st = { i: 0, last: 0, quoted: false, str: "", p: "" as string | null };
  const step = (): unknown[] => {
    const out: unknown[] = [];
    for (; st.i < text.length; st.i++) {
      const ch = text[st.i]!;
      if (st.quoted) {
        if (ch === "\\") st.str += text[++st.i];
        else if (ch === '"') {
          out.push(parse(st.str));
          st.str = "";
          st.quoted = text[st.i + 1] === '"';
          st.last = st.i + 2;
        } else st.str += ch;
      } else if (ch === '"') st.quoted = true;
      else if (ch === "{") {
        st.last = ++st.i;
        out.push(step());
      } else if (ch === "}") {
        if (st.last < st.i) {
          const v = text.slice(st.last, st.i);
          out.push(v === "NULL" && !st.quoted ? null : parse(v));
        }
        st.quoted = false;
        st.last = st.i + 1;
        break;
      } else if (ch === "," && st.p !== "}" && st.p !== '"') {
        const v = text.slice(st.last, st.i);
        out.push(v === "NULL" && !st.quoted ? null : parse(v));
        st.last = st.i + 1;
      }
      st.p = ch;
    }
    if (st.last < st.i) out.push(parse(text.slice(st.last, st.i + 1)));
    return out;
  };
  return step()[0] as unknown[];
}

/**
 * The parser for a column of type `oid`, or null to keep its text. Arrays of every type become arrays (PGlite reads
 * the database's array types when it opens, so a workspace's uuid[], text[] and enum arrays all come back as arrays),
 * their elements parsed when the element type is one above, else kept as text. `arrays` maps further array types
 * (from pg_type) to their element types.
 */
export function parserFor(oid: number, arrays?: ReadonlyMap<number, number>): Parse | null {
  const scalar = SCALAR[oid];
  if (scalar) return scalar;
  const el = ARRAY_ELEMENT[oid] ?? arrays?.get(oid);
  if (el !== undefined) {
    const p = SCALAR[el] ?? ((s: string) => s);
    return (s) => parseArray(s, p);
  }
  return null;
}

/** Parses one value as PGlite would (text format in, JS value out). */
export function parseValue(text: string | null, oid: number, arrays?: ReadonlyMap<number, number>): unknown {
  if (text === null) return null;
  const p = parserFor(oid, arrays);
  return p ? p(text) : text;
}

/** Every array type in a database and its element type (PGlite's own query at open). */
export const ARRAY_TYPES_SQL = "select typarray::int as a, oid::int as e from pg_catalog.pg_type where typarray <> 0";

/** Types whose parameters take JSON text (a JS array or object goes in as JSON, as PGlite sends it). */
export const JSON_TYPES = new Set<number>([OID.json, OID.jsonb]);

const quoteElement = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** A parameter's text for a parameter of type `oid`, as PGlite serializes it. */
export function serializeParam(v: unknown, oid: number | null): string | null {
  if (v === null || v === undefined) return null;
  if (oid !== null && JSON_TYPES.has(oid)) return typeof v === "string" ? v : JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `\\x${Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  if (typeof v === "boolean") return oid === OID.bool ? (v ? "t" : "f") : String(v);
  if (Array.isArray(v)) {
    const el = oid !== null ? (ARRAY_ELEMENT[oid] ?? null) : null;
    const lit = (a: unknown[]): string =>
      a.length === 0 ? "{}" : `{${a.map((x) => (Array.isArray(x) ? lit(x) : x === null || x === undefined ? "null" : quoteElement(serializeParam(x, el) ?? ""))).join(",")}}`;
    return lit(v);
  }
  if (typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  return String(v);
}

/** Counts PGlite adds up into affectedRows (its other commands count 0). */
export const COUNTED_COMMANDS = new Set(["INSERT", "UPDATE", "DELETE", "COPY", "MERGE"]);
