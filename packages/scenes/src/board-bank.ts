// The other posts on the job site: what makes a written one usable, and made-up ones for any search when there are none.
import { amountOf, ANY_SEX, BOARD_OTHERS, JOB_WHERE, jobIn, looksLikeJob, payIn, readJob, textDoc, words, type JobAd, type OtherJob, type Subject } from "@climbos/engine";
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

const SEX = "(?:(?:fe)?males?|m[ae]n|wom[ae]n|lad(?:y|ies)|gentlem[ae]n)", PEOPLE = "(?:applicants?|candidates?|workers?|employees?|staff|colleagues?|persons?)";
/** English that says who of an age, a sex or an origin is wanted, which no post around the tested one may. The same words about the work are fine: "you support women", "men's suits". */
const WANTED = new RegExp([
  String.raw`\b${SEX} (?:(?:or|and) ${SEX} )?(?:${PEOPLE}|only|preferred|wanted|needed|required|welcome)\b`, String.raw`\b(?:want|need|hire|hiring|prefer|seek|seeking|looking for|recruiting|suits?|ideal for|open to)(?: only)?(?: an?)?(?: (?!out)[a-z]+)? ${SEX}\b(?!['’]s?|-)`,
  String.raw`\b(?:s?he|he\/she|she\/he) (?:will|must|should|needs to|has to|reports)\b`, String.raw`\b(?:he\/she|she\/he|s\/he|his\/her|her\/his)\b`,
  String.raw`(?<!\b(?:child|children|kids|pupils|students|patients|residents|people|guests|clients) )\bage[ds]? (?:(?:between|from|over|under|up to|of) )?(?:1[6-9]|[2-7]\d)\b`,
  String.raw`\b(?:1[6-9]|[2-7]\d) ?(?:to|and|-|–) ?[2-7]\d years? (?:old|of age)\b`, String.raw`\b(?:over|under|at least) (?:1[6-9]|[2-7]\d) years? (?:old|of age)\b`, String.raw`\b(?:must be|you are|you're) (?:under|below|younger than) (?:1[6-9]|[2-7]\d)\b(?! (?:minutes|miles|km))`,
  String.raw`\b(?:young|youthful|mature)(?:,| and)? (?:[a-z]+ )?(?:team|person|professionals?|${PEOPLE})\b`,
  String.raw`\b(?:only|must be|be an?) (?:[a-z]+ ){0,2}(?:citizens?|nationals?)\b|\b(?:citizens|nationals) only\b`, String.raw`\b(?:nationality|native (?:speakers?|english)|mother tongue|(?:country|place) of (?:birth|origin))\b`,
].join("|"), "i");
/** A lowest age the law sets, for alcohol, nights or driving, is a condition of the work: "you must be 18 or over". */
const LEGAL_AGE = /\b(?:(?:minimum age(?: of| is)?|aged?|over|at least)(?:[: ]+))?(?:16|18|21)(?: years?(?: old| of age)?)?(?: ?\+| (?:or|and) (?:over|older|above)\b)|\b(?:minimum age(?: of| is)?|over|at least)[: ]+(?:16|18|21)(?: years?(?: old| of age)?)?\b(?! ?(?:to|-|–|and) ?\d)/gi;
const picks = (text: string) => WANTED.test(text.replace(/\s+/g, " ").replace(LEGAL_AGE, " "));
/** Whether a post is in English: other languages have words that look like these and mean something else ("men" is "but" in Norwegian). */
const ENGLISH = new Set(["the", "and", "you", "your", "our", "with", "are", "this", "have"]);
const inEnglish = (text: string) => { const all = text.toLowerCase().match(/\p{L}+/gu) ?? []; return all.filter((w) => ENGLISH.has(w)).length >= all.length * 0.03; };
/** "Female carer": a title that names who should do the job. */
const sexed = (title: string) => new RegExp(String.raw`\b(?:fe)?male\b|\b(?:lady|man|woman)\b(?!['’])`, "i").test(title) && looksLikeJob(title);
/** Whether two texts are the same but for spaces and capitals. */
const alike = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The other posts written for a test, without those that break a rule: an empty title or company, the tested company or a real one, markup, a field that is
 * too long, too few words, an age, sex or origin, or a company or body another post has already. The rest are kept. Null when fewer than 4 are left. A post's summary is always the start of its own words, as the tested one's is.
 */
export function fitBoard(raw: unknown, job: JobAd, own: { company: string; host: string }): OtherJob[] | null {
  if (!Array.isArray(raw)) return null;
  const host = own.host.trim().toLowerCase().replace(/^www\./, ""), companies = new Set<string>(), bodies = new Set<string>();
  const kept = raw.flatMap((x: unknown): OtherJob[] => {
    if (!x || typeof x !== "object") return [];
    const given = { title: "", company: "", place: "", pay: "", summary: "", body: "", ...x } as Record<string, unknown>, fields = {} as Record<keyof typeof MOST, string>;
    for (const k of Object.keys(MOST) as (keyof typeof MOST)[]) {
      const v = given[k];
      if (typeof v !== "string" || v.includes("<") || [...v].length > MOST[k]) return [];
      const typed = v.replace(ANY_SEX, "");
      fields[k] = k === "body" ? typed.split(/\r\n?|\n/).map(plain).join("\n").trim() : plain(typed);
      if (host && v.toLowerCase().includes(host)) return [];
    }
    const { title, company, place, pay, body } = fields;
    if (!visible(title) || !visible(company) || isOwn({ host: "", business: own.company }, "", company) || namesBrand(title, `${job.title} ${job.term}`) || [company, place].some((t) => namesBrand(t, "")) || words(body) < leastWords(job)) return [];
    if ((inEnglish(body) && (sexed(title) || picks(title) || picks(body))) || companies.has(alike(company)) || bodies.has(alike(body))) return [];
    companies.add(alike(company)); bodies.add(alike(body));
    const said = fitted(body, job), where = JOB_WHERE.find((w) => w === given.where) ?? "";
    return [{ title, company, place, pay, where, summary: lead(said), body: said }];
  });
  return kept.length < LEAST ? null : kept.slice(0, BOARD_OTHERS);
}

