import { DEPARTMENTS, SENIORITIES, type Department, type Seniority } from "../clean/titles";
import { INDUSTRIES } from "../clean/industries";
import { stateCode } from "../clean/places";
import { industryDescriptions } from "../models/industries";
import { labelledTitles, type TitleLabel } from "../models/titles";
import { nearest } from "../models/vectors";
import { placeCountry } from "./places";
import { fold } from "./text";
import type { CleanModels, PlaceSuggestion } from "./types";

// The model steps of the pass, each on distinct values in batches:
//   titles     e5: the nearest of ~4,600 labelled titles (its department; its level only when very near)
//   industries e5: the nearest standard industry by its name and other spellings
//   places     GLiNER: city, state and country spans in the text, each checked against the place lists
//   companies  e5: two names with the same domain that the rules couldn't call the same
//   junk       GLiNER: a name the rules call junk that reads as a person's name is let go
//   residue    Qwen (16 GB Macs and up): JSON constrained to the field's own values, for the few
//              values still ambiguous; a place part it returns must be in the text it was given.

export type TitleGuess = { department: Department; seniority: Seniority; score: number; margin: number; nearest: string };

/** Titles by the nearest labelled title (vectors of the labelled set are worked out once per instance). */
export class TitleE5 {
  private labels: TitleLabel[] = labelledTitles();
  private vectors: number[][] | null = null;
  constructor(private models: CleanModels) {}

  async guess(titles: string[]): Promise<TitleGuess[]> {
    if (!titles.length) return [];
    this.vectors ??= await this.models.embed(this.labels.map((l) => `query: ${l.title}`));
    const asked = await this.models.embed(titles.map((t) => `query: ${t}`));
    const out: TitleGuess[] = [];
    for (const [i, v] of asked.entries()) {
      // ~4,600 labelled titles a query: a pause every 16 queries, so the engine's thread answers what's waiting.
      if (i && i % 16 === 0) await pause();
      const top = nearest(v, this.vectors!, 8);
      const best = top[0]!;
      const label = this.labels[best.index]!;
      // How far ahead of the nearest title of another department.
      const other = top.find((t) => this.labels[t.index]!.department !== label.department);
      out.push({ department: label.department, seniority: label.seniority, score: round(best.score), margin: round(best.score - (other?.score ?? 0)), nearest: label.title });
    }
    return out;
  }
}

export type IndustryGuess = { industry: string; score: number; margin: number; top: string[] };

export class IndustryE5 {
  private names = industryDescriptions();
  private vectors: number[][] | null = null;
  constructor(private models: CleanModels) {}

  async guess(texts: string[]): Promise<IndustryGuess[]> {
    if (!texts.length) return [];
    this.vectors ??= await this.models.embed(this.names.map((n) => `passage: ${n.text}`));
    const asked = await this.models.embed(texts.map((t) => `query: ${t}`));
    return asked.map((v) => {
      const top = nearest(v, this.vectors!, 5);
      const [a, b] = top;
      return { industry: this.names[a!.index]!.name, score: round(a!.score), margin: round(a!.score - (b?.score ?? 0)), top: top.map((t) => this.names[t.index]!.name) };
    });
  }
}

/** Cosine similarity of name pairs by e5 (unit vectors, so the dot product). */
export async function nameSimilarity(models: CleanModels, pairs: { a: string; b: string }[]): Promise<number[]> {
  if (!pairs.length) return [];
  const v = await models.embed(pairs.flatMap((p) => [`query: ${p.a}`, `query: ${p.b}`]));
  return pairs.map((_, i) => round(dot(v[2 * i]!, v[2 * i + 1]!)));
}

export type PlaceGuess = { suggestion: PlaceSuggestion; score: number };

const PLACE_LABELS = ["city", "state or province", "country"];

