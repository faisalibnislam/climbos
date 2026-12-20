// Turning the values of a record into words, and words back into values.
import type { Field, Money, Place, Ref, Value } from "@climbos/crm";
import { moment, nearDay, parts, readDay, readTime, showTime } from "./dates";

export const isRef = (v: Value | undefined): v is Ref => Boolean(v && typeof v === "object" && !Array.isArray(v) && "title" in v);
export const isMoney = (v: Value | undefined): v is Money => Boolean(v && typeof v === "object" && !Array.isArray(v) && "amount" in v);
export const isPlace = (v: Value | undefined): v is Place => Boolean(v && typeof v === "object" && !Array.isArray(v) && "city" in v);
export const blank = (v: Value | undefined) => v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length) || (isPlace(v) && !Object.values(v).some(Boolean));
export const coins = (m: { amount: number; currency: string }) => cash(m.amount, m.currency);
export const cash = (amount: number, currency = "USD") => { try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount); } catch { return `${amount.toLocaleString()} ${currency}`; } };
export const bareLink = (l: string) => l.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
/** Only a web address may become a link: what comes in from outside could be anything. */
export const safeLink = (l: string) => { const t = /^[a-z][\w+.-]*:/i.test(l) && !/^[\w.-]+:\d/.test(l) ? l : `https://${l}`; try { const u = new URL(t); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; } };
export const placeWords = (p: Place) => [p.city, p.country].filter(Boolean).join(", ") || p.street || p.state || p.postcode;

/** What a value says in plain text: for copying, for tips and for screen readers. */
export function words(field: Pick<Field, "type" | "choices">, v: Value | undefined, names?: (id: string) => string | undefined): string {
  if (blank(v)) return "";
  const choice = (x: string) => field.choices?.find((c) => c.value === x)?.label ?? x;
  if (isRef(v)) return v.title; if (isMoney(v)) return cash(v.amount, v.currency); if (isPlace(v)) return [v.street, v.city, v.state, v.postcode, v.country].filter(Boolean).join(", ");
  if (Array.isArray(v)) return v.map(field.type === "choices" ? choice : String).join(", ");
  switch (field.type) {
    case "yes": return "Yes"; case "choice": return choice(String(v)); case "member": return names?.(String(v)) ?? "Someone who left";
    case "date": return nearDay(String(v)); case "time": { const p = parts(String(v)); return `${nearDay(p.day)}, ${showTime(p.time)}`; }
    case "number": return Number(v).toLocaleString(); case "link": return bareLink(String(v)); default: return String(v);
  }
}

const number = (t: string) => { const s = t.replace(/[^\d.,()-]/g, ""), comma = /,\d{1,2}$/.test(s) && !/\.\d/.test(s.slice(s.lastIndexOf(","))), n = Number((comma ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "")).replace(/[()]/g, "")); return !/\d/.test(s) || !Number.isFinite(n) ? null : /^\(.*\)$/.test(s) ? -n : n; };
/** A value from pasted text. undefined when it doesn't fit the column. */
export function fromWords(field: Pick<Field, "type" | "choices">, text: string, old?: Value): Value | undefined {
  const t = text.trim(); if (!t) return field.type === "emails" || field.type === "phones" || field.type === "choices" ? [] : null;
  const find = (x: string) => field.choices?.find((c) => c.value.toLowerCase() === x.trim().toLowerCase() || c.label.toLowerCase() === x.trim().toLowerCase())?.value, many = t.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  switch (field.type) {
    case "text": case "long": return t;
    case "link": return /^[^\s]+\.[^\s]+$/.test(t) && safeLink(t) ? t : undefined;
    case "number": case "rating": { const n = number(t); return n === null || (field.type === "rating" && (n < 0 || n > 5)) ? undefined : n; }
    case "money": { const n = number(t), code = t.match(/\b[A-Z]{3}\b/)?.[0]; return n === null ? undefined : { amount: n, currency: code ?? (isMoney(old) ? old.currency : "USD") }; }
    case "yes": return /^(yes|y|true|1|x|✓)$/i.test(t) ? true : /^(no|n|false|0)$/i.test(t) ? false : undefined;
    case "date": return readDay(t) ?? undefined;
    case "time": { if (/^\d{4}-\d\d-\d\dT/.test(t) && !Number.isNaN(Date.parse(t))) return new Date(t).toISOString(); const m = t.match(/^(.*?)[,\s]+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i), day = readDay(m?.[1] ?? t), time = m ? readTime(m[2]!) : "09:00"; return day && time ? moment(day, time) : undefined; }
    case "choice": return find(t);
    case "choices": { const f = many.map(find); return f.every((x): x is string => x !== undefined) ? f : undefined; }
    case "emails": return many.every((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) ? many.map((x) => x.toLowerCase()) : undefined;
    case "phones": return many.every((x) => /^\+?[\d\s().-]{5,24}$/.test(x)) ? many : undefined;
    default: return undefined;
  }
}
