// The free checks of a deck, a proposal, a one-pager, a job post and a press release. They count and look for words, warn at most, and never lower a grade.
import { inEnglish } from "./adChecks.ts";
import { blanksIn, takesBlanks } from "./blanks.ts";
import { PDF, placeLine, PPTX, readDoc, readJob, words, type DocFacts } from "./doc.ts";
import { plural } from "./bits.ts";
import { cvChecks } from "./everydayChecks.ts";
import { PAY_CURRENCY, PAY_NUMBER, PAY_PERIOD, sumsIn } from "./pay.ts";
import { graphemes } from "./post.ts";
import type { Check, CheckArea, Subject } from "./types.ts";

type Result = Exclude<Check["result"], "fail">;
const check = (id: string, area: CheckArea, title: string, result: Result, detail: string, examples: string[] = []): Check => ({ id, area, title, result, detail, examples: examples.slice(0, 5), weight: 0 });
const count = (n: number) => n.toLocaleString("en-US");

/** "4800USD" as "4800 USD", so its currency is read. */
const GLUED = new RegExp(String.raw`(\dk?)(?=\p{L})(?=${PAY_CURRENCY})`, "giu"), spaced = (text: string) => text.replace(GLUED, "$1 ");
const CURRENCY = new RegExp(`${PAY_CURRENCY}|(?<!\\p{L})(?:lpa|lakhs?|lacs?)(?!\\p{L})`, "iu");
/** What only looks like money: PHP 8.2, a 20 ft trailer, 30 sek, CAD 2024. */
const NO_MONEY = /^(?:(?:php|ft|rm) ?\d{1,2}(?:\.\d+)?|\d{1,2}(?:\.\d+)? ?(?:php|ft|rm)|cad ?(?:19|20)\d\d)$/iu, SEK = /\bsek\b/;
const WEIGHT = /(?<!\p{L})(?:lift|lifting|carry|carrying|move|weighs?|weighing)(?!\p{L})/iu;
/** What a company raised, earns or spends says nothing about a price. */
const HUGE = /^\s?(?:k\s?)?(?:million|m|mn|bn|billion)(?![\p{L}\p{N}])/iu, NOT_A_PRICE = /(?<!\p{L})(?:raised|raising|revenues?|funding|funded)(?!\p{L})/iu;
/** Where a sentence ends. "approx. £28,000" goes on. */
const ENDS = /\n|[!?;](?:\s|$)|(?<!(?<!\p{L})(?:approx|p\.a|c|ca|incl|excl|e\.g|i\.e|min|max|est|rs|no))\.(?:\s|$)/iu;
type Amount = { said: string; before: string; after: string; period: boolean; huge: boolean };
const LOOK = 200;
/** The sums of money in a text, each with what stands around it in its own sentence. */
function moneyIn(text: string): Amount[] {
  return sumsIn(text).flatMap((s) => {
    const said = text.slice(s.at, s.end), before = text.slice(Math.max(0, s.at - LOOK), s.at).split(ENDS).at(-1)!, tail = text.slice(s.end, s.end + LOOK), after = tail.split(ENDS)[0]!, huge = HUGE.exec(tail)?.[0] ?? "";
    if (!CURRENCY.test(said) || SEK.test(said) || (!s.period && NO_MONEY.test(said)) || (/pounds?$/iu.test(said) && WEIGHT.test(before.slice(-40)))) return [];
    return [{ said: said + huge, before, after, period: s.period || /lpa$/iu.test(said), huge: huge !== "" }];
  });
}
/** Whether a text names a price. */
const priced = (text: string) => moneyIn(spaced(text)).some((m) => !m.huge && !NOT_A_PRICE.test(`${m.before.slice(-40)} ${m.after.slice(0, 25)}`));

