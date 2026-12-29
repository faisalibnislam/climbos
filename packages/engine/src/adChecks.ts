// The free checks on a search ad: how much was typed, what Google's ad policy refuses, and what the landing page says. No reader is needed.
import { AD_LIMITS, adLength, readAd, type SearchAd } from "./ad.ts";
import { AD_ACTIONS, AD_ENGLISH, AD_RESTRICTED, AD_STOPWORDS, AD_SUPERLATIVES } from "./adWords.ts";
import { tongueOf } from "./tongue.ts";
import type { Check, CheckArea, CheckResult, Subject } from "./types.ts";

// Accents are folded, so "cafe" finds "Café". Only the accents of European scripts are dropped.
const wordsOf = (s: string): string[] => s.normalize("NFKC").normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase()
  .replace(/[’']s(?![\p{L}])/gu, "").replace(/[’']/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** Whether any of these texts has a word that shows it is written in English. A short text may have none. A German one that names The North Face stays German. */
export const inEnglish = (texts: string[]): boolean => texts.some((t) => wordsOf(t).some((w) => AD_ENGLISH.includes(w))) && [null, "en"].includes(tongueOf(texts.join("\n")));
const STOP = new Set(AD_STOPWORDS);
/** The search term's words that a headline or page should repeat. */
export const mainWords = (term: string): string[] => [...new Set(wordsOf(term).filter((w) => !STOP.has(w)))];

/** Chinese and Japanese are written without spaces, so a word there is looked for inside the text. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const plural = (a: string, b: string) => a.length > 2 && (b === `${a}s` || b === `${a}es`);
const same = (a: string, b: string) => a === b || plural(a, b) || plural(b, a);
const joined = (words: string[]) => words.slice(1).map((w, i) => words[i] + w);
/**
 * How many of the term's main words the text has, as whole words. A plain plural counts, and so does a pair written as one word or the other way round.
 * `partly` is for scripts without spaces: two characters of a word that isn't there in full.
 */
function found(term: string, text: string): { hits: number; partly: boolean } {
  const words = mainWords(term), have = wordsOf(text), ofTerm = wordsOf(term), pairs = joined(have);
  const has = (w: string) => (UNSPACED.test(w) ? have.some((h) => h.includes(w)) : [...have, ...pairs].some((h) => same(w, h)));
  const hit = new Set(words.filter(has));
  joined(ofTerm).forEach((pair, i) => {
    if (words.includes(ofTerm[i]!) && words.includes(ofTerm[i + 1]!) && has(pair)) hit.add(ofTerm[i]!).add(ofTerm[i + 1]!);
  });
  const piece = (w: string) => Array.from(w).slice(1).some((c, i) => have.some((h) => h.includes(Array.from(w)[i] + c)));
  return { hits: hit.size, partly: words.some((w) => !hit.has(w) && UNSPACED.test(w) && piece(w)) };
}

/** The first of these phrases that the text has as whole words, as it was typed. */
export function phrase(list: string[]): (text: string) => string | null {
  const escaped = list.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s-]+"));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.sort((a, b) => b.length - a.length).join("|")})(?![\\p{L}\\p{N}])`, "iu");
  return (text) => re.exec(text)?.[0] ?? null;
}

/** An emoji, an arrow or a shape. The trade marks count as emoji to Unicode, but ads may use them. */
const DECORATION = /(?![©®™])[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\u2022\u2190-\u21FF\u25A0-\u27BF\u2B00-\u2BFF]/u;

const TIME = "(?:[01]?\\d|2[0-4])[.:][0-5]\\d";
const TIMES = new RegExp(`(?<![\\d.:])${TIME}\\s*(?:[-\u2010-\u2014]|to)\\s*${TIME}(?![.:]?\\d)`, "gi");

