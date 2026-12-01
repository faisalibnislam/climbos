import { departmentOfTitle, seniorityOfTitle } from "../clean/titles";
import { looksLikeName } from "../extract";
import { joinedText, pageText } from "./text";
import type { Entity, LocalModels, ModelSource } from "./types";

// People on thin team pages (stage 2b). The rules (extract.ts) read a page
// first. When a team or about page yields fewer people than it has name-like
// headings or lines, GLiNER reads the page text for people and job titles; if
// that is still thin and the page is short enough, Qwen lists {name, title} as
// JSON. Every person a model finds carries its source and confidence, and a
// name must appear in the page text as written (no invented people).

export type ModelPerson = { name: string; role: string | null; foundOn: string; source: ModelSource; confidence: number };
export type PagePeopleInput = { url: string; html: string };
export type RulesPerson = { name: string; role: string | null; foundOn: string };

export type PeopleOptions = {
  /** GLiNER's span threshold (default 0.4) and the person score kept (default 0.5). */
  spanThreshold?: number;
  personThreshold?: number;
  /** Use Qwen when GLiNER is still thin (needs the tier's language model). */
  useLlm?: boolean;
  /** Longest page text Qwen reads (characters, default 7,000: about 2,000 tokens). */
  llmMaxChars?: number;
  /** The company's name: a "person" that is the company ("Bob Harvey Roofing") is dropped. */
  companyName?: string | null;
};

export type PeopleOutcome = {
  /** People the rules missed. */
  added: ModelPerson[];
  /** Titles for people the rules found without one, by lower-case name. */
  roles: Map<string, { role: string; source: ModelSource; confidence: number }>;
  /** Pages the models read, and which. */
  read: { url: string; gliner: boolean; qwen: boolean; nameLike: number; rules: number }[];
};

