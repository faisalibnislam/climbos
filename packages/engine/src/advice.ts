// Holds one piece of advice against another, and against the rules a business keeps. By its words alone, which are English whatever language the material is in.
// It is sure or it says nothing: what it finds is dropped by code, so a sentence that only mentions the same thing has to pass.
import { BRIEF } from "./brief-parts.ts";

const EMPTY = new Set(`a an the and or but nor so if then than that this these those there here it its is are was were be been being am do does did done has have had will would can could should may might must shall of to in on at by for from with into onto over under about up out off as
  you your yours we our ours us they them their he she his her i me my one ones what which who whom whose when where why how not no yes also just only very really more most much many some any all each every both same other another new first last next still yet now again please let make made get give put use say says tell show take keep page site website text words word line reader readers people visitor visitors person`.split(/\s+/));
/** The part of a word that its forms share: price, prices and pricing. */
export const stemOf = (w: string) => w.toLowerCase().replace(/[’']s?$/, "").replace(/ies$/, "y").replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, "").replace(/(?<=\p{L}{2})e$/u, "").replace(/(\p{L})\1$/u, "$1");
const stems = (t: string) => new Set((t.match(/[\p{L}\p{N}][\p{L}\p{N}’'-]*/gu) ?? []).filter((w) => !EMPTY.has(w.toLowerCase())).map(stemOf).filter((w) => w.length > 1));
const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** How much two sentences share, from 0 to 1. A single word they have in common says nothing. */
function shared(a: string, b: string): number { const x = stems(a), y = stems(b), both = [...x].filter((w) => y.has(w)).length, most = Math.max(x.size, y.size); return both < 2 || !most ? 0 : both / most; }
type Said = { title: string; do: string };
/** Whether two points ask for the same thing: in the same title, or in nearly the same words. "Show the price" and "Hide the price" differ in half of theirs. */
export const sameAdvice = (a: Said, b: Said): boolean => (plain(a.title) !== "" && plain(a.title) === plain(b.title)) || shared(a.title, b.title) >= 0.75 || shared(a.do, b.do) >= 0.75;
/** Whether they speak of the same thing at all. For points about the same words, where that is enough. */
export const kindred = (a: Said, b: Said): boolean => { const x = stems(`${a.title} ${a.do}`), y = stems(`${b.title} ${b.do}`), both = [...x].filter((w) => y.has(w)).length; return both > 0 && both / Math.max(1, Math.min(x.size, y.size)) >= 0.3; };

// Rules that are a plain ban

export type Ban = { /** As the owner wrote it. */ rule: string; stems: string[]; /** Without the verb that speaks of it: to a customer "rivals" is said by itself, and no word such as "mention". */ thing: string[] };
const RULES_AT = `${BRIEF.find((p) => p.id === "rules")!.title}: `;
/** A rule with a condition or a figure in it isn't plain: "Never more than one email a week". */
const BENT = /\b(?:than|unless|except|without|only|if|until|till|before|after|when|while|during|like|too|always)\b|\d/i, BAN = /^(?:and |but |or )?(?:(?:we|i)(?:['’]ll| will| would)? )?(?:never|no|don['’]?t|do not|not|avoid)(?: ever)?\s+(\S.*)$/i;
/** What stands in a rule to make a sentence of it. */
const ACTS = new Set("offer run send add include have sell promise create write publish post do".split(" ").map(stemOf));
const SPEAKS = new Set("mention name speak talk call refer compare criticise criticize attack discuss".split(" ").map(stemOf));
/** The rules in a brief (`briefTold`) that forbid one thing: "We never discount", "No countdowns", "We don't name rivals". Others are only asked for. */
export function bansIn(told: string | undefined): Ban[] {
  const at = `\n${told ?? ""}`.indexOf(`\n${RULES_AT}`);
  if (!told || at < 0) return [];
  return told.slice(at + RULES_AT.length).split(/[.;!\n•]+|,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+(?=(?:we |i )?(?:never|no|don|do not)\b)/i).flatMap((part) => {
    const rule = part.trim(), m = BAN.exec(rule);
    if (!m || BENT.test(m[1]!)) return [];
    const all = [...stems(m[1]!)].filter((w) => !ACTS.has(w));
    const thing = all.filter((w) => !SPEAKS.has(w));
    return all.length && all.length < 4 ? [{ rule, stems: all, thing: thing.length ? thing : all }] : [];
  });
}
/** Other names for what is forbidden most. */
const ALSO: [stem: string, re: RegExp][] = [["discount", /\b(?:\d+ ?(?:%|percent) off|coupons?|vouchers?|price cuts?|promo codes?)/i], ["countdown", /\b(?:count(?:s|ing)? down|timers?)\b/i], [stemOf("sale"), /\b\d+ ?(?:%|percent) off/i]];
/** Words that take something away or leave it out. A sentence with one of them doesn't ask for what it names. */
const AGAINST = /\b(?:not|never|no|none|without|avoid\w*|drop\w*|remov\w*|delet\w*|cut\w*|skip\w*|stop\w*|leav\w+ out|take\w* (?:\w+ ){0,3}(?:out|away|off)|get rid|instead of|rather than|free of|lose|against|replac\w*|hide|less|fewer)\b|n['’]t\b/i;
const ASKS = /\b(?:add|offer|giv|show|use|put|run|includ|introduc|try|start|launch|announc|advertis|promis|set|creat|mak|writ|build|plac|mention|nam|send|test|bring|display|sell|publish|post|tell|say|open|repeat)(?:e|es|s|ing)?\b/i;
const holds = (sentence: string, wanted: readonly string[]) => { const its = stems(sentence.replace(/\bcalls?[- ]to[- ]action\b/gi, "")); return wanted.every((s) => its.has(s) || ALSO.some(([stem, re]) => stem === s && re.test(sentence))); };
const parts = (words: string) => words.split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim());
/** The rule that some advice asks to break, or null. It has to ask for the thing: name it after a verb such as "offer", or begin with it. "Make the ad shorter" breaks no rule against ads. */
export function breaksRule(words: string, bans: readonly Ban[]): string | null {
  for (const s of bans.length ? parts(words) : []) {
    if (AGAINST.test(s)) continue;
    for (const b of bans) {
      if (!holds(s, b.stems)) continue;
      // One thing can be there already: "Show the ad to a friend". Then it says "the" or "your".
      const there = b.stems.length < 2 && new RegExp(`\\b(?:the|your|this|that|its|each|every)\\s+(?:[\\p{L}-]+\\s+)?${b.stems[0]!.replace(/[^\p{L}\p{N}-]/gu, "")}`, "iu").test(s), first = stemOf(/[\p{L}\p{N}’'-]+/u.exec(s)?.[0] ?? "");
      if ((ASKS.test(s) && !there) || first === b.stems[0]) return b.rule;
    }
  }
  return null;
}
/** The rule that new words for a customer break, or null: they say what is forbidden, where nothing said it before. */
export const saysForbidden = (words: string, before: string, bans: readonly Ban[]): string | null => (bans.length ? parts(words) : []).flatMap((s) => (AGAINST.test(s) ? [] : bans.filter((b) => holds(s, b.thing) && !parts(before).some((x) => holds(x, b.thing)))))[0]?.rule ?? null;
/** Why advice can't be shown, for whoever wrote it. */
export const FORBIDDEN = (rule: string) => `it advises against a rule the owner keeps: “${rule}”. Give other advice, or say nothing about it.`;
