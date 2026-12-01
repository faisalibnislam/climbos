// Leadership changes from a company's own team page, over time
// (docs/intelligence-plan.md step 2): executives (C-level, presidents,
// managing directors and VPs) appearing on or disappearing from the page.
//
// Only the role is kept: a person is remembered between checks as a short
// one-way hash of their normalised name (with the company's domain), so a
// change can be seen without storing who it is. The first check is a
// baseline. Someone is "gone" only after TEAM_STOP_AFTER_MISSES checks in a row
// without them, and a page that suddenly lists none of its executives, or
// loses most of them at once, is treated as a redesign rather than a wave of
// departures.

import { createHash } from "@climbos/platform/crypto";
import type { SignalDraft } from "../hiring";

export type ExecLevel = "c_level" | "president" | "vp";

const C_LEVEL: [RegExp, string][] = [
  [/\b(ceo|chief executive( officer)?)\b/i, "Chief Executive Officer"],
  [/\b(cfo|chief financial officer|chief finance officer)\b/i, "Chief Financial Officer"],
  [/\b(coo|chief operating officer|chief operations officer)\b/i, "Chief Operating Officer"],
  [/\b(cto|chief technology officer|chief technical officer)\b/i, "Chief Technology Officer"],
  [/\b(cmo|chief marketing officer)\b/i, "Chief Marketing Officer"],
  [/\b(cro|chief revenue officer)\b/i, "Chief Revenue Officer"],
  [/\b(cio|chief information officer)\b/i, "Chief Information Officer"],
  [/\b(ciso|chief information security officer|chief security officer)\b/i, "Chief Information Security Officer"],
  [/\b(cpo|chief product officer)\b/i, "Chief Product Officer"],
  [/\b(chro|chief people officer|chief human resources officer)\b/i, "Chief People Officer"],
  [/\b(cdo|chief data officer|chief digital officer)\b/i, "Chief Data or Digital Officer"],
  [/\b(cso|chief sales officer|chief strategy officer)\b/i, "Chief Sales or Strategy Officer"],
  [/\bchief [a-z]+ officer\b/i, ""],
];

/** The executive level and a plain role label for a title; null for anyone else. */
export function execRole(title: string | null | undefined): { level: ExecLevel; role: string } | null {
  const t = (title ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 120) return null;
  // Assistants and executive assistants to an executive are not executives.
  if (/\b(assistant|associate|deputy|intern|ea to|pa to)\b/i.test(t)) return null;
  for (const [re, label] of C_LEVEL) {
    const m = re.exec(t);
    if (m) return { level: "c_level", role: label || m[0].replace(/\b\w/g, (c) => c.toUpperCase()) };
  }
  if (/\b(managing director)\b/i.test(t)) return { level: "c_level", role: "Managing Director" };
  if (/\bpresident\b/i.test(t) && !/\bvice[- ]president\b/i.test(t)) return { level: "president", role: "President" };
  const vp = /\b(?:s?vp|e?vp|senior vice[- ]president|executive vice[- ]president|vice[- ]president)\b(?:\s*(?:,|of|-|–)?\s*([a-z][a-z &/]{2,40}))?/i.exec(t);
  if (vp) {
    const area = vp[1]?.trim().replace(/\s+(and|at|for)$/i, "");
    return { level: "vp", role: `VP${area ? ` of ${area.replace(/\b\w/g, (c) => c.toUpperCase())}` : ""}` };
  }
  return null;
}

/** A person between checks: their name's hash, never the name. */
export type TeamExec = { h: string; role: string; level: ExecLevel; missing?: number };
export type TeamState = { execs: TeamExec[]; people: number; at: string };

export const nameHash = (name: string, domain: string) =>
  createHash("sha256").update(`${domain.toLowerCase()}\u0000${name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim()}`).digest("hex").slice(0, 16);

/** The executives among the people a team page lists (names hashed). */
export function teamExecs(people: readonly { name: string; role: string | null }[], domain: string): TeamExec[] {
  const out = new Map<string, TeamExec>();
  for (const p of people) {
    const r = execRole(p.role);
    if (!r || !p.name.trim()) continue;
    const h = nameHash(p.name, domain);
    if (!out.has(h)) out.set(h, { h, role: r.role, level: r.level });
  }
  return [...out.values()].slice(0, 60);
}

export const TEAM_STOP_AFTER_MISSES = 2;

/**
 * Compares today's executives with the last state. New people with an
 * executive title (or someone moving into one) are a signal; someone missing
 * for TEAM_STOP_AFTER_MISSES checks in a row is a departure.
 */
export function teamChanges(prev: TeamState | null, now: TeamExec[], opts: { at: string; url: string | null; peopleNow: number }): { signals: SignalDraft[]; state: TeamState } {
  const day = opts.at.slice(0, 10);
  // Nothing readable today: keep the last state as it was.
  if (prev && prev.execs.length && !now.length) return { signals: [], state: { ...prev, at: opts.at } };
  if (!prev) return { signals: [], state: { execs: now, people: opts.peopleNow, at: opts.at } };
  const before = new Map(prev.execs.map((e) => [e.h, e]));
  const seen = new Set(now.map((e) => e.h));
  const signals: SignalDraft[] = [];
  const base = { kind: "leadership" as const, eventAt: opts.at, source: "team_page", sourceUrl: opts.url };
  for (const e of now) {
    const was = before.get(e.h);
    if (was && was.role === e.role) continue;
    const promoted = !!was;
    signals.push({
      ...base,
      title: promoted ? `Now listed as ${e.role} on their team page (was ${was!.role})` : `New ${e.role} on their team page`,
      reason: promoted ? `Executive role change: ${e.role}` : `New ${e.role}`,
      detail: { role: e.role, level: e.level, change: promoted ? "role_change" : "joined", previous_role: was?.role ?? null },
      strength: e.level === "vp" ? 0.7 : 0.8,
      dedupeKey: `team:${promoted ? "role" : "join"}:${e.h}:${e.role.toLowerCase()}`,
    });
  }
  const vanished = prev.execs.filter((e) => !seen.has(e.h));
  // Most of the leadership gone at once (three or more): a redesign or a page we read differently, not news.
  const redesign = vanished.length >= 3 && vanished.length > prev.execs.length / 2;
  const kept: TeamExec[] = [...now];
  for (const e of vanished) {
    if (redesign) {
      kept.push(e);
      continue;
    }
    const missing = (e.missing ?? 0) + 1;
    if (missing >= TEAM_STOP_AFTER_MISSES) {
      signals.push({
        ...base,
        title: `${e.role} no longer on their team page`,
        reason: `${e.role} left`,
        detail: { role: e.role, level: e.level, change: "left" },
        strength: e.level === "vp" ? 0.6 : 0.7,
        dedupeKey: `team:left:${e.h}:${day}`,
      });
      continue;
    }
    kept.push({ ...e, missing });
  }
  return { signals, state: { execs: kept.slice(0, 80), people: opts.peopleNow, at: opts.at } };
}

export const describeTeam = (execs: readonly TeamExec[]) =>
  execs.length ? `${execs.length} executive${execs.length === 1 ? "" : "s"} on their team page (${[...new Set(execs.map((e) => e.role))].slice(0, 4).join(", ")}).` : "No executives listed on their team page.";
