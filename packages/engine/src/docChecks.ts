// The free checks of a deck, a proposal, a one-pager, a job post and a press release. They count and look for words, warn at most, and never lower a grade.
import { inEnglish } from "./adChecks.ts";
import { readDoc, readJob, words, type DocFacts } from "./doc.ts";
import { plural } from "./figures.ts";
import { graphemes } from "./post.ts";
import type { Check, CheckArea, Subject } from "./types.ts";

type Result = Exclude<Check["result"], "fail">;
const check = (id: string, area: CheckArea, title: string, result: Result, detail: string, examples: string[] = []): Check => ({ id, area, title, result, detail, examples: examples.slice(0, 5), weight: 0 });
const count = (n: number) => n.toLocaleString("en-US");

// A sum of money: a sign, a currency's code or its name beside a number, or a price as it is written in Europe ("1.200,-").
const CODES = "USD|EUR|GBP|CAD|AUD|NZD|CHF|JPY|INR|SEK|NOK|DKK|PLN|SGD|HKD|AED|ZAR|BDT|kr|zł|Rs\\.?";
const NUMBER = "\\d(?:[\\d.,’']*\\d)?", MONEY = new RegExp(`\\p{Sc}\\s?${NUMBER}|(?<!\\p{L})(?:${CODES})\\s?${NUMBER}|${NUMBER}\\s?[kK]?\\s?\\p{Sc}|${NUMBER}\\s?[kK]?\\s?(?:${CODES})(?!\\p{L})|${NUMBER}\\s?[kK]?\\s?(?:[Dd]ollars?|[Ee]uros?|[Pp]ounds?)(?!\\p{L})|\\d,-`, "gu");
/** What a company raised, earns or spends says nothing about a price or a salary. Neither does a weight. */
const HUGE = /^\s?(?:k\s?)?(?:million|m|mn|bn|billion)(?![\p{L}\p{N}])/iu, NOT_A_PRICE = /(?<!\p{L})(?:raised|raising|revenues?|funding|funded)(?!\p{L})/iu, WEIGHT = /(?<!\p{L})(?:lift|lifting|carry|carrying|move|weighs?|weighing)(?!\p{L})/iu, BUDGET = /(?<!\p{L})budgets?(?!\p{L})/iu;
/** Whether a text names a price or a pay. What stands around an amount in its own sentence says what it is. */
function amounts(text: string, not?: RegExp): boolean {
  return [...text.matchAll(MONEY)].some((m) => {
    const end = m.index + m[0].length, before = text.slice(Math.max(0, m.index - 40), m.index).split(/[.!?;\n](?:\s|$)/).at(-1)!, after = text.slice(end, end + 25).split(/[.!?;\n](?:\s|$)/)[0]!, around = `${before} ${after}`;
    return !HUGE.test(text.slice(end, end + 12)) && !NOT_A_PRICE.test(around) && !not?.test(around) && !(/pounds?$/i.test(m[0]) && WEIGHT.test(before));
  });
}
// Pay is also written without a currency: "Salary: 32,000", "18 an hour", "45k-55k".
const PAY = [
  /(?<!\p{L})(?:salary|pay|wages?)(?!\p{L})[^.!?\n\d]{0,30}\d[\d.,]*\d(?!\d|st|nd|rd|th|\s?%|\s?(?:days?|weeks?|months?|years?|hours?|people|staff)(?!\p{L}))/iu,
  /\d\d[\d.,]*\s?k?\s?(?:an hour|per hour|a year|per year)(?!\p{L})/iu,
  /(?<![\d.,])\d{2,3}\s?k?\s?(?:-|–|to)\s?\d{2,3}\s?k(?![\p{L}\p{N}])(?!\s(?:users|customers|people|visitors|followers|orders))/iu,
];
const paysIn = (text: string) => amounts(text, BUDGET) || PAY.some((re) => re.test(text));
// A result with a number behind it: a share, a multiple, money, a change from one number to another, or time and people counted.
const UNITS = "seconds?|minutes?|hours?|days?|weeks?|months?|years?|people|customers?|users?|clients?|patients?|members?|visitors?|employees?|staff";
const PROOF = [/\d\s?(?:%|percent(?!\p{L}))/iu, /(?<![x×\d.,]\s?)\d[\d.,]*\s?[x×](?!\s?\d)(?![\p{L}])/iu, /(?<!\p{L})from\s[^.!?\n\d]{0,20}(?!(?:19|20)\d\d(?!\d))\d[^.!?\n]{0,40}?\sto\s[^.!?\n\d]{0,20}\d/iu, new RegExp(`\\d\\s(?:(?:more|fewer|extra|new)\\s)?(?:${UNITS})(?!\\p{L})`, "iu")];
const proves = (text: string) => text.search(MONEY) >= 0 || PROOF.some((re) => re.test(text));
// Phone numbers as people write them. Dates, spans of years and a table's numbers aren't phone numbers.
const PHONE = [/\+\d(?:[\s().-]{0,2}\d){7,14}(?!\d)/, /\(\d{2,5}\)\s?\d{2,4}[\s.-]?\d{3,4}/, /(?<![\d.,-])0\d(?:[\s/-]?\d){7,10}(?!\d)/, /(?<!\d)(?:\d{2}\.){4}\d{2}(?!\d)/, /(?<!\d)\d{3}[\s.-]\d{3}[\s.-]\d{4}(?!\d)/];
const hasPhone = (text: string) => PHONE.some((re) => re.test(text));
const SITE = /(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|ai|app|dev|eu|uk|de|fr|es|nl|ca|au|example)(?![\p{L}\p{N}])/iu;
const NEXT = new RegExp(`(?<!\\p{L})(?:${["contact", "call", "book", "reply", "schedule", "next steps?", "get in touch", "e-?mail", "talk to", "get started", "visit", "join", "try", "accept", "confirm", "approve", "signature", "signed", "(?<!(?:a|the|good|first|no|every|each|this|sure|clear) )sign (?:here|below|up|and|the|this|it)"].join("|")})(?!\\p{L})`, "iu");
/** A way on: an address, a phone number, or a word that asks for something. */
const leadsOn = (text: string) => /@|https?:\/\//i.test(text) || SITE.test(text) || hasPhone(text) || NEXT.test(text);

