// Page titles and descriptions for search results: the rules a new one must
// pass (length, the searcher's own words, no invented claims) and a plain
// version written by code when AI isn't available.

import { injectionEcho, inventedQuantities } from "@climbos/plan/ai";
import type { BusinessDetails, TitleInput } from "../types";

export const TITLE_MIN = 50;
export const TITLE_MAX = 60;
export const DESCRIPTION_MIN = 120;
export const DESCRIPTION_MAX = 160;

const STOP = new Set(["the", "and", "for", "near", "with", "from", "your", "you", "best", "how", "what", "where", "who", "in", "of", "to", "a", "an", "me", "my", "is", "on", "at", "by"]);
const words = (s: string | null | undefined) => (s ?? "").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
const meaningful = (s: string) => words(s).filter((w) => w.length >= 3 && !STOP.has(w));

/** Claims a title may only make when the business's own words already do. */
const CLAIMS = /\b(best|#1|number one|top[- ]rated|award[- ]winning|cheapest|lowest price|guaranteed?|free|official|leading|no\.? ?1|certified|accredited|24\/7|same[- ]day)\b/i;

/** Everything a title may draw on: the page, its real searches and the business profile. */
export function sourceText(i: TitleInput): string {
  return [i.current.title, i.current.description, i.current.h1, ...i.queries.map((q) => q.query), i.business.name, i.business.offerings, i.business.customers, ...i.business.locations].filter(Boolean).join("\n");
}

export type TitleCheck = { ok: true; title: string; description: string } | { ok: false; reasons: string[] };

export function checkTitles(raw: { title: string; description: string }, i: TitleInput): TitleCheck {
  const title = raw.title.replace(/\s+/g, " ").trim();
  const description = raw.description.replace(/\s+/g, " ").trim();
  const reasons: string[] = [];
  if (title.length < TITLE_MIN || title.length > TITLE_MAX) reasons.push(`title is ${title.length} characters`);
  if (description.length < DESCRIPTION_MIN || description.length > DESCRIPTION_MAX) reasons.push(`description is ${description.length} characters`);
  if (/\{\{|\}\}|\[[A-Z _]+\]|<|>/.test(`${title} ${description}`)) reasons.push("placeholder or markup");
  const echo = injectionEcho(`${title}\n${description}`);
  if (echo) reasons.push(`echoes "${echo}"`);
  const source = sourceText(i);
  const invented = inventedQuantities(`${title}\n${description}`, { source });
  if (invented.length) reasons.push(`invented ${invented.slice(0, 3).join(", ")}`);
  const claim = CLAIMS.exec(`${title} ${description}`);
  if (claim && !new RegExp(`\\b${claim[0].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\b`, "i").test(source)) reasons.push(`claims "${claim[0]}"`);
  const top = i.queries.slice(0, 3).flatMap((q) => meaningful(q.query));
  if (top.length) {
    const have = new Set(meaningful(`${title} ${description}`));
    if (!top.some((w) => have.has(w) || have.has(w.replace(/s$/, "")) || have.has(`${w}s`))) reasons.push("doesn't use what people search for");
  }
  return reasons.length ? { ok: false, reasons } : { ok: true, title, description };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Cuts at a word boundary to at most `max` characters, without a dangling separator. */
export function fit(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.6 ? cut.slice(0, at) : s.slice(0, max)).replace(/[\s,;:|–-]+$/, "").trim();
}

const firstPhrase = (s: string | null | undefined) => (s ?? "").split(/[,;.\n]|\band\b/)[0]?.trim() ?? "";

/** The page's topic: its best search, else its heading, else the business's main offering. */
export function topicOf(i: TitleInput): string {
  const q = i.queries.find((x) => x.query.length >= 4 && x.query.length <= 40);
  if (q) return q.query;
  const h1 = i.current.h1?.trim();
  if (h1 && h1.length <= 45 && !/^(home|welcome)/i.test(h1)) return h1;
  return firstPhrase(i.business.offerings) || i.business.name;
}

/** A plain title and description from the page's topic, the place and the name. Only words climbOS already has. */
export function templateTitles(i: TitleInput): { title: string; description: string } {
  const b: BusinessDetails = i.business;
  const topic = cap(topicOf(i).replace(/\s+/g, " ").trim());
  const place = b.locations[0]?.split(",")[0]?.trim() ?? "";
  const withPlace = place && !topic.toLowerCase().includes(place.toLowerCase()) ? `${topic} in ${place}` : topic;
  const named = topic.toLowerCase().includes(b.name.toLowerCase()) ? withPlace : `${withPlace} | ${b.name}`;
  const title = fit(named.length <= TITLE_MAX ? named : withPlace, TITLE_MAX);
  const offer = b.offerings ? firstPhrase(b.offerings).toLowerCase() : topic.toLowerCase();
  const who = b.customers ? ` for ${firstPhrase(b.customers).toLowerCase()}` : "";
  const sentence = `${b.name} offers ${offer}${who}${place ? ` in ${place}` : ""}.`;
  const next = " See what we do and get in touch today.";
  const description = fit(sentence.length + next.length <= DESCRIPTION_MAX ? sentence + next : sentence, DESCRIPTION_MAX);
  return { title, description };
}

/** "Before (23): Home" lines for a fix brief. */
export const counted = (label: string, s: string | null) => `${label} (${(s ?? "").length} characters): ${s || "none"}`;
