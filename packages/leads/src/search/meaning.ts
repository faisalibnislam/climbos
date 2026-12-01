// Meaning-based matching (docs/intelligence-reference.md "Search"): e5
// vectors of *distinct values* (job titles, industries, topic names, tender
// titles, signal texts), never one per Directory person. A role described in
// words ("people who run IT") becomes the nearest job titles above a
// similarity floor, as one editable chip ("Title like: IT leadership (14
// titles)") that is an `in (...)` filter on titles. Words the rules didn't
// know ("plumbers", "Zahnärzte") are offered as titles or an industry by
// meaning, and asked.

import { chipId, type Ambiguity, type Chip, type ParseResult } from "./types";
import { fieldsFor } from "./pages";

/** The kinds of value the Mac keeps vectors for. */
export const VALUE_KINDS = ["title", "industry", "topic", "tender", "signal", "page"] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export type NearestValue = { value: string; score: number };
/** The engine's nearest values (models.values_search), one list per query, best first. */
export type Nearest = (kind: ValueKind, queries: string[], opts: { k: number; floor: number }) => Promise<NearestValue[][]>;

/**
 * Floors, set on the labelled sets in packages/leads/quality/search (title
 * expansion precision; see docs/intelligence-reference.md "Search" for the
 * table). Cosine of e5-small "query:" vectors, int8.
 */
export const MEANING = {
  /** A role in words: titles at least this close join the chip. */
  titleFloor: 0.9,
  /** Only titles at most this much less similar than the best one. */
  titleBand: 0.05,
  /** At most this many titles in one chip. */
  maxTitles: 60,
  /** Fewer than this and the rules' reading stays. */
  minTitles: 2,
  /** Unknown words: offered as titles when the best is at least this close. */
  unknownTitleFloor: 0.9,
  /** Unknown words: offered as an industry when the best is at least this close. */
  industryFloor: 0.88,
} as const;

/** A role chip's text for e5: titles read like "Head of IT", so "IT leadership" is asked as that; "payroll" as it is. */
export const roleQuery = (summary: string) => {
  const m = /^(.+) leadership$/i.exec(summary.trim());
  return m ? `Head of ${m[1]}` : summary.trim();
};

/** Adds meaning to a reading: role chips replace the rules' fallback, unknown words get asked. */
export async function addMeaning(result: ParseResult, nearest: Nearest, floors: Partial<Record<keyof typeof MEANING, number>> = {}): Promise<ParseResult> {
  const f = { ...MEANING, ...floors };
  if (!result.meaning.length) return result;
  const fields = fieldsFor(result.page);
  let chips = [...result.chips];
  const ambiguities: Ambiguity[] = [...result.ambiguities];
  let used = false;
  const roles = result.meaning.filter((m) => m.kind === "role");
  if (roles.length && fields.has("title_like")) {
    const found = await nearest("title", roles.map((r) => roleQuery(r.summary)), { k: f.maxTitles, floor: f.titleFloor });
    roles.forEach((r, i) => {
      const all = found[i] ?? [];
      const hits = all.filter((h) => h.score >= (all[0]?.score ?? 0) - f.titleBand);
      if (hits.length < f.minTitles) return;
      used = true;
      const values = hits.map((h) => h.value);
      const chip: Chip = {
        id: chipId("title_like", values),
        field: "title_like",
        values,
        labels: values.slice(0, 8),
        summary: r.summary,
        span: r.span,
        confidence: Math.min(0.95, hits[0]!.score),
        source: "meaning",
      };
      chips = [...chips.filter((c) => !r.replaces.includes(c.id)), chip];
    });
  }
  const unknown = result.meaning.find((m) => m.kind === "unknown");
  if (unknown) {
    const [titles, industries] = await Promise.all([
      fields.has("title_like") ? nearest("title", [unknown.text], { k: 30, floor: f.unknownTitleFloor }) : Promise.resolve([[]]),
      fields.has("industry") ? nearest("industry", [unknown.text], { k: 1, floor: f.industryFloor }) : Promise.resolve([[]]),
    ]);
    const t = titles[0] ?? [];
    const ind = industries[0]?.[0];
    const choices: Ambiguity["choices"] = [];
    const id = `meaning:${unknown.span.join("-")}`;
    if (t.length) {
      const values = t.map((h) => h.value);
      const chip: Chip = { id: chipId("title_like", values), field: "title_like", values, labels: values.slice(0, 8), summary: unknown.text, span: unknown.span, confidence: t[0]!.score, source: "meaning" };
      choices.push({ id: `${id}:t`, label: `Titles like “${unknown.text}” (${values.length})`, chips: [chip] });
    }
    if (ind) {
      const chip: Chip = { id: chipId("industry", [ind.value]), field: "industry", values: [ind.value], labels: [ind.value], span: unknown.span, confidence: ind.score, source: "meaning" };
      const entry = { id: `${id}:i`, label: `Industry: ${ind.value}`, chips: [chip] };
      // The closer of the two goes first.
      if (t.length && ind.score > t[0]!.score) choices.unshift(entry);
      else choices.push(entry);
    }
    if (choices.length) {
      used = true;
      choices.push({ id: `${id}:kw`, label: `Keyword “${unknown.text}”`, chips: [], keywords: unknown.text });
      ambiguities.push({ id, span: unknown.span, text: unknown.text, question: `Did you mean ${choices[0]!.label.toLowerCase().replace(/^titles/, "job titles")}?`, choices });
    }
  }
  if (!used) return result;
  return { ...result, chips, ambiguities, by: [...new Set([...result.by, "meaning" as const])] };
}

/** A title chip as people read it: "Title like: IT leadership (14 titles)". */
export function chipText(c: Pick<Chip, "field" | "values" | "labels" | "summary">, fieldLabel: string): string {
  if (c.field === "title_like") return `${fieldLabel}: ${c.summary ?? c.labels[0] ?? ""} (${c.values.length || c.labels.length} ${c.values.length === 1 ? "title" : "titles"})`;
  return `${fieldLabel}: ${c.labels.join(", ")}`;
}