const MANY_SLIDES = 20, SLIDE_WORDS = 75, SMALL = 0.025, PROPOSAL_WORDS = 4000, WORDS_A_MINUTE = 230, ONE_PAGER_WORDS = 600;
const NO_WORDS = "There are no words behind the pictures to check.";

/** The checks of a deck, a proposal or a one-pager. None without what was read from the file. */
export function docChecks(subject: Subject, facts?: DocFacts): Check[] {
  if (!facts) return [];
  const { file, form } = readDoc(subject), { sheets, total, shown } = facts, deck = subject.type === "deck", skim = subject.type === "onePager", one = deck ? "slide" : "page", One = deck ? "Slide" : "Page";
  const texts = sheets.map((s) => s.text), all = texts.join("\n"), spoken = sheets.reduce((n, s) => n + s.words, 0), mute = facts.scanned || spoken === 0, cut = total > shown, picture = !!file?.mime.startsWith("image/");
  // A long page's text is cut, so what isn't found in it may still be there.
  const clipped = (some: DocFacts["sheets"]) => some.some((s) => words(s.text) < s.words), part = cut || clipped(sheets);
  const out: Check[] = [], add = (...a: Parameters<typeof check>) => out.push(check(...a));

  add("look", "layout", "The design", facts.drawn ? "pass" : "notChecked", facts.drawn ? "Shown as designed."
    : file ? "Uploaded as a PowerPoint or Word file, so people saw its words and pictures without the design. Export a PDF to test the real look."
      : "Pasted as text, so people saw the words without a design. Upload a PDF to test the real look.");
  add("cut", "layout", "How much was shown", cut ? "warning" : "pass", cut ? `Only the first ${shown} of ${total} were shown.` : "All of it was shown.");
  if (facts.hidden > 0) add("pictures", "layout", "Pictures", "warning", facts.hidden === 1 ? "1 picture is in a format climbOS can’t show, such as EMF or SVG, and was left out." : `${facts.hidden} pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out.`);
  else if (facts.embedded > 0) add("pictures", "layout", "Pictures", "notChecked", facts.embedded === 1 ? "1 embedded file wasn’t opened." : `${facts.embedded} embedded files weren’t opened.`);
  else add("pictures", "layout", "Pictures", "pass", "No picture was left out.");
  add("readable", "substance", "Text behind the pages", mute ? "warning" : "pass", !mute ? "The words are real text, which a screen reader and a search can read."
    : picture ? "This is a picture with no text behind it. A screen reader, a search and copy-and-paste get nothing." : "The pages are pictures with no text behind them. A screen reader, a search and copy-and-paste get nothing.");

  const end = skim ? all : texts.slice(-3).join("\n"), leads = leadsOn(end);
  if (mute) add("next", "substance", "Next step", "notChecked", NO_WORDS);
  else if (cut && !(skim && leads)) add("next", "substance", "Next step", "notChecked", "The end wasn’t shown, so it wasn’t read.");
  else if (leads) add("next", "substance", "Next step", "pass", "The end says what to do next or how to reach you.");
  else if (clipped(skim ? sheets : sheets.slice(-3))) add("next", "substance", "Next step", "notChecked", "Only the start of a long page was read, and it names no next step.");
  else if (!inEnglish(texts)) add("next", "substance", "Next step", "notChecked", "climbOS looks for a next step in English only.");
  else add("next", "substance", "Next step", "warning", "The end names no next step and no way to reach you.");

  if (deck) {
    add("slides", "layout", "Number of slides", total > MANY_SLIDES ? "warning" : "pass", total > MANY_SLIDES ? `${total} slides. People who are sent a deck rarely get past 15 to 20.` : `${plural(total, "slide")}.`);
    const wordy = sheets.flatMap((s, i) => (s.words > SLIDE_WORDS ? [`Slide ${i + 1}: ${s.words} words`] : []));
    if (mute) add("wordy", "layout", "Words on a slide", "notChecked", NO_WORDS);
    else add("wordy", "layout", "Words on a slide", wordy.length ? "warning" : "pass", wordy.length ? `${plural(wordy.length, "slide")} ${wordy.length === 1 ? "has" : "have"} more than ${SLIDE_WORDS} words.` : `No slide has more than ${SLIDE_WORDS} words.`, wordy);
    const small = sheets.flatMap((s, i) => (s.smallest !== null && s.smallest < SMALL ? [`Slide ${i + 1}`] : []));
    if (!facts.drawn || mute || sheets.every((s) => s.smallest === null)) add("small", "layout", "Small text", "notChecked", "The size of text is only known from a PDF with real text.");
    else add("small", "layout", "Small text", small.length ? "warning" : "pass", small.length ? `${plural(small.length, "slide")} ${small.length === 1 ? "has" : "have"} text too small to read on a phone or across a room.` : "No text is too small to read.", small);
    const untitled = sheets.flatMap((s, i) => (s.title.trim() ? [] : [`Slide ${i + 1}`])), many = untitled.length > sheets.length / 3;
    if (mute) add("titles", "substance", "Slide titles", "notChecked", NO_WORDS);
    else add("titles", "substance", "Slide titles", many ? "warning" : "pass", many ? `${untitled.length} of ${plural(sheets.length, "slide")} have no title, so someone who skims can’t follow the story.` : "Most slides have a title.", many ? untitled : []);
  } else if (!skim) {
    const at = texts.findIndex((t) => amounts(t));
    if (at >= 0) add("price", "substance", "Price", "pass", `An amount is on page ${at + 1}.`);
    else if (mute || part) add("price", "substance", "Price", "notChecked", mute ? NO_WORDS : "No price in the part that was read. The rest wasn’t read.");
    else add("price", "substance", "Price", "warning", "No price found in the text. If the price is in a picture, people can still see it.");
    const long = spoken > PROPOSAL_WORDS, read = `${count(spoken)} words, about ${plural(Math.max(1, Math.round(spoken / WORDS_A_MINUTE)), "minute")} to read.`;
    if (mute || (cut && !long)) add("length", "layout", "Length", "notChecked", mute ? NO_WORDS : "Only part of it was read, so its length isn’t known.");
    else add("length", "layout", "Length", long ? "warning" : "pass", long ? `${read} Move what a decision doesn’t need to an appendix.` : read);
  } else {
    const most = form === "caseStudy" ? 4 : form === "onePager" ? 2 : null;
    // Only a PDF or a picture has pages of its own. The others are laid out for the test.
    if (most) add("pages", "layout", "Number of pages", total > most ? "warning" : "pass", `${facts.drawn ? "" : "About "}${plural(total, one)}.${total > most ? ` A ${form === "caseStudy" ? "case study" : "one-pager"} reads best in ${most} or fewer.` : ""}`);
    if (form === "onePager") {
      const wordy = spoken > ONE_PAGER_WORDS;
      if (mute) add("wordy", "layout", "Words", "notChecked", NO_WORDS);
      else add("wordy", "layout", "Words", wordy ? "warning" : "pass", wordy ? `${count(spoken)} words. A one-pager gets a glance, so keep it under ${ONE_PAGER_WORDS}.` : `${plural(spoken, "word")}.`);
    }
    if (form === "caseStudy") {
      if (proves(all)) add("proof", "substance", "Proof", "pass", "A number backs the result.");
      else if (mute || part) add("proof", "substance", "Proof", "notChecked", mute ? NO_WORDS : "No number in the part that was read. The rest wasn’t read.");
      else add("proof", "substance", "Proof", "warning", "climbOS found no figure for the result.");
    }
  }
  return out;
}

