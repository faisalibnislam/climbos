// The other posts on the job site: what makes a written one usable, and made-up ones for any search when there are none.
import { BOARD_OTHERS, JOB_WHERE, readJob, textDoc, words, type JobAd, type OtherJob, type Subject } from "@climbos/engine";
import BANK from "./board-bank.json" with { type: "json" };
import { visible } from "./doc-files.ts";
import { hash, mulberry32 } from "./fillers.ts";
import { cut, isOwn, namesBrand, plain } from "./results-bank.ts";

const MOST = { title: 80, company: 60, place: 60, pay: 60, summary: 200, body: 2500 };
/** Fewer written posts than this and the built-in ones are used. */
const LEAST = 4;
const LEAST_WORDS = 60, NEAR = 0.3, MOST_BANK_WORDS = 400, LEAD = 150;
/** A heading in a post, as pasted text marks one. */
const HEADING = /^#{1,3} +/gm;

/** The start of a post's own words, which is what the list shows of every post. */
export function lead(text: string, most = LEAD): string {
  const blocks = textDoc(text).sheets.flatMap((s) => s.blocks), said = blocks.flatMap((b) => (b.t === "p" || b.t === "li" ? [b.text] : []));
  return cut((said.length ? said : blocks.flatMap((b) => ("text" in b ? [b.text] : []))).join(" ").replace(/\s+/g, " ").trim(), most);
}