/** A phone number. Years, prices, opening hours and counts aren't one. */
function phone(typed: string): string | null {
  // Opening hours such as "09.30 - 17.30" would read as one long number with whatever follows.
  const text = typed.replace(TIMES, ";");
  for (const [run] of text.matchAll(/(?<![\p{L}\p{N}])\+?\(?\d[\d \t().\u2010-\u2013-]*\d/gu)) {
    const digits = run.replace(/\D/g, "").length;
    // International, or a national number that starts with 0.
    if (digits <= 15 && ((run.startsWith("+") && digits >= 8) || (/^\(?0/.test(run) && digits >= 10))) return run;
  }
  return /(?<![\d.,])(?:\(\d{3}\)[ .-]?|[2-9]\d{2}[ .-])\d{3}[ .-]\d{4}(?![\d])/.exec(text)?.[0]
    // A shorter or unbroken number only when the words before it say it is one.
    ?? /\b(?:call|tel|phone|text|ring)\b[^\d]{0,10}(?:\d{3}[ .-]\d{4}|\d{10,11})(?!\d)/i.exec(text)?.[0]
    ?? null;
}

const quoted = (s: string) => `“${s}”`;
/** Short forms and names that are written in capitals. */
const USUAL = ["HVAC", "HIPAA", "GDPR", "HDMI", "CCTV", "UPVC", "NICEIC", "OFTEC", "SAAS", "ASAP", "NASA", "ABTA", "ATOL", "IELTS", "TOEFL", "HCPC", "FENSA", "RICS", "CSCS", "BACP", "LEGO", "DUPLO", "IKEA", "ASOS", "XXXL", "XXXXL", "ACCA", "CIMA", "AAT", "NVQ", "BTEC", "GCSE"];
const long = (w: string) => (w.match(/\p{L}/gu)?.length ?? 0) >= 4;
const capital = (w: string) => w === w.toUpperCase() && w !== w.toLowerCase();
/**
 * Words in capitals that aren't a usual short form or part of the business name. It is shouting, not just a short form we don't know,
 * when three stand in a row or a whole headline is written that way.
 */
export function shouted(headlines: string[], others: string[], business: string): { words: string[]; shouting: boolean } {
  const allowed = new Set([...USUAL, ...(business.match(/[\p{L}\p{N}]+/gu) ?? [])]);
  const unusual = (w: string) => capital(w) && !allowed.has(w), words: string[] = [];
  let shouting = false;
  for (const [text, headline] of [...headlines.map((t) => [t, true] as const), ...others.map((t) => [t, false] as const)]) {
    // Numbers such as 24/7 have no letters, so they neither make nor break a run.
    const all = (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => /\p{L}/u.test(w));
    words.push(...all.filter((w) => long(w) && unusual(w)));
    let run = 0, loud = false;
    for (const w of all) {
      const one = unusual(w);
      run = one ? run + 1 : 0; loud = one && (loud || long(w));
      shouting ||= run >= 3 && loud;
    }
    const own = all.filter(unusual);
    shouting ||= headline && all.every(capital) && own.length >= 2 && own.some(long);
  }
  return { words, shouting };
}

/** Headlines that are the same, and those that differ in one word only. Two short headlines that share a single word are different ones. */
function doubles(headlines: string[]): { same: string[]; near: string[] } {
  // Signs like $ and % change what is said, and so does a point between digits.
  const key = (h: string) => h.normalize("NFKC").toLowerCase().replace(/(?!(?<=\d)[.,:](?=\d)|%)[\p{P}\p{Z}\s]/gu, "") || h;
  const same: string[] = [], near: string[] = [];
  headlines.forEach((b, j) => headlines.slice(0, j).forEach((a) => {
    if (key(a) === key(b)) return void same.push(`${quoted(a)} and ${quoted(b)}`);
    const x = wordsOf(a), y = wordsOf(b);
    if (x.length >= 3 && x.length === y.length && x.filter((w, i) => w !== y[i]).length === 1) near.push(`${quoted(a)} and ${quoted(b)}`);
  }));
  return { same, near };
}

type Verdict = [result: CheckResult, detail: string, examples?: string[]];
function check(id: string, area: CheckArea, weight: number, title: string, [result, detail, examples = []]: Verdict): Check {
  return { id, area, title, result, detail, examples: [...new Set(examples)].slice(0, 5), weight };
}
/** Passes when nothing was found. */
const none = (bad: string[], ok: string, wrong: string, result: CheckResult = "fail"): Verdict => (bad.length ? [result, wrong, bad] : ["pass", ok]);
const tooLong = (all: string[], most: number) => all.filter((s) => adLength(s) > most).map((s) => `${quoted(s)} is ${adLength(s)} characters`);

function count(n: number, [low, high]: readonly [number, number], good: number, most: number, what: string, more: string): Verdict {
  const detail = `${n} typed.`;
  if (n < low || n > high) return ["fail", `${detail} Google takes ${low} to ${high} ${what}.`];
  return n >= good && n <= most ? ["pass", detail] : ["warning", `${detail} ${more}`];
}

function copy(ad: SearchAd): Check[] {
  const words = mainWords(ad.term), text = [...ad.headlines, ...ad.descriptions];
  const matches = ad.headlines.map((h) => found(ad.term, h)), hits = matches.map((m) => m.hits);
  const starts = new Map<string, number>();
  for (const h of ad.headlines) {
    const first = wordsOf(h)[0];
    if (first) starts.set(first, (starts.get(first) ?? 0) + 1);
  }
  const [first, most] = [...starts].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const { same, near } = doubles(ad.headlines), paths = ad.path.filter(Boolean);
  const action = phrase(AD_ACTIONS), acts = text.some((t) => action(t));
  // The list of actions is English, so it can't judge an ad in another language.
  const english = inEnglish(text);
  return [
    check("headlineCount", "copy", 2, "Number of headlines", count(ad.headlines.length, AD_LIMITS.headlines, 8, 15, "headlines", "More headlines give Google more combinations to try.")),
    check("descriptionCount", "copy", 2, "Number of descriptions", count(ad.descriptions.length, AD_LIMITS.descriptions, 3, 4, "descriptions", "Add a third so Google has more to try.")),
    check("headlineLength", "copy", 3, "Headline length", none(tooLong(ad.headlines, AD_LIMITS.headline), "Every headline fits.", `Headlines can be ${AD_LIMITS.headline} characters at most.`)),
    check("descriptionLength", "copy", 3, "Description length", none(tooLong(ad.descriptions, AD_LIMITS.description), "Every description fits.", `Descriptions can be ${AD_LIMITS.description} characters at most.`)),
    check("pathLength", "copy", 1, "Display path", none(paths.filter((p) => adLength(p) > AD_LIMITS.path || /\s/.test(p)).map(quoted), paths.length ? "The display path fits." : "No display path typed.", `Each part of the path can be ${AD_LIMITS.path} characters, with no spaces.`)),
    check("duplicates", "copy", 2, "Repeated headlines", same.length ? ["fail", "Two headlines are the same.", same] : none(near, "No two headlines are the same.", "Some headlines differ in one word only.", "warning")),
    check("termInHeadline", "copy", 2, "Search term in a headline",
      !words.length ? ["notChecked", "The search term has no word to look for."]
        : hits.includes(words.length) ? ["pass", "A headline has the whole search term."]
          : hits.some(Boolean) || matches.some((m) => m.partly) ? ["warning", "No headline has every main word of the search term.", words.map(quoted)]
            : ["fail", "No headline uses the search term.", words.map(quoted)]),
    check("variety", "copy", 1, "Variety of headlines", most >= 2 && most * 2 >= ad.headlines.length ? ["warning", `${most} of ${ad.headlines.length} headlines start with the same word.`, [quoted(first)]] : ["pass", "The headlines start in different ways."]),
    check("action", "copy", 1, "Something to do", acts ? ["pass", "The ad says what to do."] : english ? ["warning", "Nothing says what to do, such as “Book” or “Get a quote”."] : ["notChecked", "We only check this in English."]),
  ];
}

function policy(ad: SearchAd): Check[] {
  const text = [...ad.headlines, ...ad.descriptions, ...ad.sitelinks], everywhere = [...text, ...ad.path.filter(Boolean)];
  const marks = (s: string) => s.match(/[!！]/g)?.length ?? 0;
  const loud = [...ad.headlines.filter(marks), ...ad.descriptions.filter((d) => marks(d) > 1), ...everywhere.filter((s) => /[!！]{2}|\?{2}|\.{2}/.test(s))];
  const capitals = shouted(ad.headlines, [...ad.descriptions, ...ad.sitelinks], ad.business);
  // Both lists are English. In another language nothing found says nothing.
  const listed = (found: string[], good: string, bad: string, result?: CheckResult): Verdict => (!found.length && ![null, "en"].includes(tongueOf(text.join("\n"))) ? ["notChecked", "We only check this in English."] : none(found, good, bad, result));
  const matching = (find: (text: string) => string | null) => text.flatMap((t) => (find(t) ? [quoted(find(t)!)] : []));
  return [
    check("exclamation", "policy", 3, "Exclamation marks", none(loud.map(quoted), "Punctuation is within the rules.", "Google’s ad rules don’t allow “!” in a headline, two in a description or repeated punctuation.")),
    check("capitals", "policy", 2, "Words in capitals", none(capitals.words.map(quoted), "No words are shouted.", capitals.shouting ? "Google’s ad rules don’t allow words in capitals to stand out." : "Google may refuse words in capitals that aren’t a known short form.", capitals.shouting ? "fail" : "warning")),
    check("symbols", "policy", 2, "Symbols and emoji", none(text.filter((t) => DECORATION.test(t)).map(quoted), "No decorative symbols.", "Google’s ad rules don’t allow emoji or symbols used as decoration.")),
    check("phone", "policy", 2, "Phone numbers", none(matching(phone), "No phone number in the text.", "Google’s ad rules don’t allow phone numbers in ad text. Use a call extension.")),
    check("superlatives", "policy", 1, "Claims that need proof", listed(matching(phrase(AD_SUPERLATIVES)), "No claim that needs proof.", "Google may refuse these without proof on the landing page.", "warning")),
    check("restricted", "policy", 2, "Restricted phrases", listed(matching(phrase(AD_RESTRICTED)), "No restricted phrase.", "Google’s ad rules don’t allow claims and phrases like these.")),
  ];
}

/** The web address's scheme, or null when it isn't a web address. */
function scheme(url: string): "http" | "https" | null {
  const typed = /^(https?):\/\//i.exec(url)?.[1]?.toLowerCase() as "http" | "https" | undefined;
  return typed && URL.canParse(url) && new URL(url).hostname.includes(".") ? typed : null;
}

/** Where an ad leads, and whether that page opened when the test started. */
export function landingChecks(fields: Record<string, string>): Check[] {
  const finalUrl = (fields.finalUrl ?? "").trim(), links = scheme(finalUrl), opened = fields.landing;
  return [
    check("finalUrl", "landing", 3, "Final URL",
      links === "https" ? ["pass", "The link is secure."]
        : links === "http" ? ["warning", "Use an https:// address.", [finalUrl]]
          : ["fail", finalUrl ? "The final URL isn’t a web address that starts with https://." : "No final URL typed.", finalUrl ? [finalUrl] : []]),
    check("landingOpens", "landing", 3, "Landing page opens",
      opened === "ok" ? ["pass", "The landing page opened."]
        : opened === "failed" ? ["fail", "The landing page didn’t open when the test started."]
          : ["notChecked", "The landing page wasn’t opened."]),
  ];
}

/** What the server read from the landing page when the test started is in the subject's fields. */
function landing(ad: SearchAd, fields: Record<string, string>): Check[] {
  const opened = fields.landing, words = mainWords(ad.term);
  const has = opened === "ok" && fields.landingText?.trim() ? found(ad.term, `${fields.landingTitle ?? ""}\n${fields.landingText}`) : null;
  return [...landingChecks(fields), check("messageMatch", "landing", 2, "Page repeats the search",
    !words.length || has === null ? ["notChecked", words.length ? "We didn’t read the landing page." : "The search term has no word to look for."]
      : has.hits === words.length ? ["pass", "The page uses the words of the search."]
        : has.hits || has.partly ? ["warning", "The page uses only some words of the search.", words.map(quoted)]
          : ["fail", "The page doesn’t repeat what the ad promises.", words.map(quoted)])];
}

export function adChecks(subject: Subject): Check[] {
  const ad = readAd(subject), typed = ad.sitelinks.length, long = tooLong(ad.sitelinks, AD_LIMITS.sitelink);
  const sitelinks = check("sitelinks", "copy", 0, "Sitelinks",
    !typed ? ["warning", "Ads with sitelinks take up more room."]
      : long.length ? ["warning", `A sitelink can be ${AD_LIMITS.sitelink} characters at most.`, long]
        : typed > AD_LIMITS.sitelinks ? ["warning", `Only ${AD_LIMITS.sitelinks} sitelinks can show.`]
          : ["pass", `${typed} typed.`]);
  return [...copy(ad), sitelinks, ...policy(ad), ...landing(ad, subject.fields)];
}