/** Phrases that can put people off or shut them out. What serves young people, a firm called Young, a language that is taught, and a phrase the post rules out itself are left alone. */
const alone = (p: string) => new RegExp(`(?<![\\p{L}\\p{N}])${p}(?![\\p{L}\\p{N}])`, "iu"), NOT = "(?<!(?:no|not|without) )", LANGUAGE = "(?<!(?!English)\\p{Lu}\\p{Ll}+ )";
const WORDING = [
  // "Young" with a capital is a name, unless a sentence starts with it.
  /(?<![\p{L}\p{N}-])(?:young|YOUNG|(?<=(?:^|[.!?:•*-])\s*)Young(?=,? \p{Ll}))(?![\p{L}\p{N}])(?! (?:people|persons?|adults?|children|offenders?|carers?|learners?|families|patients?|women|men|girls|boys|readers?|minds))/mu,
  ...["youthful", `${NOT}recent graduates?`, "digital natives?", "(?<!non[- ])native English speakers?"].map(alone),
  // Without the "i", so a capital still says that a language comes before it.
  new RegExp(`(?<![\\p{L}\\p{N}])(?<![Nn]on[- ])${LANGUAGE}[Nn]ative [Ss]peakers?(?![\\p{L}\\p{N}])(?! (?:of|in) (?!English))`, "u"),
  ...["mother[- ]tongue English", "English mother[- ]tongue", "able[- ]bodied", "manpower", "(?<!or |[/)])he will", "(?<!or |[/)])she will", "salesm[ae]n", "chairm[ae]n", "work hard,? play hard"].map(alone),
  /(?<!\p{L})under (?:the age of )?[2-4]\d(?: years old| years of age|(?=\s*(?:[.;:!?)]|,(?!\d)|$))(?!\.\d)|(?= (?:and|or|only|preferred)(?!\p{L})))/iu,
];
const TITLE_LENGTH = 60, HYPE = /(?<!\p{L})(?:ninja|rockstar|guru|wizard|superstar)s?(?!\p{L})/iu;
/** RN and ICU are how a job is called. NIGHT BAKER is shouting. */
const shouts = (s: string) => { const w = s.match(/\p{L}+/gu) ?? []; return s === s.toUpperCase() && s !== s.toLowerCase() && (w.some((x) => x.length > 4) || w.filter((x) => x.length > 3).length > 1); };
const LIST = /^\s*(?:[-*•–—·▪◦●✓✔➤→]|\d{1,2}[.)])\s+\S/u;
const NEEDS = /^(?:(?:key|minimum|basic|job|role|our|your|essential|main|required|preferred|the)\s+)*(?:requirements|qualifications|criteria|must[- ]haves?|you have|you(?:['’]ll| will) have|what you(?:['’]ll| will)? (?:bring|need)|who you are|skills and experience)(?:\s+(?:and|&|for|of)\s+[\p{L} ]+)?$/iu;
const MOST_NEEDS = 10;
/** How many lines the longest list of requirements has. A list with marks ends at the next line without one, and a list without marks at the next empty line. */
function needs(text: string): number {
  let most = 0, n: number | null = null, marked = true;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const line = raw.trim(), end = () => { most = Math.max(most, n ?? 0); n = null; };
    if (NEEDS.test(line.replace(/[#*_:]+/g, " ").trim())) { end(); n = 0; continue; }
    if (n === null) continue;
    if (!line) { if (n > 0 && !marked) end(); continue; }
    if (n === 0) marked = LIST.test(line);
    if (marked ? LIST.test(line) : !/^\p{Ll}/u.test(line)) n++;
    // A line that starts with a small letter carries on the one before it: that is prose, cut to a width.
    else if (marked) end();
    else n = null;
  }
  return Math.max(most, n ?? 0);
}
const APPLY = /@|https?:\/\/|www\.|(?<!\p{L})(?:apply|applying|applications?|cv|r[eé]sum[eé]s?|cover letter|send|email|e-mail|contact|call|get in touch|write to)(?!\p{L})/iu;

export function jobChecks(subject: Subject): Check[] {
  const ad = readJob(subject), n = words(ad.text), english = inEnglish([ad.title, ad.text]), long = graphemes(ad.title);
  const hype = HYPE.exec(ad.title)?.[0], title = long > TITLE_LENGTH ? `The title is ${long} characters. Job sites cut it off after about ${TITLE_LENGTH}.` : shouts(ad.title) ? "The title is all capitals." : hype ? `Few people search for “${hype}”. Use the name of the job.` : null;
  const paid = ad.pay !== "" || paysIn(ad.text), placed = ad.place !== "" || ad.where !== "", list = needs(ad.text), flat = ad.text.replace(/\s+/g, " "), found = WORDING.flatMap((re, i) => re.exec(i ? flat : ad.text)?.[0] ?? []), told = APPLY.test(ad.text) || hasPhone(ad.text);
  return [
    check("title", "substance", "Job title", title ? "warning" : "pass", title ?? "The title is short and plain."),
    check("pay", "substance", "Pay", paid ? "pass" : "warning", paid ? "The pay is shown." : "No pay is shown. Many job seekers skip a post without it, and some places require it."),
    check("place", "substance", "Place", placed ? "pass" : "warning", placed ? "The post says where the work is." : "Nothing says where the work is, or whether it can be done from home."),
    check("length", "layout", "Length", n < 100 || n > 900 ? "warning" : "pass", `${count(n)} ${n === 1 ? "word" : "words"}.${n < 100 ? " That is too short to tell what the job is like." : n > 900 ? " Few people read a post this long to the end." : ""}`),
    check("requirements", "substance", "Requirements", list > MOST_NEEDS ? "warning" : "pass", list > MOST_NEEDS ? `${list} requirements in one list. People who could do the job rule themselves out. Keep what is really needed.` : "No long list of requirements."),
    found.length ? check("wording", "substance", "Wording", "warning", "Some words can put good people off, or read as ruling them out.", found)
      : english ? check("wording", "substance", "Wording", "pass", "No words found that rule people out.") : check("wording", "substance", "Wording", "notChecked", "climbOS checks the wording in English only."),
    told ? check("apply", "substance", "How to apply", "pass", "The post says how to apply.")
      : english ? check("apply", "substance", "How to apply", "warning", "Nothing says how to apply. Add a line with what to send and where.") : check("apply", "substance", "How to apply", "notChecked", "climbOS looks for how to apply in English only."),
  ];
}

const HEADLINE = 100, QUOTE_WORDS = 8;
/** What stands between quotation marks, in the ways languages write them. A quote may hold another one with other marks. An apostrophe opens and closes nothing. */
function quotesIn(text: string): string[] {
  const all = [/“((?:[^“”]|“[^“”]*”)*)”/g, /”([^“”„]*)”/g, /„([^„“”]*)[“”]/g, /"([^"]*)"/g, /「((?:[^「」]|「[^「」]*」)*)」/g, /(?<![\p{L}\p{N}])‘((?:[^‘’]|’(?=\p{L})){0,800})’(?!\p{L})/gu, /(?<![\p{L}\p{N}])'((?:[^'\n]|'(?=\p{L})){0,800})'(?!\p{L})/gu];
  // French opens with « and German with ». The first one in a text says which it is.
  all.push(/[«»]/.exec(text)?.[0] === "»" ? /»([^«»]*)«/g : /«([^«»]*)»/g);
  return all.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));
}
/** `text` is the release's own words, and `subjectLine` the email's subject, which journalists read as its headline. */
export function pressChecks(text: string, subjectLine: string): Check[] {
  const head = graphemes(subjectLine.trim()), n = words(text), quoted = quotesIn(text).some((q) => words(q) >= QUOTE_WORDS), reach = /[^\s@]@[^\s@.]+\.[^\s@]/.test(text) || hasPhone(text);
  return [
    head ? check("headline", "substance", "Headline", head > HEADLINE ? "warning" : "pass", head > HEADLINE ? `The headline is ${head} characters. Keep it under ${HEADLINE}.` : "The headline is a good length.") : check("headline", "substance", "Headline", "notChecked", "There is no headline to check."),
    quoted ? check("quote", "substance", "Quote", "pass", "Someone is quoted.") : inEnglish([text, subjectLine]) ? check("quote", "substance", "Quote", "warning", "Nobody is quoted. Journalists look for a sentence they can use.") : check("quote", "substance", "Quote", "notChecked", "climbOS found no quote, but it knows how quotes are marked in some languages only."),
    check("contact", "substance", "Press contact", reach ? "pass" : "warning", reach ? "There is a way to reach you." : "No email address or phone number for journalists."),
    check("length", "layout", "Length", n < 150 || n > 800 ? "warning" : "pass", `${count(n)} ${n === 1 ? "word" : "words"}.${n < 150 ? " That leaves a journalist with little to write from." : n > 800 ? " Most releases fit in 300 to 500." : ""}`),
  ];
}