/** The text up to the last sentence that fits in `most` words, without a heading left hanging at the end. Shorter than `least`, it is cut at a word instead. */
function ended(text: string, most: number, least: number): string {
  if (words(text) <= most) return text;
  const kept: string[] = [];
  let left = most;
  for (const line of text.split("\n")) {
    const parts = line.match(/[^.!?。]+[.!?。]+["”’)]*\s*|[^.!?。]+$/g) ?? [line];
    let on = "", whole = true;
    for (const p of parts) { const n = words(p); if (n > left) { whole = false; break; } on += p; left -= n; }
    kept.push(on.trimEnd());
    if (!whole) break;
  }
  while (kept.length && !/[.!?。]["”’)]*$|^- ./.test(kept.at(-1)!)) kept.pop();
  const out = kept.join("\n");
  if (words(out) >= least) return out;
  let short = "";
  for (const w of text.replace(HEADING, "").split(/(?<=\s)/)) { if (words(short + w) > most) break; short += w; }
  return `${short.trimEnd().replace(/[,;:.]$/, "")}…`;
}
/** A body made about as long as the tested post, with marked headings only when that one has them. */
function fitted(body: string, job: JobAd): string {
  const n = words(job.text), like = /^#{1,3} +\S/m.test(job.text) ? body : body.replace(HEADING, "");
  return ended(like, Math.floor((1 + NEAR) * n), leastWords(job));
}
/** A post under 60 words is dropped, unless the tested one is that short itself: a post cut to its length must still pass when it is read again. */
const leastWords = (job: JobAd) => Math.min(LEAST_WORDS, Math.ceil((1 - NEAR) * words(job.text)));

/**
 * The other posts written for a test, without those that break a rule: an empty title or company, the tested company or a real one, markup, a field that is
 * too long, or too few words. The rest are kept. Null when fewer than 4 are left. A post's summary is always the start of its own words, as the tested one's is.
 */
export function fitBoard(raw: unknown, job: JobAd, own: { company: string; host: string }): OtherJob[] | null {
  if (!Array.isArray(raw)) return null;
  const host = own.host.trim().toLowerCase().replace(/^www\./, "");
  const kept = raw.flatMap((x: unknown): OtherJob[] => {
    if (!x || typeof x !== "object") return [];
    const given = { title: "", company: "", place: "", pay: "", summary: "", body: "", ...x } as Record<string, unknown>, fields = {} as Record<keyof typeof MOST, string>;
    for (const k of Object.keys(MOST) as (keyof typeof MOST)[]) {
      const v = given[k];
      if (typeof v !== "string" || v.includes("<") || [...v].length > MOST[k]) return [];
      fields[k] = k === "body" ? v.split(/\r\n?|\n/).map(plain).join("\n").trim() : plain(v);
      if (host && v.toLowerCase().includes(host)) return [];
    }
    const { title, company, place, pay, body } = fields;
    if (!visible(title) || !visible(company) || isOwn({ host: "", business: own.company }, "", company) || [title, company, place].some((t) => namesBrand(t, "")) || words(body) < leastWords(job)) return [];
    const said = fitted(body, job), where = JOB_WHERE.find((w) => w === given.where) ?? "";
    return [{ title, company, place, pay, where, summary: lead(said), body: said }];
  });
  return kept.length < LEAST ? null : kept.slice(0, BOARD_OTHERS);
}

/** The job in a search: "senior accountant jobs in Leeds" is about an accountant. Empty when the search names none, or names a real company. */
function role(asked: string, company: string): string {
  const said = plain(asked).replace(/\s+in\s+\p{Lu}.*$/u, "").replace(/(?<![\p{L}\p{N}])(?:jobs?|vacanc(?:y|ies)|careers?|positions?|openings?|hiring|near me|remote|part[- ]time|full[- ]time|senior|junior|lead|experienced)(?![\p{L}\p{N}])/giu, " ")
    .replace(/\s+/g, " ").replace(/^[\s,.\-–|"']+|[\s,.\-–|"'?!]+$/g, "");
  if (!/\p{L}/u.test(said) || namesBrand(said, "") || (company && said.toLowerCase().includes(company.toLowerCase()))) return "";
  const short = cut(said, 40), first = [...short][0]!;
  return first.toUpperCase() + short.slice(first.length);
}

const AMOUNT = /\d{1,3}(?:[., ]\d{3})+|\d+(?:[.,]\d{1,2})?/g;
/** Whether a pay says only an amount or a range, and for how long. Anything more may be about the tested company. */
const PLAIN_PAY = /^(?:from |up to )?(?:[£€$₹¥]|[A-Z]{3})? ?[\d., ]*\dk?(?: ?(?:[£€$₹¥]|[A-Z]{3}))?(?: ?(?:-|–|to) ?(?:[£€$₹¥]|[A-Z]{3})? ?[\d., ]*\dk?(?: ?(?:[£€$₹¥]|[A-Z]{3}))?)?(?: ?(?:\/|a|an|per) ?(?:hour|hr|h|day|week|month|year|annum))?$/i;
/** A pay near this one, written the same way. */
const near = (pay: string, by: number) => pay.replace(AMOUNT, (t) => {
  const mark = /^\d{1,3}([., ])\d{3}/.exec(t)?.[1];
  if (mark) {
    const n = Number(t.replace(/[., ]/g, "")) * by, step = n >= 10_000 ? 500 : 50;
    return String(Math.round(n / step) * step).replace(/\B(?=(\d{3})+$)/g, mark);
  }
  const point = /[.,]/.exec(t)?.[0], n = Number(t.replace(",", ".")) * by;
  if (point) return (Math.round(n * 4) / 4).toFixed(2).replace(".", point);
  return String(n >= 1000 ? Math.round(n / 50) * 50 : Math.max(1, Math.round(n)));
});
/** A tested place that names only where it is can be the others' place too, as they turned up for the same search. */
const PLACE = /^[\p{L}\p{M}' .-]{2,30}(?:, [\p{L}\p{M}' .-]{2,20})?$/u;

/** Made-up posts for any search, picked the same way every time for the same seed. About half show pay and about half a place, whatever the tested post shows. */
export function bankBoard(job: JobAd, seed: string, n = BOARD_OTHERS): OtherJob[] {
  const rand = mulberry32(hash(`board:${seed}`));
  const mixed = <T>(from: readonly T[]): T[] => {
    const all = [...from];
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [all[i], all[j]] = [all[j]!, all[i]!]; }
    return all;
  };
  const T = role(job.term, job.company) || role(job.title, job.company) || "Team member";
  const symbol = /[£€$₹]/.exec(`${job.pay} ${job.text}`)?.[0] ?? "$", pay = PLAIN_PAY.test(job.pay) ? job.pay : rand() < 0.5 ? `${symbol}48,000 a year` : `${symbol}45,000 to ${symbol}52,000 a year`;
  const here = PLACE.test(job.place) && !(job.company && job.place.toLowerCase().includes(job.company.toLowerCase())) ? [job.place, job.place] : [], places = [...here, ...BANK.places];
  const companies = mixed(BANK.companies.filter((c) => !isOwn({ host: "", business: job.company }, "", c.name))), titles = mixed(BANK.titles);
  // Every other post shows pay, and which of them show a place is mixed on its own.
  const first = rand() < 0.5 ? 0 : 1, placed = mixed(Array.from({ length: companies.length }, (_, i) => i % 2 === 0)), away = placed.indexOf(false);
  const target = Math.min(MOST_BANK_WORDS, words(job.text));
  return companies.slice(0, n).map((c, i) => {
    const lists = [["What you will do", mixed(BANK.duties)], ["What we ask", mixed(BANK.asks)], ["What we offer", mixed(BANK.offers)]] as const, took = [0, 0, 0];
    const day = target > 160 ? [mixed(BANK.days)[0]!] : [], hiring = mixed(BANK.hiring)[0]!;
    const body = () => [c.about, ...day, ...lists.flatMap(([h, items], k) => (took[k] ? [`# ${h}\n${items.slice(0, took[k]).map((t) => `- ${t}`).join("\n")}`] : [])), `# How to apply\n${hiring}`].join("\n\n");
    // One more line for each list in turn, until the post is about as long as the tested one.
    for (let k = 0; words(body()) < target && took.some((t, l) => t < lists[l]![1].length); k = (k + 1) % 3) if (took[k]! < lists[k]![1].length) took[k]!++;
    const said = fitted(body(), job);
    return {
      title: titles[i % titles.length]!.replace("{T}", T), company: c.name, place: placed[i] ? places[Math.floor(rand() * places.length)]! : "", pay: i % 2 === first ? near(pay, 0.92 + rand() * 0.18) : "",
      where: i === away ? "remote" : "", summary: lead(said), body: said,
    };
  });
}

/** The other posts of a test: the written ones that can be used, filled up from the built-in ones. `written` when any of the written ones are. */
export function boardOf(subject: Subject): { jobs: OtherJob[]; written: boolean } {
  const job = readJob(subject);
  let raw: unknown = null;
  try { raw = JSON.parse(subject.fields.board || "null"); } catch { /* The built-in posts take over. */ }
  const kept = fitBoard(raw, job, { company: job.company, host: "" });
  if (!kept) return { jobs: bankBoard(job, job.seed), written: false };
  const spare = bankBoard(job, job.seed, BANK.companies.length).filter((b) => !kept.some((k) => k.company.toLowerCase() === b.company.toLowerCase()));
  return { jobs: [...kept, ...spare].slice(0, BOARD_OTHERS), written: true };
}