// The pay is an amount with a word for pay or a period in its sentence, and nothing there that makes it another amount.
const PAID = String.raw`(?:salary|salaries|wages?|pay|rates?|compensation|remuneration)`, PAY_WORD = new RegExp(String.raw`(?<!(?:you|they|clients|customers) )(?<!\p{L})${PAID}(?!\p{L})`, "iu");
const OTHER = /(?<!\p{L})(?:turnover|revenues?|sales|profits?|clients?|customers?|suppliers?|bonus(?:es)?|commission|referral|budgets?|spend(?:ing)?|donat\p{L}*|rais(?:ed|ing)|fund(?:s|ed|ing)?|invoices?|grants?|allowances?|discounts?|fees?|rent|worth|costs?|expenses|sav(?:e|es|ing|ings))(?!\p{L})/iu;
/** "Sales assistant" and "customer service" name a job or a team, and no other amount. */
const ROLE = /(?<!\p{L})(?:sales|customer|client|grants?|rent|cost)(?= (?:(?!(?:per|of|for|to|from|and|or|in|on|at|by|with|a|the|is|are|was|were|our|your|their|we|you|pays?|paid)(?!\p{L}))[\p{L}-]+ )?(?:assistant|advis[eo]r|manager|officer|engineer|executive|rep(?:resentative)?|associate|consultant|agent|director|lead(?:er)?|specialist|analyst|administrator|co-?ordinator|controller|supervisor|accountant|negotiator|collector|clerk|service|support|success|care|team|department|floor|staff|role|job)s?(?!\p{L}))/giu;
/** "£30,000 plus bonus" is still the pay. */
const EXTRAS = /(?:\+|&|(?<!\p{L})(?:plus|and|with|excluding|before)(?!\p{L}))[^.!?;+&]{0,40}?(?<!\p{L})(?:bonus(?:es)?|commission|allowances?)(?!\p{L})/giu;
const isOther = (around: string) => OTHER.test(around.replace(EXTRAS, "").replace(ROLE, ""));
/** The heading "Salary" on a line of its own belongs to the amount under it. */
const HEADED = new RegExp(String.raw`^([ \t#*_•-]*(?:\p{L}+ ){0,2}${PAID}(?: \p{L}+){0,2})[ \t:*_]*\n\s*(?=\P{L})`, "gimu");
const RANGE = String.raw`${PAY_NUMBER}(?: ?(?:-|–|—|to|and) ?${PAY_NUMBER})?`;
/** What may follow a number without a currency when it is an amount. A noun there says it counts something else. */
const NEXT_TO = String.raw`(?! ?(?:%|[-–—] ?\d))(?=${PAY_PERIOD}|\s*(?:$|[\n.,;:!?()+/|&-]|(?:plus|before|after|gross|net|and|or|depending|basic|basis|pro rata|annually|doe|with)(?!\p{L})))`;
const LINK = String.raw`(?:[\s:–—-]|(?<!\p{L})(?:is|are|of|from|at|about|around|up to|between|range|starts?|starting|now|currently|approx\.?|circa)(?!\p{L}))`;
// Without a currency, "pay" counts only as a noun, and a rate only when it is one of pay.
const NOUN = String.raw`(?<!\p{L})(?:salary|salaries|wages?|(?<!(?:we|you|they|who|to|will|and|not|clients|customers) )pay|compensation|remuneration|(?:hourly|daily|day|weekly|monthly|annual|pay|basic|base) rate)(?!\p{L})`;
const BARE = [
  new RegExp(String.raw`${NOUN}${LINK}{0,12}(?<n>${RANGE})${NEXT_TO}`, "giu"),
  // A larger number may stand further on: "Basic pay for the round 24,500".
  new RegExp(String.raw`${NOUN}[^.!?\n]{0,30}?(?<![\d.,])(?<n>(?=\d{1,3}[ ,.’']\d{3}|\d+ ?k)${RANGE})${NEXT_TO}`, "giu"),
  new RegExp(String.raw`(?<!\p{L})(?:earn|paid|pay)(?!\p{L})[^.!?\n\d]{0,30}(?<n>${RANGE})(?=${PAY_PERIOD})`, "giu"),
];
/** A year isn't an amount, unless the word for pay stands right before it: "Salary: 2000". */
const YEAR = /^(?:19|20)\d\d(?: ?(?:-|–|—|to|and) ?(?:19|20)\d\d)?$/, SAYS_SO = new RegExp(String.raw`${PAID}\s*(?::|is|of|from)\s*$`, "iu"), PERIOD = new RegExp(`^(?:${PAY_PERIOD})`, "iu");
const bare = (text: string): string | null => BARE.flatMap((re) => [...text.matchAll(re)].flatMap((m) => {
  const n = m.groups!.n!, at = m.index + m[0].lastIndexOf(n), per = PERIOD.exec(text.slice(at + n.length))?.[0] ?? "";
  return /\d\d/.test(n) && (!YEAR.test(n) || SAYS_SO.test(text.slice(Math.max(0, at - 40), at)) || per) ? [n + per] : [];
}))[0] ?? null;
/** "Up to 42k a year" and "17.50/hr": thousands or cents, paid for a period. */
const TIMED = new RegExp(String.raw`(?<![\p{L}\p{N}.,-])(?:\d{2,3} ?k|\d{1,3}[.,]\d{2})(?=${PAY_PERIOD})`, "giu");
const timed = (text: string): string | null => [...text.matchAll(TIMED)].flatMap((m) => {
  const after = text.slice(m.index + m[0].length, m.index + LOOK);
  return isOther(`${text.slice(Math.max(0, m.index - LOOK), m.index).split(ENDS).at(-1)} ${after.split(ENDS)[0]}`) ? [] : [m[0] + (PERIOD.exec(after)?.[0] ?? "")];
})[0] ?? null;
/** "45k-55k" with nothing that says what it is. */
const THOUSANDS = new RegExp(String.raw`(?<![\p{L}\p{N}.,-])(?:\d{2,3} ?k? ?(?:-|–|—|to) ?)?\d{2,3} ?k(?![\p{L}\p{N}])${NEXT_TO}`, "iu");
const PERK = /^\W*(?:\p{L}+ ){0,2}(?:premium|supplement|weighting)(?!\p{L})/iu;
/** What a post's own words say of the pay: the amount that is said to be it, and any amount, which may be something else. */
function payRead(raw: string): { paid: string | null; amount: string | null } {
  const text = spaced(raw).replace(HEADED, "$1: "), all = moneyIn(text);
  const said = all.filter((m) => !m.huge && (m.period || PAY_WORD.test(`${m.before} ${m.after}`)) && ![m.before, m.after].some(isOther)), pay = said.find((m) => !PERK.test(m.after)) ?? said[0];
  let rest = "", from = 0;
  for (const s of sumsIn(text)) if (CURRENCY.test(text.slice(s.at, s.end))) { rest += `${text.slice(from, s.at)}; `; from = s.end; }
  rest += text.slice(from);
  return { paid: pay?.said.trim() ?? bare(rest) ?? timed(rest), amount: all[0]?.said.trim() ?? THOUSANDS.exec(rest)?.[0].trim() ?? null };
}
// A result with a number behind it: a share, a multiple, money, a change from one number to another, or time and people counted.
const UNITS = "seconds?|minutes?|hours?|days?|weeks?|months?|years?|people|customers?|users?|clients?|patients?|members?|visitors?|employees?|staff";
const PROOF = [/\d\s?(?:%|percent(?!\p{L}))/iu, /(?<![x×\d.,]\s?)\d[\d.,]*\s?[x×](?!\s?\d)(?![\p{L}])/iu, /(?<!\p{L})from\s[^.!?\n\d]{0,20}(?!(?:19|20)\d\d(?!\d))\d[^.!?\n]{0,40}?\sto\s[^.!?\n\d]{0,20}\d/iu, new RegExp(`\\d\\s(?:(?:more|fewer|extra|new)\\s)?(?:${UNITS})(?!\\p{L})`, "iu")];
/** "Waste halved", and not "a halved loaf" or "it doubled as a café". */
PROOF.push(/(?<!\p{L})(?<!(?:an?|the) )(?:halved|doubled|tripled|trebled|quadrupled)(?!\p{L})(?! (?:as|up|down|over)(?!\p{L}))/iu);
/** When a place is open is no result. */
const OPENING = /(?<!\p{L})(?:open(?: for)? \d+ (?:hours|days)|24 hours a day|7 days a week|24\/7)(?!\p{L})/giu;
export const proves = (raw: string) => { const text = raw.replace(OPENING, " "); return /\p{Sc}\s?\d/u.test(text) || moneyIn(spaced(text)).length > 0 || PROOF.some((re) => re.test(text)); };
// Phone numbers as people write them. Dates, spans of years and a table's numbers aren't phone numbers.
const PHONE = [/\+\d(?:[\s().-]{0,2}\d){7,14}(?!\d)/, /\(\d{2,5}\)\s?\d{2,4}[\s.-]?\d{3,4}/, /(?<![\d.,-])0\d(?:[\s/-]?\d){7,10}(?!\d)/, /(?<!\d)(?:\d{2}\.){4}\d{2}(?!\d)/, /(?<!\d)\d{3}[\s.-]\d{3}[\s.-]\d{4}(?!\d)/];
export const hasPhone = (text: string) => PHONE.some((re) => re.test(text));
const SITE = /(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|ai|app|dev|eu|uk|de|fr|es|nl|ca|au|example)(?![\p{L}\p{N}])/iu;
/** A domain alone on its line is an address, whatever it ends in. A file's name isn't. */
const ALONE = /^[ \t]*(?:[\p{L}\p{N}][\p{L}\p{N}-]+\.)+(?!(?:pdf|docx?|pptx?|xlsx?|csv|zip|txt|html?|png|jpe?g|gif|svg|mp4|md|js)(?!\p{L}))\p{L}{2,24}(?:\/\S*)?[ \t]*$/imu;
// A word that asks for something starts its clause, or has a capital where the line before it ran on: "Thank you Contact Ada". What follows it is whom or what to turn to.
const STARTS = String.raw`(?<![\p{L}\p{N}'’][ \t]{0,3})`, BEFORE = String.raw`(?<!\p{L})(?:please|just|simply|ready to|like to|love to|want to|can|or|let['’]?s) `;
const WHOM = String.raw`(?:us|me|him|her|them|our|your|the|an?|this|it|now|today|here|back|free|directly|details?|information|in person)(?!\p{L})`;
/** A name: words with a capital, and not the capital a line's first letter has in "Centres". */
const PROPER = String.raw`\p{Lu}(?!(?:entres?|enters?|osts?|ounts?|ates?|olumes?|umbers?)(?!\p{L}))\p{Ll}+(?: \p{Lu}\p{Ll}+)?`;
const NAME = `(?:${PROPER})` + String.raw`(?=\s*(?:$|[\n.,:;!?()])| (?:for|on|at|or|to|and|in|by|with|today|now)(?!\p{L}))`, STOP = String.raw`(?=\s*(?:$|[\n.:!?_]))`;
/** The pattern with each of its letters in either case, but a name's. `(?-i:…)` would say so, and Node 22 and older browsers can't read it. */
const anyCase = (source: string) => source.split(PROPER).map((part) => part.replace(/\\(?:p\{\w+\}|.)|\[[^\]]*\]|\p{L}/gu, (c) => c.length > 1 ? c : `[${c.toLowerCase()}${c.toUpperCase()}]`)).join(PROPER);
const starting = (verbs: string, then: string) => [new RegExp(anyCase(`(?:${STARTS}|${BEFORE})(?:${verbs})(?!\\p{L})${then}`), "u"), new RegExp(`(?<!\\p{L})(?:${verbs.replace(/(^|\|)(\p{L})/gu, (_, bar: string, c: string) => bar + c.toUpperCase())})(?!\\p{L})${then}`, "u")];
const NEXT = [
  ...starting("contact|call|e-?mail|visit", `(?: (?:${WHOM}|${NAME}|on (?:${NAME}|\\d))|${STOP})`),
  ...starting("book|reply|join|try|accept|confirm|approve|download", `(?: (?:${WHOM}|${NAME}|by|to|on|and|before|with|below|for)(?!\\p{L})|${STOP})`),
  ...starting("talk|speak", " (?:to|with)(?!\\p{L})"), ...starting("write", " to(?!\\p{L})"), ...starting("schedule", " (?:an?|the|your|our|now|today|with)(?!\\p{L})"), ...starting("find us|reach us|reach me", " (?:at|on|in)(?!\\p{L})"), ...starting("come", "(?: and| to)? (?:see|meet|visit|find|join|talk to|speak to) (?:us|me|our)(?!\\p{L})"), ...starting("order", " (?:yours?|now|today|online|here|(?:an? )?(?:free )?samples?)(?!\\p{L})"), ...starting("send", " (?:us|me|an? (?:e-?mail|note|message))(?!\\p{L})"),
  ...starting("sign", " (?:here|below|up|and|the|this|it)(?!\\p{L})"), ...starting("agreed|signed", "(?: (?:by|for|on)(?!\\p{L})|\\s*:)"), ...starting("signature", STOP),
  /(?<!\p{L})(?:next steps?|get in touch|get started|start (?:your|a|the) (?:free )?trial|request (?:a|an|your) (?:free )?(?:quote|demo|call|sample|callback)|drop (?:us|me) a (?:line|note|message)|scan (?:the|this|our) (?:qr )?code|let(?:['’]?s| us) (?:talk|chat|meet|speak)|(?:love|like|happy|glad|pleased|keen|hope|forward) to hear(?:ing)? from you)(?!\p{L})/iu,
];
/** An address or a phone number. */
const reaches = (text: string) => /@|https?:\/\//i.test(text) || SITE.test(text) || ALONE.test(text) || hasPhone(text);
/** A way on: one of those, or a word that asks for something. */
const leadsOn = (text: string) => reaches(text) || NEXT.some((re) => re.test(text));

const MANY_SLIDES = 20, SLIDE_WORDS = 75, SMALL = 0.025, PROPOSAL_WORDS = 4000, WORDS_A_MINUTE = 230, ONE_PAGER_WORDS = 600;
const NO_WORDS = "There are no words behind the pictures to check.", UNCOUNTED = "Some pages were shortened, so not all of their words were counted.";

/** The checks of a deck, a proposal, a one-pager or a CV. None without what was read from the file. */
export function docChecks(subject: Subject, facts?: DocFacts): Check[] {
  if (!facts) return [];
  if (subject.type === "cv") return cvChecks(subject, facts);
  const { file, form } = readDoc(subject), { sheets, total, shown } = facts, deck = subject.type === "deck", skim = subject.type === "onePager", one = deck ? "slide" : "page", One = deck ? "Slide" : "Page";
  const texts = sheets.map((s) => s.text), all = texts.join("\n"), spoken = sheets.reduce((n, s) => n + s.words, 0), mute = facts.scanned || spoken === 0, cut = total > shown, picture = !!file?.mime.startsWith("image/");
  // A long page's text is cut, so what isn't found in it may still be there.
  const clipped = (some: DocFacts["sheets"]) => some.some((s) => words(s.text) < s.words), unread = facts.unread ?? [], short = facts.trimmed === true || unread.length > 0, part = cut || short || clipped(sheets);
  const out: Check[] = [], add = (...a: Parameters<typeof check>) => out.push(check(...a));

  add("look", "layout", "The design", facts.drawn ? "pass" : "notChecked", facts.drawn ? "Shown as designed."
    : file ? "Uploaded as a PowerPoint or Word file, so people saw its words and pictures without the design. Export a PDF to test the real look."
      : "Pasted as text, so people saw the words without a design. Upload a PDF to test the real look.");
  add("cut", "layout", "How much was shown", cut ? "warning" : "pass", cut ? `Only the first ${shown} of ${total} were shown.` : short ? "All pages were shown." : "All of it was shown.");
  const lost = unread.length ? `${unread.length === 1 ? "Slide" : "Slides"} ${new Intl.ListFormat("en-GB").format(unread.map(String))} couldn’t be read` : "";
  const uncounted = facts.trimmed ? UNCOUNTED : `${lost}, so not all words were counted.`;
  if (lost) add("unread", "layout", "Slides that couldn’t be read", "warning", `${lost}, so people saw ${unread.length === 1 ? "it" : "them"} empty.`);
  if (facts.trimmed) add("trimmed", "layout", "Long pages", "warning", "Some pages hold more than a test can show, so they were shortened or left empty.");
  const { charts, drawings } = facts.lost ?? { charts: 0, drawings: 0 }, left = charts + drawings;
  const gone = left ? `${[charts && plural(charts, "chart"), drawings && `${plural(drawings, "drawing")}, such as ${drawings === 1 ? "an arrow or a shape" : "arrows and shapes"}`].filter(Boolean).join(" and ")}${drawings ? "," : ""} ${left === 1 ? "was" : "were"} left out: climbOS reads only the words, tables and pictures of a ${file?.mime === PPTX ? "PowerPoint" : "Word"} file. Upload a PDF to show everything.` : "";
  const unseen = !facts.hidden ? "" : facts.hidden === 1 ? "1 picture is in a format climbOS can’t show, such as EMF or SVG, and was left out." : `${facts.hidden} pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out.`;
  if (unseen || gone) add("pictures", "layout", gone ? "Pictures, charts and drawings" : "Pictures", "warning", [unseen, gone].filter(Boolean).join(" "));
  else if (facts.embedded > 0) add("pictures", "layout", "Pictures", "notChecked", facts.embedded === 1 ? "1 embedded file wasn’t opened." : `${facts.embedded} embedded files weren’t opened.`);
  else add("pictures", "layout", "Pictures", "pass", "No picture was left out.");
  add("readable", "substance", "Text behind the pages", mute ? "warning" : "pass", !mute ? "The words are real text, which a screen reader and a search can read."
    : picture ? "This is a picture with no text behind it. A screen reader, a search and copy-and-paste get nothing." : "The pages are pictures with no text behind them. A screen reader, a search and copy-and-paste get nothing.");

  // Those of a Word file or a deck are filled in for each reader, as in pasted text.
  const open = facts.drawn && file?.mime === PDF && takesBlanks(subject.type) ? blanksIn(all).map((b) => b.raw) : [], [were, them] = open.length === 1 ? ["wasn’t", "it as it is"] : ["weren’t", "them as they are"];
  if (open.length) add("blanks", "substance", "Blanks", "warning", `${plural(open.length, "blank")} ${were} filled in, because a PDF is shown as pictures of its pages. People saw ${them}.`, open);

  const last = skim ? sheets.length : Math.min(3, sheets.length), there = last < sheets.length ? `last three ${one}s` : last === 1 ? one : `${one}s`;
  // A PowerPoint file's footers aren't part of its words, and contact details often stand there.
  const footers = file?.mime === PPTX ? " Slide footers weren’t read." : "";
  const end = skim ? all : texts.slice(-3).join("\n"), leads = leadsOn(end);
  if (mute) add("next", "substance", "Next step", "notChecked", NO_WORDS);
  else if (cut && !(skim && leads)) add("next", "substance", "Next step", "notChecked", "The end wasn’t shown, so it wasn’t read.");
  else if (leads) add("next", "substance", "Next step", "pass", "The end says what to do next or how to reach you.");
  else if (facts.edges && reaches(facts.edges)) add("next", "substance", "Next step", "pass", "The page header or footer says how to reach you. The people in this test weren’t shown it.");
  else if (short) add("next", "substance", "Next step", "notChecked", (facts.trimmed ? "Some pages were shortened, and what was read names no next step." : `${lost}, and the rest names no next step.`) + footers);
  else if (clipped(skim ? sheets : sheets.slice(-3))) add("next", "substance", "Next step", "notChecked", `Only the start of a long page was read, and it names no next step.${footers}`);
  else if (!inEnglish(texts)) add("next", "substance", "Next step", "notChecked", "climbOS looks for a next step in English only.");
  else add("next", "substance", "Next step", "warning", `climbOS found no next step or contact details on the ${there}.${footers}`);

  if (deck) {
    add("slides", "layout", "Number of slides", total > MANY_SLIDES ? "warning" : "pass", total > MANY_SLIDES ? `${total} slides. People who are sent a deck rarely get past 15 to 20.` : `${plural(total, "slide")}.`);
    const wordy = sheets.flatMap((s, i) => (s.words > SLIDE_WORDS ? [`Slide ${i + 1}: ${s.words} words`] : []));
    if (mute || (short && !wordy.length)) add("wordy", "layout", "Words on a slide", "notChecked", mute ? NO_WORDS : uncounted);
    else add("wordy", "layout", "Words on a slide", wordy.length ? "warning" : "pass", wordy.length ? `${plural(wordy.length, "slide")} ${wordy.length === 1 ? "has" : "have"} more than ${SLIDE_WORDS} words.` : `No slide has more than ${SLIDE_WORDS} words.`, wordy);
    const small = sheets.flatMap((s, i) => (s.smallest !== null && s.smallest < SMALL ? [`Slide ${i + 1}`] : []));
    if (!facts.drawn || mute || sheets.every((s) => s.smallest === null)) add("small", "layout", "Small text", "notChecked", "The size of text is only known from a PDF with real text.");
    else add("small", "layout", "Small text", small.length ? "warning" : "pass", small.length ? `${plural(small.length, "slide")} ${small.length === 1 ? "has" : "have"} text too small to read on a phone or across a room.` : "No text is too small to read.", small);
    const untitled = sheets.flatMap((s, i) => (s.title.trim() ? [] : [`Slide ${i + 1}`])), many = untitled.length > sheets.length / 3;
    if (mute) add("titles", "substance", "Slide titles", "notChecked", NO_WORDS);
    else add("titles", "substance", "Slide titles", many ? "warning" : "pass", many ? `${untitled.length} of ${plural(sheets.length, "slide")} have no title, so someone who skims can’t follow the story.` : "Most slides have a title.", many ? untitled : []);
  } else if (!skim) {
    const at = texts.findIndex(priced);
    if (at >= 0) add("price", "substance", "Price", "pass", `An amount is on page ${at + 1}.`);
    else if (mute || part) add("price", "substance", "Price", "notChecked", mute ? NO_WORDS : "No price in the part that was read. The rest wasn’t read.");
    else add("price", "substance", "Price", "warning", "No price found in the text. If the price is in a picture, people can still see it.");
    const long = spoken > PROPOSAL_WORDS, read = `${count(spoken)} words, about ${plural(Math.max(1, Math.round(spoken / WORDS_A_MINUTE)), "minute")} to read.`;
    if (mute || ((cut || short) && !long)) add("length", "layout", "Length", "notChecked", mute ? NO_WORDS : "Only part of it was read, so its length isn’t known.");
    else add("length", "layout", "Length", long ? "warning" : "pass", long ? `${read} Move what a decision doesn’t need to an appendix.` : read);
  } else {
    const most = form === "caseStudy" ? 4 : form === "onePager" ? 2 : null;
    // Only a PDF or a picture has pages of its own. The others are laid out for the test.
    if (most) add("pages", "layout", "Number of pages", total > most ? "warning" : "pass", `${facts.drawn ? "" : "About "}${plural(total, one)}.${total > most ? ` A ${form === "caseStudy" ? "case study" : "one-pager"} reads best in ${most} or fewer.` : ""}`);
    if (form === "onePager") {
      const wordy = spoken > ONE_PAGER_WORDS;
      if (mute || (short && !wordy)) add("wordy", "layout", "Words", "notChecked", mute ? NO_WORDS : uncounted);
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
  ...["mother[- ]tongue English", "English mother[- ]tongue", "able[- ]bodied", "manpower", "(?<!or |[/)])s?he(?: will|['’]ll)", "salesm[ae]n", "chairm[ae]n", "work hard,? play hard"].map(alone),
  // "Keep noise under 40" says nothing of who is wanted, so an age is one only when the words around it say so.
  /(?<!\p{L})under (?:the age of [2-4]\d(?!\d)|[2-4]\d (?:years old|years of age))/iu,
  /(?<!\p{L})under [2-4]\d(?= (?:only|preferred)(?!\p{L}))/iu,
  /(?<=(?<!\p{L})(?:you are|you['’]re|you must be|must be|should be|are all|are mostly|aged?|candidates|applicants|anyone|someone) )under [2-4]\d(?=\s*(?:[.;:!?)]|,(?!\d)|$)|\s(?:and|or)(?!\p{L}))(?!\.\d)/iu,
  // The people someone works for may have any age.
  /(?<!\p{L})(?<!(?:people|adults|children|patients|clients|students|residents|customers|users|men|women|members|learners|those|pupils) )age[ds]?(?: range)?:? (?:(?:between|from) )?(?:1[6-9]|[2-6]\d) ?(?:-|–|to|and) ?[2-7]\d(?!\d)/iu,
];
const TITLE_LENGTH = 60, HYPE = /(?<!\p{L})(?:ninja|rockstar|guru|wizard|superstar)s?(?!\p{L})/iu;
/** RN and ICU are how a job is called. NIGHT BAKER is shouting. */
const shouts = (s: string) => { const w = s.match(/\p{L}+/gu) ?? []; return s === s.toUpperCase() && s !== s.toLowerCase() && (w.some((x) => x.length > 4) || w.filter((x) => x.length > 3).length > 1); };
const LIST = /^\s*(?:[-*•–—·▪◦●✓✔➤→]|\d{1,2}[.)])\s+\S/u;
const NEEDS = /^(?:(?:key|minimum|basic|job|role|our|your|essential|main|required|preferred|the)\s+)*(?:requirements|qualifications|criteria|must[- ]haves?|you have|you(?:['’]ll| will) have|what you(?:['’]ll| will)? (?:bring|need)|who you are|what we(?:['’]re| are) looking for|who we(?:['’]re| are) looking for|about you|(?<!(?<!\p{L})our )(?:profile|skills)|skills (?:required|needed)|person spec(?:ification)?|ideal candidate|you should have|skills and experience)(?:\s+(?:and|&|for|of)\s+[\p{L} ]+)?$/iu;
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
  const read = payRead(ad.text), paid = ad.pay !== "" || read.paid !== null, placed = placeLine(ad) !== "", list = needs(ad.text), flat = ad.text.replace(/\s+/g, " "), found = WORDING.flatMap((re, i) => re.exec(i ? flat : ad.text)?.[0] ?? []), told = APPLY.test(ad.text) || hasPhone(ad.text);
  return [
    check("title", "substance", "Job title", title ? "warning" : "pass", title ?? "The title is short and plain."),
    !paid && read.amount ? check("pay", "substance", "Pay", "notChecked", `The pay field is empty. The post names an amount (“${read.amount}”), and climbOS can’t tell whether it is the pay.`)
      : check("pay", "substance", "Pay", paid ? "pass" : "warning", ad.pay ? "The pay is shown." : read.paid ? `The post seems to show the pay: “${read.paid}”. The pay field is empty.` : "No pay is shown. Many job seekers skip a post without it, and some places require it."),
    check("place", "substance", "Place", placed ? "pass" : "warning", placed ? "The post says where the work is." : ad.where === "site" ? "The work is on site, but no place is named, so job seekers can’t see where." : "Nothing says where the work is, or whether it can be done from home."),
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
