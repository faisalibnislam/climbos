// A business idea, or a price list by itself. What a test of one is made of, its free checks, and what a report counts.
import { answersOf, said, texts, together } from "./looks.ts";
import type { Material, Piece } from "./material.ts";
import { priceIn, pricePer, type PricePer } from "./prices-said.ts";
import { completed, type Check, type OwnAnswers, type Run, type Subject } from "./types.ts";

/** What a test can be about, as `fields.form` says it. The first is used when that is missing. */
export const IDEA_FORMS = ["idea", "pricing"] as const;
export type IdeaForm = (typeof IDEA_FORMS)[number];
export const ideaForm = (subject: Pick<Subject, "fields">): IdeaForm => IDEA_FORMS.find((f) => f === subject.fields.form) ?? "idea";
const FOR: Record<PricePer, string> = { once: "one payment, once and for all", month: "one month", year: "one year", use: "one use" };

/**
 * An idea: first the person's own life, with nothing in front of them, then the idea, then its price. A price list: the plans, then what the one they'd take
 * is worth to them. `stills` are stored pictures of the idea or of the prices.
 */
export function ideaMaterial(subject: Subject, stills: string[] = []): Material {
  const pricing = ideaForm(subject) === "pricing", text = subject.text?.trim() ?? "", per = pricePer(subject.fields.per), shown = { text, ...(stills.length ? { stills } : {}) };
  if (!text && !stills.length) throw new Error(pricing ? "There are no prices in it." : "There is no idea in it.");
  const money = priceIn(subject.fields.currency);
  const price = [per ? `The prices asked for are for ${FOR[per]}.` : "", money ? `They are in ${money}, the money this is sold in. Somebody who pays in other money at home turns it over in their head, the way they would in a shop abroad.` : ""].filter(Boolean).join(" ");
  const pieces: Omit<Piece, "from" | "to">[] = pricing
    ? [{ title: "The plans", ...shown, ask: "plans" }, { title: "What it is worth", text: price, ask: "planPrice" }]
    : [{ title: "Their own life", text: "", ask: "life" }, { title: "The idea", ...shown, ask: "idea" }, { title: "What it is worth", text: price, ask: "price" }];
  return { v: 1, unit: "words", length: pieces.length, pieces: pieces.map((p, i) => ({ ...p, from: i, to: i + 1 })) };
}

const segments = new Intl.Segmenter("en", { granularity: "word" }), count = (t: string) => [...segments.segment(t)].filter((s) => s.isWordLike).length;
/** Below this people fill the gaps themselves, and above it they skim. */
const SHORT = 8, LONG = 1000;
/** What can be seen without asking anybody: whether the subject people hear of first gives the idea away, and whether there is enough of it to judge. They warn at most, and never lower a grade. */
export function ideaChecks(subject: Subject): Check[] {
  if (ideaForm(subject) === "pricing") return [];
  const check = (id: string, title: string, ok: boolean, detail: string): Check => ({ id, area: "substance", title, result: ok ? "pass" : "warning", detail, examples: [], weight: 0 });
  const about = subject.fields.about?.trim() ?? "", words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []), shared = [...words(about)].filter((w) => words(subject.title).has(w)), n = count(subject.text ?? "");
  return [
    check("idea.about", "What people hear first", Boolean(about) && !shared.length, !about ? "Nobody knew what part of their life to talk about. Name it in a few words, such as “cooking on weekdays”." : shared.length ? `People were asked about “${about}” before they saw the idea. “${shared[0]}” is in its name too, so it may have given the idea away.` : `People were asked about “${about}” before they saw the idea. That doesn’t name it.`),
    check("idea.length", "Length", n === 0 || (n >= SHORT && n <= LONG), n === 0 ? "The idea was shown as a picture." : `The idea has ${n.toLocaleString("en-US")} ${n === 1 ? "word" : "words"}.${n < SHORT ? " With so few, everybody fills the gaps with something else." : n > LONG ? " Most people would skim a text that long." : ""}`),
  ];
}

