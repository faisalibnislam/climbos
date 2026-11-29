// Opaque page cursors for the public API. Two kinds:
//   keyset: the last row's created_at and id (stable while rows are added)
//   offset: a row offset (for lists ordered by something else)
// Values are checked strictly on the way in because they end up in
// PostgREST filter strings.

export type KeysetCursor = { c: string; i: string };
export type OffsetCursor = { o: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

const encode = (v: unknown) => Buffer.from(JSON.stringify(v), "utf8").toString("base64url");

function decode(raw: string): unknown {
  if (!/^[A-Za-z0-9_-]{1,500}$/.test(raw)) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

export function encodeKeyset(row: { created_at: string; id: string }): string {
  return encode({ c: row.created_at, i: row.id });
}

/** The keyset cursor, or null if it is missing or not valid. */
export function decodeKeyset(raw: string | undefined): KeysetCursor | null {
  if (!raw) return null;
  const v = decode(raw) as Partial<KeysetCursor> | null;
  if (!v || typeof v.c !== "string" || typeof v.i !== "string") return null;
  if (!TIMESTAMP.test(v.c) || !UUID.test(v.i)) return null;
  return { c: v.c, i: v.i };
}

export function encodeOffset(offset: number): string {
  return encode({ o: offset });
}

export function decodeOffset(raw: string | undefined): OffsetCursor | null {
  if (!raw) return null;
  const v = decode(raw) as Partial<OffsetCursor> | null;
  if (!v || typeof v.o !== "number" || !Number.isInteger(v.o) || v.o < 0 || v.o > 1_000_000) return null;
  return { o: v.o };
}

/** PostgREST `or` filter for "rows after this cursor" in created_at desc, id desc order. */
export function keysetFilter(c: KeysetCursor): string {
  return `created_at.lt."${c.c}",and(created_at.eq."${c.c}",id.lt.${c.i})`;
}

/** Keeps only letters, digits and a few safe characters, for ilike searches inside PostgREST filters. */
export function searchTerm(q: string | undefined): string | null {
  if (!q) return null;
  const s = q.replace(/[^\p{L}\p{N}@.\-_' ]/gu, "").trim().slice(0, 100);
  return s.length >= 1 ? s : null;
}

/**
 * A case-insensitive exact-match pattern for PostgREST's ilike: "%", "_" and "\"
 * are escaped. PostgREST turns "*" into "%" before the escape applies, so a value
 * containing "*" returns null and callers fall back to an exact eq().
 */
export function exactIlike(value: string): string | null {
  if (value.includes("*")) return null;
  return value.replace(/[%_\\]/g, (m) => `\\${m}`);
}
