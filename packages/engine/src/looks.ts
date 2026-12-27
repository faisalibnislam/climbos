// Quick looks: a logo, a name, a slogan, a poster or a first screen is there for a moment and then gone. What a test of one is made of, and what a report counts.
import shared from "../shared/looks.json" with { type: "json" };
import { keptName } from "./keptName.ts";
import type { Material, Piece } from "./material.ts";
import { completed, type OwnAnswers, type Persona, type Run, type Subject, type Visit } from "./types.ts";

/** What a quick look can be of, as `fields.form` says it. The first is used when that is missing. */
export const LOOK_FORMS = ["logo", "name", "slogan", "poster", "screen"] as const;
export type LookForm = (typeof LOOK_FORMS)[number];
export const lookForm = (subject: Pick<Subject, "fields">): LookForm => LOOK_FORMS.find((f) => f === subject.fields.form) ?? "logo";
/** Words that are the thing itself, and not what stands on a picture. */
const isWords = (form: LookForm) => form === "name" || form === "slogan";
const wordsUnder = (subject: Subject) => (subject.text?.trim() || (isWords(lookForm(subject)) ? subject.title.trim() : ""));

/**
 * The thing once, the question what that was, three things that have nothing to do with it, and the question what is left. They are the same three for
 * everyone and every version, or two versions would be told apart by what came in between. A name and a slogan come back at the end, because nobody can
 * say how to say something they no longer have. `stills` are the stored pictures of it, at most 640 pixels wide.
 */
export function lookMaterial(subject: Subject, stills: string[] = []): Material {
  const form = lookForm(subject), text = wordsUnder(subject);
  if (!text && !stills.length) throw new Error("There is nothing to look at.");
  const pieces: Omit<Piece, "from" | "to">[] = [
    { title: "At a glance", text, ...(stills.length ? { stills } : {}), once: true, ask: "glance" },
    { title: "Right after", text: "", ask: "what" },
    ...shared.between.map((t, i) => ({ title: `Something else, ${i + 1} of ${shared.between.length}`, text: t, ask: "aside" })),
    { title: "What is left", text: "", ask: "recall" },
    ...(isWords(form) ? [{ title: form === "name" ? "The name again" : "The slogan again", text, ...(stills.length ? { stills } : {}), ask: form }] : []),
  ];
  return { v: 1, unit: "words", length: pieces.length, pieces: pieces.map((p, i) => ({ ...p, from: i, to: i + 1 })) };
}

/** What somebody answered to a kind's own questions, all parts together. A later answer of the same name counts. */
export const answersOf = (v: Pick<Visit, "steps">): OwnAnswers => Object.assign({}, ...v.steps.map((s) => s.act.answers ?? {})) as OwnAnswers;
export const texts = (x: OwnAnswers[string] | undefined): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string").map((y) => y.trim()).filter(Boolean) : []);
export const said = (x: OwnAnswers[string] | undefined): string => (typeof x === "string" ? x.trim() : "");
/** Whoever said the same, together, most of them first. */
export function together(all: { said: string; visitor: string }[]): { said: string; visitors: string[] }[] {
  const by = new Map<string, { said: string; visitors: string[] }>();
  for (const x of all) { const key = x.said.toLowerCase(), one = by.get(key); if (!one) by.set(key, { said: x.said, visitors: [x.visitor] }); else if (!one.visitors.includes(x.visitor)) one.visitors.push(x.visitor); }
  return [...by.values()].sort((a, b) => b.visitors.length - a.visitors.length || (a.said < b.said ? -1 : 1));
}
/** Whether somebody speaks a language, as far as climbOS knows. Claude can make up a meaning in one they don't. */
const speaks = (p: Persona, language: string) => { const l = language.trim().toLowerCase(), first = (x: string) => x.toLowerCase().replace(/\s*\(.*$/, "").trim(); return Boolean(l) && ["English", p.language, ...(p.life?.speaks ?? [])].some((x) => first(x) === first(l) || x.toLowerCase() === l); };

/** `of` is everyone who finished and could take it in. Everyone else is named by their visit. */
export type Glance = {
  of: number; /** Who told rightly what it is, as the report's writer judged it. Null before there is a report. */ understood: string[] | null;
  /** Who still had the name after three other things, or most of the slogan, and which other names were said. Null when climbOS wasn't told the name. */ name: { kept: string[]; /** Whose eye caught it at the first look. Not for a name or a slogan, which is all there is to see. */ caught?: string[]; other: string[] } | null;
  /** The words used by at least two people, most used first. */ words: { word: string; visitors: string[] }[];
  /** What it means in a language of theirs that would put people off. */ warnings: { language: string; meaning: string; visitor: string }[];
  /** How a name is said, or a slogan in people's own words. */ said: { as: string; visitors: string[] }[]; reminds: { of: string; visitor: string }[];
};
/** What a quick look came to. Null for any other test. */
export function glance(run: Run): Glance | null {
  const { subject } = run.setup;
  if (subject?.type !== "look") return null;
  const form = lookForm(subject), text = wordsUnder(subject), saw = completed(run).filter((v) => text || v.persona.need !== "screenReader"), all = saw.map((v) => ({ id: v.id, a: answersOf(v) }));
  const name = (isWords(form) ? text : subject.fields.name ?? "").trim(), kept = all.filter(({ a }) => keptName(said(a.name), name)).map((x) => x.id);
  return {
    of: saw.length, understood: run.analysis ? saw.filter((v) => run.analysis!.understood.includes(v.id)).map((v) => v.id) : null,
    name: name ? { kept, ...(isWords(form) ? {} : { caught: all.filter(({ a }) => { const caught = texts(a.caught); return caught.some((c) => keptName(c, name)) || keptName(caught.join(" "), name); }).map((x) => x.id) }), other: [...new Set(all.filter((x) => !kept.includes(x.id)).map((x) => said(x.a.name)).filter(Boolean))] } : null,
    words: together(all.flatMap(({ id, a }) => texts(a.words).map((w) => ({ said: w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""), visitor: id })))).filter((w) => w.said && w.visitors.length > 1).map((w) => ({ word: w.said, visitors: w.visitors })),
    warnings: saw.flatMap((v) => { const m = answersOf(v).meanings; return (Array.isArray(m) ? m : []).flatMap((x) => (typeof x === "object" && x.bad === true && speaks(v.persona, String(x.language)) && String(x.meaning).trim() ? [{ language: titled(String(x.language)), meaning: String(x.meaning).trim(), visitor: v.id }] : [])); }),
    said: together(all.flatMap(({ id, a }) => (said(a.says) ? [{ said: said(a.says), visitor: id }] : []))).map((x) => ({ as: x.said, visitors: x.visitors })),
    reminds: all.flatMap(({ id, a }) => (said(a.reminds) ? [{ of: said(a.reminds), visitor: id }] : [])),
  };
}
const titled = (t: string) => { const s = t.trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