/** A person's name for matching (no accents, case or punctuation). */
export const personKey = (name: string) =>
  name
    .replace(/^(?:(?:mr|mrs|ms|miss|mx|dr|prof|sir|dame|rev|hon)\.?\s+)+/i, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const TEAM_SEGMENT = /^(team|teams|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|leadership-team|management|management-team|board|board-of-directors|directors|founders?|partners|our-partners|attorneys|lawyers|professionals|experts|advisors|advisers|governance|executives?|executive-team|crew|equipo|equipe|equipa|nosotros|wir|ueber-uns|uber-uns|team-und-kontakt|ansprechpartner|medewerkers|over-ons|organisation|organization|who-we-are|our-story)$/i;
const ABOUT_SEGMENT = /^(about|about-us|aboutus|company|qui-sommes-nous|chi-siamo|quienes-somos|sobre|sobre-nos|uber|ueber|om-oss|om-os|meista|impressum|imprint|contact|contact-us|kontakt)$/i;

/** "team" for a team, people or leadership page, "about" for about, company, contact and imprint pages, else null. */
export function peoplePageKind(url: string): "team" | "about" | null {
  let segs: string[];
  try {
    segs = new URL(url).pathname.split("/").filter(Boolean).map((s) => s.replace(/\.(html?|php|aspx?)$/i, ""));
  } catch {
    return null;
  }
  if (segs.some((s) => TEAM_SEGMENT.test(s) || /(^|-)(team|people|leadership|staff|partners|attorneys|board)(-|$)/i.test(s))) return "team";
  if (segs.some((s) => ABOUT_SEGMENT.test(s) || /^about-/i.test(s))) return "about";
  return null;
}

/** Names worth counting: headings and short lines that read as a person's name. */
export function nameLikeCount(html: string): number {
  const t = pageText(html);
  const names = new Set<string>();
  for (const h of t.headings) {
    const n = h.length <= 60 ? looksLikeName(h) : null;
    if (n) names.add(personKey(n));
  }
  for (const l of t.lines) {
    const n = l.length <= 40 ? looksLikeName(l) : null;
    if (n) names.add(personKey(n));
  }
  return names.size;
}

/** Each person span with the job title next to it: the nearest one after (within 160 characters), else before (80). */
export function pairTitles(entities: Entity[]): { person: Entity; title: Entity | null }[] {
  const sorted = [...entities].sort((a, b) => a.start - b.start);
  const persons = sorted.filter((e) => e.label === "person");
  const titles = sorted.filter((e) => e.label === "job title");
  const used = new Set<Entity>();
  return persons.map((p, i) => {
    const next = persons[i + 1]?.start ?? Infinity;
    const prev = persons[i - 1]?.end ?? -Infinity;
    const after = titles.find((t) => !used.has(t) && t.start >= p.end && t.start - p.end <= 160 && t.start < next);
    const before = [...titles].reverse().find((t) => !used.has(t) && t.end <= p.start && p.start - t.end <= 80 && t.end > prev);
    const title = after ?? before ?? null;
    if (title) used.add(title);
    return { person: p, title };
  });
}

/** A quote's author ("— Oscar Wilde", or the line after a closing quote mark), not a member of staff. */
export function quotedAuthor(text: string, start: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const before = text.slice(lineStart, start).trim();
  if (/^[-–—~―]+$/.test(before)) return true;
  const prevEnd = lineStart - 1;
  const prev = prevEnd > 0 ? text.slice(text.lastIndexOf("\n", prevEnd - 1) + 1, prevEnd).trim() : "";
  return /["”»“]$/.test(prev) && prev.length > 40;
}

/** A review's author: the next line says when ("2 weeks ago") or rates ("5 stars"). */
export function reviewAuthor(text: string, end: number): boolean {
  const nl = text.indexOf("\n", end);
  if (nl < 0) return false;
  const next = text.slice(nl + 1, text.indexOf("\n", nl + 1) < 0 ? undefined : text.indexOf("\n", nl + 1)).trim();
  return next.length < 40 && (/\bago\b|\bstars?\b|★|⭐|\breview(ed)?\b|^\d{1,2}\/\d{1,2}\/\d{2,4}$/i.test(next));
}

/** First and last name words, for matching "Martin Larsen" with "Martin Nørkjær Larsen". */
const ends = (k: string) => {
  const w = k.split(" ");
  return w.length >= 2 ? `${w[0]} ${w[w.length - 1]}` : k;
};

/** A "name" that reads as a job title or holds one ("Veterinary Technician Katelynn"). */
export function titleInName(name: string): boolean {
  return departmentOfTitle(name) !== "other" || seniorityOfTitle(name) !== "staff";
}

/** The line of `text` holding the span start..end. */
export function lineAround(text: string, start: number, end: number): string {
  const a = text.lastIndexOf("\n", start - 1) + 1;
  const b = text.indexOf("\n", end);
  return text.slice(a, b < 0 ? text.length : b);
}

const LLM_SCHEMA = {
  type: "object",
  properties: {
    people: {
      type: "array",
      maxItems: 60,
      items: { type: "object", properties: { name: { type: "string", maxLength: 80 }, title: { type: "string", maxLength: 120 } }, required: ["name", "title"] },
    },
  },
  required: ["people"],
};

const LLM_SYSTEM =
  "You read a company's web page and list the people it presents as part of the company (staff, founders, partners, executives, board members, advisors), each with the job title shown for them. Leave out customers, testimonial authors, investors' portfolio founders and people only mentioned in passing. Copy names and titles exactly as written; use an empty title when none is shown. Never invent anyone.";

export async function findPeopleWithModels(models: LocalModels, pages: PagePeopleInput[], rules: RulesPerson[], opts: PeopleOptions = {}): Promise<PeopleOutcome> {
  const spanThreshold = opts.spanThreshold ?? 0.4;
  const personThreshold = opts.personThreshold ?? 0.5;
  const llmMaxChars = opts.llmMaxChars ?? 7000;
  const known = new Set(rules.map((p) => personKey(p.name)));
  const knownEnds = new Set(rules.map((p) => ends(personKey(p.name))));
  const company = opts.companyName ? personKey(opts.companyName) : "";
  const roleless = new Map(rules.filter((p) => !p.role).map((p) => [personKey(p.name), p]));
  const out: PeopleOutcome = { added: [], roles: new Map(), read: [] };
  if (!models.has.entities && !(opts.useLlm && models.has.llm)) return out;

  for (const page of pages) {
    const kind = peoplePageKind(page.url);
    if (!kind) continue;
    const nameLike = nameLikeCount(page.html);
    const onPage = rules.filter((p) => p.foundOn === page.url).length;
    if (onPage >= nameLike) continue;
    const text = joinedText(pageText(page.html), 30_000);
    if (!text) continue;
    const textKey = personKey(text);
    const read = { url: page.url, gliner: false, qwen: false, nameLike, rules: onPage };
    out.read.push(read);
    let found = 0;
    const add = (rawName: string, rawTitle: string | null, source: ModelSource, confidence: number) => {
      // On about pages (and in running text anywhere) a name without a title is usually someone mentioned, not staff.
      if (!rawTitle?.trim() && kind === "about") return;
      const name = looksLikeName(rawName);
      if (!name || !textKey.includes(personKey(name)) || titleInName(name)) return;
      const k = personKey(name);
      if (company && (k === company || k.includes(company) || company.includes(k))) return;
      const role = rawTitle?.replace(/\s+/g, " ").trim().slice(0, 120) || null;
      if (known.has(k) || knownEnds.has(ends(k))) {
        if (role && roleless.has(k) && !out.roles.has(k)) out.roles.set(k, { role, source, confidence });
        return;
      }
      known.add(k);
      knownEnds.add(ends(k));
      found++;
      out.added.push({ name, role, foundOn: page.url, source, confidence: Math.round(confidence * 100) / 100 });
    };

    if (models.has.entities) {
      read.gliner = true;
      const entities = await models.extractEntities(text, ["person", "job title"], spanThreshold);
      for (const { person, title } of pairTitles(entities)) {
        if (person.score < personThreshold || quotedAuthor(text, person.start) || reviewAuthor(text, person.end)) continue;
        // A name with no title next to it counts only on a short line of its own (a card), not inside a sentence.
        if (!title && lineAround(text, person.start, person.end).length > 60) continue;
        add(person.text, title?.text ?? null, "gliner", person.score);
      }
    }
    if (opts.useLlm && models.has.llm && onPage + found < nameLike / 2 && text.length <= llmMaxChars) {
      read.qwen = true;
      const r = await models.generateJson<{ people?: { name?: string; title?: string }[] }>(`Page: ${page.url}\n\n${text}`, LLM_SCHEMA, { system: LLM_SYSTEM, maxTokens: 1200 });
      for (const p of r?.people ?? []) if (p.name) add(p.name, p.title ?? null, "qwen", 0.6);
    }
  }
  return out;
}