/** A place read by GLiNER: each span checked (a country must be a known country, a state a known state); null when nothing usable. */
export async function placeByGliner(models: CleanModels, text: string): Promise<PlaceGuess | null> {
  const ents = await models.extractEntities(text, PLACE_LABELS, 0.3);
  let city: string | null = null;
  let state: string | null = null;
  let country: string | null = null;
  const scores: number[] = [];
  for (const e of [...ents].sort((a, b) => b.score - a.score)) {
    const t = e.text.trim();
    if (!t || /\d/.test(t)) continue;
    if (e.label === "country" && !country) {
      const c = placeCountry(t) ?? stateCode(t)?.country ?? null;
      if (c) (country = c), scores.push(e.score);
    } else if (e.label === "state or province" && !state) {
      const s = stateCode(t);
      if (s) {
        state = s.code;
        country ??= s.country;
        scores.push(e.score);
      }
    } else if (e.label === "city" && !city && !placeCountry(t)) {
      city = t;
      scores.push(e.score);
    }
  }
  if (!city && !state && !country) return null;
  return { suggestion: { city, state, country }, score: round(scores.reduce((a, b) => a + b, 0) / scores.length) };
}

/** True when GLiNER reads the whole name as a person's name (the junk rules then let it go). */
export async function readsAsPerson(models: CleanModels, name: string): Promise<number> {
  const ents = await models.extractEntities(name, ["person"], 0.3);
  const covered = ents.filter((e) => e.label === "person").reduce((n, e) => n + (e.end - e.start), 0);
  const best = Math.max(0, ...ents.map((e) => e.score));
  return covered >= name.trim().length * 0.8 ? round(best) : 0;
}

// ------------------------------------------------------------ Qwen for the residue

const SYSTEM = "You sort business directory values. Answer only with the JSON asked for. When you can't tell, say so with null or \"none\"; never guess a value that isn't supported by the text.";

export async function titleByQwen(models: CleanModels, title: string): Promise<{ department: Department; seniority: Seniority } | null> {
  const r = await models.generateJson<{ department: string; seniority: string }>(
    `Job title: ${JSON.stringify(title)}\nWhich department does this person work in, and at what level? Use "other" for the department when the title names no area of work.`,
    { type: "object", properties: { department: { enum: [...DEPARTMENTS] }, seniority: { enum: [...SENIORITIES] } }, required: ["department", "seniority"] },
    { system: SYSTEM, maxTokens: 60 },
  );
  if (!r || !(DEPARTMENTS as readonly string[]).includes(r.department) || !(SENIORITIES as readonly string[]).includes(r.seniority) || r.department === "other") return null;
  return { department: r.department as Department, seniority: r.seniority as Seniority };
}

export async function industryByQwen(models: CleanModels, text: string, shortlist: string[]): Promise<string | null> {
  const options = shortlist.length ? shortlist : INDUSTRIES.map((i) => i.name);
  const r = await models.generateJson<{ industry: string }>(
    `A company's industry, as a file wrote it: ${JSON.stringify(text)}\nWhich of these is it? Answer "none" when none fits.\n${options.map((o) => `- ${o}`).join("\n")}`,
    { type: "object", properties: { industry: { enum: [...options, "none"] } }, required: ["industry"] },
    { system: SYSTEM, maxTokens: 40 },
  );
  return r && options.includes(r.industry) ? r.industry : null;
}

/** A place split by Qwen; every part must be in the text (a country may also come from a state it names). */
export async function placeByQwen(models: CleanModels, text: string): Promise<PlaceSuggestion | null> {
  const r = await models.generateJson<{ city: string | null; state: string | null; country: string | null }>(
    `A location as a contact file wrote it: ${JSON.stringify(text)}\nSplit it into city, state or province, and country, copying each part as written. Use null for a part the text doesn't give. Leave out streets, house numbers and postcodes.`,
    {
      type: "object",
      properties: { city: { type: ["string", "null"] }, state: { type: ["string", "null"] }, country: { type: ["string", "null"] } },
      required: ["city", "state", "country"],
    },
    { system: SYSTEM, maxTokens: 80 },
  );
  if (!r) return null;
  const inText = (s: string | null) => !!s && fold(text).includes(fold(s).trim()) && !/\d/.test(s);
  const city = inText(r.city) ? r.city!.trim() : null;
  const st = inText(r.state) ? stateCode(r.state) : null;
  const country = inText(r.country) ? placeCountry(r.country!) : (st?.country ?? null);
  if (!city && !st && !country) return null;
  return { city, state: st?.code ?? null, country };
}

/** Gives the event loop a turn (works in Node and in a window). */
const pause = () => new Promise<void>((r) => setTimeout(r, 0));
const round = (x: number) => Math.round(x * 1000) / 1000;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