/** What two people mean when they name the same plan: “the Pro plan”, “Pro” and “pro.” are one, “$9.99” and “$999” are two. Only for telling them apart, never shown. */
const planKey = (t: string) => t.toLowerCase().replace(/[“”"'‘’]/g, "").replace(/\.(?!\d)/g, "").replace(/\s+/g, " ").trim().replace(/^the /, "").replace(/ (?:plan|package|tier)$/, "").trim();
const PLAN = / (?:plan|package|tier)$/i;
/** The plan as the offer writes it, with its “The”, its dots and its apostrophes. Where the offer is only a picture, as most people wrote it. */
function planName(said: string[], offer: string): string {
  const bare = said.map((t) => t.replace(/\s+/g, " ").trim().replace(/^[“”"'‘’]+|[“”"'‘’.]+$/g, "").trim()), often = [...Map.groupBy(bare, (t) => t).values()].sort((a, b) => b.length - a.length || b[0]!.length - a[0]!.length).map(([t]) => t!);
  const find = (t: string, before: string, after: string) => new RegExp(`${before}${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+").replace(/['’]/g, "['’]")}${after}`, "imu").exec(offer)?.[0].replace(/\s+/g, " ").trim(), written = (t: string) => find(t, "(?<![\\p{L}\\p{N}])", "(?![\\p{L}\\p{N}])");
  const found = [...often, ...often.map((t) => t.replace(PLAN, "")), ...often.map((t) => t.replace(/^the /i, "").replace(PLAN, ""))].flatMap((t) => written(t) || []);
  // A name that opens a line of the offer with its “The” has it, also when people left it out.
  return found.flatMap((t) => find(/^the /i.test(t) ? t : `The ${t}`, "^\\s*", "(?=\\s*(?:$|[:–—,(|$€£\\d-]))") || [])[0] ?? found[0] ?? often[0]!;
}

type Said = { visitor: string; said: string }[];
/** Counted from what people answered, by visit. For an idea `plans`, `none` and `unclear` are empty, and for a price list `trouble`, `switches`, `missing` and `worries` are. */
export type IdeaSaid = { of: number; trouble: Record<"never" | "sometimes" | "often", string[]>; uses: Said; switches: Record<"yes" | "maybe" | "no", string[]>; missing: Said; worries: Said; plans: { plan: string; visitors: string[] }[]; none: string[]; unclear: Said };
/** What a test of an idea or of prices came to. Null for any other test. The prices themselves are in `pricesSaid`. */
export function ideaSaid(run: Run): IdeaSaid | null {
  if (run.setup.subject?.type !== "idea") return null;
  const all = completed(run).map((v) => ({ id: v.id, a: answersOf(v) }));
  const who = (key: string, answer: string) => all.filter((x) => x.a[key] === answer).map((x) => x.id);
  const each = (key: string): Said => all.flatMap(({ id, a }) => { const x: OwnAnswers[string] | undefined = a[key]; return (typeof x === "string" ? [said(x)] : texts(x)).filter(Boolean).map((t) => ({ visitor: id, said: t })); });
  const raw = new Map(all.flatMap(({ id, a }) => (typeof a.plan === "string" ? [[id, a.plan] as const] : []))), took = [...raw].map(([visitor, t]) => ({ visitor, said: planKey(t) })), none = took.filter((x) => !x.said || /^(?:none|no|nothing)(?: of them)?$/i.test(x.said)).map((x) => x.visitor);
  return {
    of: all.length, trouble: { never: who("often", "never"), sometimes: who("often", "sometimes"), often: who("often", "often") }, uses: each("uses"), switches: { yes: who("switches", "yes"), maybe: who("switches", "maybe"), no: who("switches", "no") },
    missing: each("missing"), worries: each("worries"), plans: together(took.filter((x) => !none.includes(x.visitor))).map((x) => ({ plan: planName(x.visitors.map((v) => raw.get(v)!), run.setup.subject!.text ?? ""), visitors: x.visitors })), none, unclear: each("unclear"),
  };
}
