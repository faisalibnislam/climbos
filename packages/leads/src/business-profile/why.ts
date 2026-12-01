// "Why suggested": one short line naming the parts of the business profile a
// suggestion matches, shown in lists and detail views:
//   "Matches your buyers: logistics, 51–200 staff, Canada · Hiring: operations
//    (a trigger you chose) · Mentions "spreadsheets" (a pain you solve)"
// Built only from what was matched; nothing is guessed. Safe in the browser.

import { EMPLOYEE_BANDS } from "../clean/sizes";
import { placeMatches, type ScoreReason } from "../score";
import { buyerRoleMatch, industryMatches, signalRelevance, type ProfileTargets, type SignalForProfile } from "./targets";
import type { Topic } from "../intel/topics";

export type WhyPart = { kind: "buyers" | "buyer_role" | "trigger" | "pain" | "offer" | "keyword" | "competitor" | "tech" | "excluded"; text: string };
export type Why = { parts: WhyPart[]; text: string };

export type WhyCompany = {
  category?: string | null;
  industryText?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  address?: string | null;
  employees?: number | null;
  /** Contacts' titles, for "Has a buyer: Operations Director". */
  titles?: readonly (string | null)[];
  /** The stored fit reasons, when there are any (the "excluded" line and the tech gap are read from them). */
  reasons?: readonly Pick<ScoreReason, "factor" | "text" | "points">[] | null;
};

const MAX_PARTS = 3;

/** The buyer facts a company matches: its industry, size band and place, each as the profile words it. */
export function buyerMatches(t: ProfileTargets, c: WhyCompany): string[] {
  const out: string[] = [];
  const ind = t.industries.find((x) => industryMatches(x, c));
  if (ind) out.push(ind.raw);
  if (c.employees && c.employees > 0 && t.sizes.length) {
    const band = EMPLOYEE_BANDS.find((b) => t.sizes.includes(b.id) && c.employees! >= b.min && (b.max === null || c.employees! <= b.max));
    if (band) out.push(`${band.label} staff`);
  }
  const place = t.places.find((p) => placeMatches(p, c.city, c.region, c.country, c.address));
  if (place) out.push(place);
  return out;
}

const joinParts = (parts: readonly WhyPart[]) => parts.map((p) => p.text).join(" · ");

/** Why a company is suggested (Find results, Companies sorted by fit, the Overview's cards). */
export function whyCompany(t: ProfileTargets, c: WhyCompany, signals: readonly SignalForProfile[] = [], topicsById: ReadonlyMap<string, Topic> = new Map()): Why {
  const excluded = c.reasons?.find((r) => r.factor === "excluded");
  if (excluded) return { parts: [{ kind: "excluded", text: excluded.text.replace(/ \(your business profile\), so it isn't suggested\.$/, "") }], text: excluded.text };
  const parts: WhyPart[] = [];
  const buyers = buyerMatches(t, c);
  if (buyers.length) parts.push({ kind: "buyers", text: `Matches your buyers: ${buyers.join(", ")}` });
  // The strongest signal's own reason (trigger, pain, offer), once per kind of reason.
  const seen = new Set<string>();
  const ranked = signals.map((s) => ({ s, r: signalRelevance(t, s, topicsById) })).filter((x) => x.r.value > 0).sort((a, b) => b.r.value - a.r.value);
  for (const { r } of ranked) {
    for (const p of signalParts(r.matched)) {
      if (seen.has(p.kind) || parts.length >= MAX_PARTS) continue;
      seen.add(p.kind);
      parts.push(p);
    }
  }
  const role = (c.titles ?? []).map((x) => ({ x, r: buyerRoleMatch(t, x) })).find((y) => y.r);
  if (role && parts.length < MAX_PARTS) parts.push({ kind: "buyer_role", text: `Has a buyer you target: ${role.x}` });
  const gap = c.reasons?.find((r) => r.factor === "tech" && /a gap you fill/.test(r.text));
  if (gap && parts.length < MAX_PARTS) parts.push({ kind: "tech", text: gap.text.replace(/\.$/, "") });
  return { parts, text: joinParts(parts) };
}

function signalParts(m: ReturnType<typeof signalRelevance>["matched"]): WhyPart[] {
  const out: WhyPart[] = [];
  if (m.trigger) out.push({ kind: "trigger", text: `${m.trigger} (a trigger you chose)` });
  if (m.pain) out.push({ kind: "pain", text: `Mentions "${m.pain}" (a pain you solve)` });
  else if (m.keyword) out.push({ kind: "keyword", text: `Mentions "${m.keyword}" (your keyword)` });
  if (m.offer) out.push({ kind: "offer", text: `About ${m.offer} (what you sell)` });
  if (m.competitor) out.push({ kind: "competitor", text: `Names ${m.competitor} (a competitor)` });
  return out;
}

/** Why a signal is relevant (Leads › Signals, Intent, alerts). Empty when it matches nothing in the profile. */
export function whySignal(t: ProfileTargets, s: SignalForProfile, topicsById: ReadonlyMap<string, Topic> = new Map()): Why {
  const parts = signalParts(signalRelevance(t, s, topicsById).matched).slice(0, MAX_PARTS);
  return { parts, text: joinParts(parts) };
}

/** Why an opportunity: its company's buyer match, then the evidence's reasons. */
export function whyOpportunity(t: ProfileTargets, c: WhyCompany, evidence: readonly SignalForProfile[], topicsById: ReadonlyMap<string, Topic> = new Map()): Why {
  return whyCompany(t, c, evidence, topicsById);
}

/** Why a tender or a public post matches: the profile words it names. */
export function whyText(t: ProfileTargets, text: string, kind = "tender"): Why {
  return whySignal(t, { id: "", kind, text, topicId: null });
}
