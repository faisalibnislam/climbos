// Website events as the relay hands them to the Mac (apps/relay/src/site.ts
// accepts and queues them), checked again here, and folded into per visitor,
// day and page aggregates. Safe in the browser.

import { normalisePath, pageKindOf, type PageKind, type PageRule } from "./pages";

/** One queued event. `a` (the visitor's first-party id) is missing only for anonymous page views sent before consent. */
export type RelayEvent = {
  id: number;
  /** When the relay received it (ms since 1970): the browser's clock isn't trusted. */
  at: number;
  country?: string | null;
  a?: string;
  t: "pv" | "lv" | "fm" | "ct";
  p: string;
  r?: string;
  cid?: string;
  em?: string;
  l?: string;
  ms?: number;
};

const VISITOR = /^[a-z0-9]{16,32}$/;
const CLICK_ID = /^[a-f0-9]{24}$/;
const EMAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,63}$/;

/** A relay event checked field by field, or null. Unknown fields are dropped. */
export function parseRelayEvent(raw: unknown): RelayEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  const at = Number(r.at);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(at) || at <= 0) return null;
  if (r.t !== "pv" && r.t !== "lv" && r.t !== "fm" && r.t !== "ct") return null;
  if (typeof r.p !== "string" || !r.p.startsWith("/")) return null;
  const a = typeof r.a === "string" && VISITOR.test(r.a) ? r.a : undefined;
  if (!a && r.t !== "pv") return null;
  const out: RelayEvent = { id, at, t: r.t, p: normalisePath(r.p) };
  if (a) out.a = a;
  if (typeof r.country === "string" && /^[A-Z]{2}$/.test(r.country)) out.country = r.country;
  if (typeof r.r === "string" && /^[a-z0-9.-]{1,253}$/.test(r.r)) out.r = r.r;
  if (a && typeof r.cid === "string" && CLICK_ID.test(r.cid)) out.cid = r.cid;
  if (a && r.t === "fm" && typeof r.em === "string") {
    const em = r.em.trim().toLowerCase();
    if (em.length <= 254 && EMAIL.test(em)) out.em = em;
  }
  if (typeof r.l === "string" && r.l.trim()) out.l = r.l.trim().slice(0, 80);
  if (r.t === "lv") {
    const ms = Number(r.ms);
    if (!Number.isFinite(ms) || ms < 0) return null;
    out.ms = Math.min(Math.round(ms), 30 * 60_000);
  }
  return out;
}

export type ViewAggregate = { visitor: string; day: string; path: string; page_kind: PageKind; views: number; seconds: number; first_at: string; last_at: string };
export type ActionRow = { relay_id: number; visitor: string; kind: "form" | "cta"; path: string; page_kind: PageKind; label: string | null; at: string };
export type Identification = { visitor: string; by: "form" | "click"; email?: string; clickId?: string; at: string };
export type VisitorSeen = { visitor: string; times: number[]; country: string | null };

export type Folded = {
  views: ViewAggregate[];
  actions: ActionRow[];
  identifications: Identification[];
  visitors: VisitorSeen[];
  /** Page views sent before consent (no visitor id), per day and page kind. */
  anonymous: { day: string; page_kind: PageKind; views: number }[];
  /** Highest event id seen. */
  upto: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const dayOf = (ms: number) => iso(ms).slice(0, 10);

/** Folds a batch of events (any order) into aggregates. Time on page goes to the page's views of that day. */
export function foldEvents(events: readonly RelayEvent[], rules: readonly PageRule[] = []): Folded {
  const views = new Map<string, ViewAggregate>();
  const anon = new Map<string, { day: string; page_kind: PageKind; views: number }>();
  const visitors = new Map<string, VisitorSeen>();
  const actions: ActionRow[] = [];
  const identifications: Identification[] = [];
  let upto = 0;
  for (const e of [...events].sort((x, y) => x.at - y.at || x.id - y.id)) {
    upto = Math.max(upto, e.id);
    const day = dayOf(e.at);
    const kind = pageKindOf(e.p, rules);
    if (!e.a) {
      const k = `${day}|${kind}`;
      const row = anon.get(k) ?? { day, page_kind: kind, views: 0 };
      row.views += 1;
      anon.set(k, row);
      continue;
    }
    const seen = visitors.get(e.a) ?? { visitor: e.a, times: [], country: null };
    seen.times.push(e.at);
    if (e.country) seen.country = e.country;
    visitors.set(e.a, seen);
    if (e.t === "pv" || e.t === "lv") {
      const k = `${e.a}|${day}|${e.p}`;
      const row = views.get(k) ?? { visitor: e.a, day, path: e.p, page_kind: kind, views: 0, seconds: 0, first_at: iso(e.at), last_at: iso(e.at) };
      if (e.t === "pv") row.views += 1;
      else row.seconds += Math.round((e.ms ?? 0) / 1000);
      row.last_at = iso(e.at);
      views.set(k, row);
    }
    if (e.t === "fm" || e.t === "ct") {
      // A form counts only with an email in it (that's what the script sends); the email is kept for identification only.
      if (e.t === "fm" && !e.em) continue;
      actions.push({ relay_id: e.id, visitor: e.a, kind: e.t === "fm" ? "form" : "cta", path: e.p, page_kind: kind, label: e.l ?? null, at: iso(e.at) });
    }
    if (e.t === "fm" && e.em) identifications.push({ visitor: e.a, by: "form", email: e.em, at: iso(e.at) });
    if (e.cid) identifications.push({ visitor: e.a, by: "click", clickId: e.cid, at: iso(e.at) });
  }
  return { views: [...views.values()], actions, identifications, visitors: [...visitors.values()], anonymous: [...anon.values()], upto };
}

/** Sessions in a visitor's new event times: a gap of 30 minutes or more (or none before) starts one. */
export function countSessions(times: readonly number[], lastSeen: number | null): number {
  let n = 0;
  let prev = lastSeen;
  for (const t of [...times].sort((a, b) => a - b)) {
    if (prev === null || t - prev >= 30 * 60_000) n += 1;
    prev = t;
  }
  return n;
}
