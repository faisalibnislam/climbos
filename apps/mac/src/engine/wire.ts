import { fromBase64, toBase64 } from "./sync/team-core";

// Values that cross between the Node engine and the background window as
// JSON (lib.rs passes the lines through): dates, bytes and big integers keep
// their types, so query results look the same on both sides of the bridge.

type Tagged = { $date: string } | { $bytes: string } | { $bigint: string };

export function encodeWire(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (v instanceof Date) return { $date: v.toISOString() };
  if (v instanceof Uint8Array) return { $bytes: toBase64(v) };
  if (typeof v === "bigint") return { $bigint: v.toString() };
  if (Array.isArray(v)) return v.map(encodeWire);
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = encodeWire(x);
    return out;
  }
  return v;
}

export function decodeWire(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(decodeWire);
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1) {
    const t = o as Tagged;
    if ("$date" in t) return new Date(t.$date);
    if ("$bytes" in t) return fromBase64(t.$bytes);
    if ("$bigint" in t) return BigInt(t.$bigint);
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = decodeWire(o[k]);
  return out;
}
