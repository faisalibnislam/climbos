// Zod building blocks that clamp instead of failing, so an owner's typo or a
// model's overreach becomes a safe value rather than a broken run.

import { z } from "zod";
import { clamp } from "./limits";

/** Plain one-line text: no control characters, markup or template braces. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>{}\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** A whole number clamped to [min, max]; anything unreadable becomes `fallback`. */
export const count = (min: number, max: number, fallback: number) =>
  z
    .unknown()
    .optional()
    .transform((v) => {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(/[, ]/g, "")) : NaN;
      return clamp(Number.isFinite(n) ? n : fallback, min, max);
    });

/** One line of text, at most `max` characters; `fallback` when empty. */
export const line = (max: number, fallback = "") => z.unknown().optional().transform((v) => cleanText(v, max) || fallback);

/** Longer text (an angle, a note): newlines become spaces, braces and markup go. */
export const prose = (max: number, fallback = "") => line(max, fallback);

/** A short list of distinct phrases ("dental clinic", "Austin"), at most `items`, each at most `len` characters. */
export const phrases = (items: number, len = 60) =>
  z.unknown().optional().transform((v) => {
    const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\n]/) : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const x of raw) {
      const s = cleanText(x, len);
      const k = s.toLowerCase();
      if (s && !seen.has(k)) {
        seen.add(k);
        out.push(s);
      }
      if (out.length >= items) break;
    }
    return out;
  });

export const flag = (fallback: boolean) =>
  z.unknown().optional().transform((v) => (typeof v === "boolean" ? v : v === "true" || v === "on" || v === "yes" ? true : v === "false" || v === "off" || v === "no" ? false : fallback));

/** One of `values`, else `fallback`. */
export const oneOf = <T extends string>(values: readonly T[], fallback: T) =>
  z.unknown().optional().transform((v) => (typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : fallback));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Distinct ids, at most `max`. */
export const ids = (max: number) =>
  z.unknown().optional().transform((v) => [...new Set((Array.isArray(v) ? v : []).filter(isUuid).map((s) => s.toLowerCase()))].slice(0, max));

/** A YYYY-MM-DD date that exists, or null. */
export const day = () =>
  z.unknown().optional().transform((v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(`${v}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
  });

/** An http(s) URL, or null. */
export const url = () =>
  z.unknown().optional().transform((v) => {
    if (typeof v !== "string" || !v.trim()) return null;
    const s = /^[a-z][a-z0-9+.-]*:/i.test(v.trim()) ? v.trim() : `https://${v.trim()}`;
    try {
      const u = new URL(s);
      return u.protocol === "https:" || u.protocol === "http:" ? u.toString().slice(0, 500) : null;
    } catch {
      return null;
    }
  });

/** A map of row id to one of `values` (per-row decisions). */
export const decisions = <T extends string>(values: readonly T[], max: number) =>
  z.unknown().optional().transform((v) => {
    const out: Record<string, T> = {};
    if (!v || typeof v !== "object") return out;
    for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, max)) {
      if (isUuid(k) && typeof val === "string" && (values as readonly string[]).includes(val)) out[k.toLowerCase()] = val as T;
    }
    return out;
  });