/** The job in a search: "senior accountant jobs in Leeds" is about an accountant. Empty when the search names none. */
function role(asked: string, company: string): string {
  const said = plain(asked).replace(/\s+in\s+\p{Lu}.*$/u, "").replace(/(?<![\p{L}\p{N}])(?:jobs?|vacanc(?:y|ies)|careers?|positions?|openings?|hiring|near me|remote|part[- ]time|full[- ]time|senior|junior|lead|experienced)(?![\p{L}\p{N}])/giu, " ")
    .replace(/\s+/g, " ").replace(/^[\s,.\-–|"']+|[\s,.\-–|"'?!]+$/g, "");
  return usable(said, company, 40, asked);
}
/** A job as the start of a title, or nothing when it names the tested company, who should do it, or a real brand that isn't in `named`, the words it comes from: a Google Ads specialist works with one. */
function usable(job: string, company: string, most: number, named: string): string {
  if (!/\p{L}/u.test(job) || namesBrand(job, named) || sexed(job) || picks(job) || (company && job.toLowerCase().includes(company.toLowerCase()))) return "";
  const short = cut(job, most), first = [...short][0]!;
  return first.toUpperCase() + short.slice(first.length);
}

const AMOUNT = /\d{1,3}(?:(?:,\d{2})+,\d{3}|(?:([., '’\u00a0\u202f])\d{3})+)(?:[.,]\d{2}(?!\d))?|\d+(?:[.,]\d{1,2})?/g;
/** A pay near this one, written the same way: its marks between the thousands, Indian ones too, and its decimals. */
const near = (pay: string, by: number) => pay.replace(AMOUNT, (t, mark: string | undefined) => {
  const n = amountOf(t) * by, indian = /^\d{1,2}(?:,\d{2})+,/.test(t) || (/₹|\binr\b|\brs\b/i.test(pay) && mark === ",");
  const step = n >= 1e6 ? 1e4 : n >= 1e5 ? 5000 : n >= 1e4 ? 500 : 50;
  if (indian || mark) return String(Math.round(n / step) * step).replace(indian ? /\B(?=(?:\d{2})*\d{3}$)/g : /\B(?=(?:\d{3})+$)/g, indian ? "," : mark!);
  const point = /[.,](\d+)$/.exec(t);
  if (point) { const parts = point[1]!.length > 1 ? 4 : 10; return (Math.round(n * parts) / parts).toFixed(point[1]!.length).replace(".", t[point.index]!); }
  return String(n >= 1000 ? Math.round(n / step) * step : n >= 100 ? Math.round(n / 5) * 5 : Math.max(1, Math.round(n)));
});
/** Said where a post shows pay but the tested one gives no amount to go by. A made-up figure would be in the wrong range, the wrong currency or both. */
const NO_AMOUNT = ["Pay agreed at the interview", "Pay depends on experience"];
/** How many of the first posts are for the tested post's own job, when that isn't what was searched for. */
const SAME_JOB = 2;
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
  const own = usable(jobIn(job.title, job.company, job.place), job.company, 60, job.title);
  // With nothing searched for, the job in the title is the search, and it is said as it is.
  const searched = own && alike(job.term) === alike(own) ? own : alike(job.term) === alike(job.title) ? "" : role(job.term, job.company), T = searched || own || "Team member";
  const pay = payIn(job.pay);
  const here = PLACE.test(job.place) && !(job.company && job.place.toLowerCase().includes(job.company.toLowerCase())) ? [job.place, job.place] : [], places = [...here, ...BANK.places];
  const companies = mixed(BANK.companies.filter((c) => !isOwn({ host: "", business: job.company }, "", c.name)));
  // "Senior senior nurse" and "Nurse, part-time, part-time" are no titles.
  const level = /\b(?:senior|junior|lead|experienced|head|chief|trainee)\b/i.test(T), hours = /\b(?:part|full)[- ]time\b/i.test(T);
  const titles = mixed(BANK.titles.filter((t) => !(level && /^(?:Senior|Lead|Experienced) /.test(t)) && !(hours && t.includes("part-time")))).map((t) => t.replace("{T}", T));
  // So that the tested post isn't the only one for its job, two or three of the first posts are for it too.
  if (own && alike(own) !== alike(T)) {
    const at = mixed(Array.from({ length: BOARD_OTHERS }, (_, i) => i)).slice(0, SAME_JOB + (rand() < 0.5 ? 0 : 1));
    at.forEach((i, k) => { titles[i] = [own, `${own} (permanent)`, `${own} (small team)`][k]!; });
  }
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
      title: titles[i % titles.length]!, company: c.name, place: placed[i] ? places[Math.floor(rand() * places.length)]! : "", pay: i % 2 !== first ? "" : pay ? near(pay, 0.92 + rand() * 0.18) : NO_AMOUNT[Math.floor(rand() * NO_AMOUNT.length)]!,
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
