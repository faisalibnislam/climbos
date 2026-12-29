// The free checks of listings, videos, pieces of writing, support replies, sequences, product emails and translated pages. They count and look for words, warn at most, and never lower a grade.
import { inEnglish, mainWords } from "./adChecks.ts";
import { words } from "./doc.ts";
import { plural } from "./bits.ts";
import { exchangesOf, piecesOf, readClip, readListing, rulesOf } from "./more.ts";
import { cutText, graphemes, isPicture } from "./post.ts";
import { spamWords } from "./spamWords.ts";
import { tongueOf } from "./tongue.ts";
import type { Check, CheckArea, Subject } from "./types.ts";

type Size = [number, number];
type Mail = { subject: string; text: string; links: string[] };
const check = (id: string, area: CheckArea, title: string, result: Exclude<Check["result"], "fail">, detail: string, examples: string[] = []): Check => ({ id, area, title, result, detail, examples: examples.slice(0, 5), weight: 0 });
const list = new Intl.ListFormat("en-US", { type: "conjunction" }), quoted = (s: string) => `“${s}”`, round = (n: number) => String(Math.round(n * 10) / 10), brief = (s: string) => cutText(s.trim().replace(/\s+/g, " "), 160);
const segments = new Intl.Segmenter("en", { granularity: "word" });
const wordsOf = (text: string): string[] => { const out: string[] = []; for (const s of segments.segment(text)) if (s.isWordLike) out.push(s.segment.toLowerCase().replaceAll("’", "'")); return out; };
const sentencesOf = (text: string) => text.split(/(?<=[.!?。！？])(?:\s+|(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]))|\n+/u).filter((s) => /[\p{L}\p{N}]/u.test(s));
/** Written without spaces, so a word can't be told from the ones around it. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const ENGLISH_ONLY = "This is only checked in English.";

// A company's own rules for its writing.
/** The banned words found in a text, each as it was typed, with the sentences that hold one. */
function banned(never: string[]): (text: string) => { found: string[]; said: string[] } {
  const plain = (s: string) => s.normalize("NFC").replaceAll("’", "'").toLowerCase(), typed = new Map(never.map((w) => [plain(w).replace(/\s+/g, " "), w]));
  const one = (w: string) => `${UNSPACED.test(w[0]!) ? "" : "(?<![\\p{L}\\p{N}])"}${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "\\s+")}${UNSPACED.test(w.at(-1)!) || /\p{Script=Hangul}$/u.test(w) ? "" : "(?![\\p{L}\\p{N}])"}`;
  const re = new RegExp([...typed.keys()].sort((a, b) => b.length - a.length).map(one).join("|"), "gu");
  return (text) => {
    const found = new Set<string>(), said: string[] = [];
    for (const s of sentencesOf(text)) { const here = [...plain(s).matchAll(re)]; for (const m of here) found.add(typed.get(m[0].replace(/\s+/g, " ")) ?? m[0]); if (here.length && said.length < 3) said.push(brief(s)); }
    return { found: [...found], said };
  };
}
type Item = { name: string; text: string };
/** Words the company never uses, and that its other rules aren't counted. Nothing when none were given. */
function ruleChecks(subject: Subject, items: Item[], area: CheckArea): Check[] {
  const { rules, never } = rulesOf(subject), out: Check[] = [];
  if (never.length) {
    const look = banned(never), hits = items.map((i) => ({ ...i, ...look(i.text) })).filter((h) => h.found.length);
    out.push(hits.length ? check("never", area, "Banned words", "warning", `Found ${hits.map((h) => `${list.format(h.found.map(quoted))} in ${h.name}`).join(", ")}.`, hits.flatMap((h) => h.said.map((s) => `${h.name.charAt(0).toUpperCase()}${h.name.slice(1)}: ${s}`)).slice(0, 3))
      : check("never", area, "Banned words", "pass", "None of your banned words appear."));
  }
  if (rules.length) out.push(check("rules", area, "Written rules", "notChecked", "Your written rules are judged by the report’s writer, not counted."));
  return out;
}

// Pieces of a company's writing.
/** `sentence` is the mean length of one in words, `you` and `we` how many such words there are in 100, `exclaims` and `questions` how many marks in 100 sentences, and `long` the share of words over 12 letters. */
export type VoiceMeasures = { words: number; sentence: number; you: number; we: number; exclaims: number; questions: number; long: number };
export function voiceMeasures(text: string): VoiceMeasures {
  const all = wordsOf(text), n = all.length, sentences = sentencesOf(text).length;
  if (!n || !sentences) return { words: 0, sentence: 0, you: 0, we: 0, exclaims: 0, questions: 0, long: 0 };
  const per = (re: RegExp) => (all.filter((w) => re.test(w)).length / n) * 100, marks = (re: RegExp) => ((text.match(re)?.length ?? 0) * 100) / sentences;
  return { words: n, sentence: n / sentences, you: per(/^you(?:rs?|rself|rselves)?(?:'\p{L}+)?$/u), we: per(/^(?:we(?:'\p{L}+)?|us|ours?|ourselves)$/u), exclaims: marks(/[!！]/g), questions: marks(/[?？]/g), long: all.filter((w) => w.length > 12).length / n };
}
const SHORT = 60;
const median = (all: number[]) => { const s = [...all].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
export function voiceChecks(subject: Subject): Check[] {
  const pieces = piecesOf(subject.text ?? "").map((p) => ({ name: quoted(p.title), text: p.text, m: voiceMeasures(p.text) }));
  if (!pieces.length) return [];
  const out = ruleChecks(subject, pieces, "voice"), long = pieces.filter((p) => p.m.words >= SHORT), short = pieces.filter((p) => p.m.words < SHORT), middle = median(long.map((p) => p.m.sentence));
  const drifts = long.flatMap((p) => {
    const others = long.filter((o) => o !== p), usual = median(others.map((o) => o.m.sentence)), said: string[] = [];
    if (!others.length) return [];
    // With three pieces, one long one would make an ordinary one look short. So a piece has to stand out from all of them too.
    const off = (from: number) => p.m.sentence > from * 2 || p.m.sentence < from / 2;
    if (off(usual) && (long.length < 3 || off(middle))) said.push(`${p.name}: ${round(p.m.sentence)} words a sentence, the others about ${round(usual)}`);
    if (p.m.you === 0 && others.every((o) => o.m.you > 1)) said.push(`${p.name}: never says “you”, and every other piece does`);
    return said;
  });
  out.push(long.length < 2 ? check("drift", "voice", "One voice", "notChecked", "It takes two pieces of 60 words or more to compare them.")
    : drifts.length ? check("drift", "voice", "One voice", "warning", "Some pieces are written differently from the rest. That can be on purpose.", drifts) : check("drift", "voice", "One voice", "pass", "Sentences are about as long in every piece, and each speaks to the reader about as often."));
  if (short.length) out.push(check("length", "voice", "Short pieces", "notChecked", "A piece under 60 words is too short to judge.", short.map((p) => p.name)));
  return out;
}

// Support replies.
/** What a customer can do or expect, in the words replies use for it. */
const NEXT_WORD = /(?<!\p{L})(?:will|(?:we|you|i|it|they)[’']ll|(?:you|we) (?:can|should|may|could)|(?:don[’']t |do not )?need to|please|next|within|tomorrow|shortly|soon|on (?:its|the|their) way|let (?:us|me) know|feel free|use|choose|select|(?<!(?:is|are|was|were) )open|download|install|check|follow|send|call|contact|try|restart|reset|update|sign in|log in|hold|press|tap|wait|expect|arrives?|by (?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|by (?:tomorrow|the end|end)|click|go to|reply)(?!\p{L})/iu;
/** A reply that says sorry or thanks, or has looked into it, and has none of those words, leaves the customer waiting. One without either may simply be the answer. */
const LEAVES_OPEN = /(?<!\p{L})(?:sorry|apologi[sz]e|apologies|regret|unfortunately|thank you for|thanks for|we understand|looked (?:at|into)|received|noted|passed (?:it|this) on)(?!\p{L})/iu;
/** What a template left behind. The marks the scrub puts in, and a link's own brackets, aren't. */
const LEFTOVER = /\{\{[^{}\n]{0,80}\}\}|\{[a-z][a-z_ ]{1,40}\}|\[(?!(?:email|phone|card|number|address|link|name)\])(?:[A-Z][A-Z\d _-]{1,40}|(?:insert |your |customer |first |last |full |agent |company )[a-z _-]{2,30})\](?!\()|<[A-Z][A-Z_ ]{2,40}>|%[A-Z][A-Z_]{2,40}%/g;
const MARK = /\[(?:email|phone|card|number|address|link|name)\]/g, POLITE = new Set(["hello", "thank", "thanks", "please", "regards"]), REPLY_WORDS = { least: 15, most: 250 };
export function supportChecks(subject: Subject): Check[] {
  const all = exchangesOf(subject.text ?? "").map((x, i) => ({ name: `reply ${i + 1}`, Name: `Reply ${i + 1}`, text: x.reply, asked: x.asked, n: words(x.reply) }));
  if (!all.length) return [];
  const out = ruleChecks(subject, all, "voice"), one = all.length === 1, some = (bad: unknown[], those: string) => `${bad.length} of ${all.length} replies ${those}`;
  const add = (id: string, title: string, judged: number, bad: string[], fine: string, wrong: [one: string, many: string], why: string) =>
    out.push(bad.length ? check(id, "substance", title, "warning", `${one ? wrong[0] : `${some(bad, wrong[1])}`}`, bad) : judged === all.length ? check(id, "substance", title, "pass", fine) : check(id, "substance", title, "notChecked", why));
  // The first five letters, so "refund" answers "refunds".
  const stems = (t: string) => new Set(wordsOf(t.replace(MARK, " ")).filter((w) => /^\p{L}{5}/u.test(w) && !POLITE.has(w)).map((w) => w.slice(0, 5)));
  const talk = all.map((x) => ({ x, asked: UNSPACED.test(x.asked + x.text) ? new Set<string>() : stems(x.asked) })).filter((t) => t.asked.size);
  add("answer", "Answers the question", talk.length, talk.filter((t) => { const said = stems(t.x.text); return ![...t.asked].some((w) => said.has(w)); }).map((t) => t.x.Name), "Every reply takes up words from the question.", ["The reply uses none of the customer’s own words. Check that it answers the question.", "use none of the customer’s own words. Check that they answer the question."], "There were too few words to compare.");
  const read = all.filter((x) => inEnglish([x.text]) || NEXT_WORD.test(x.text)), english = read.filter((x) => NEXT_WORD.test(x.text) || LEAVES_OPEN.test(x.text));
  add("next", "What happens next", english.length, english.filter((x) => !NEXT_WORD.test(x.text)).map((x) => x.Name), "Every reply says what happens next or what to do.", ["We found no words that say what happens next or what the customer can do.", "have no words we know for what happens next or what the customer can do."], read.length === all.length ? "Not every reply has words that tell. An answer can be enough on its own." : ENGLISH_ONLY);
  add("length", "Length", all.length, all.filter((x) => x.n < REPLY_WORDS.least || x.n > REPLY_WORDS.most).map((x) => `${x.Name}: ${plural(x.n, "word")}`), "Every reply is between 15 and 250 words.", ["The reply is under 15 or over 250 words.", "are under 15 or over 250 words."], "");
  add("placeholders", "Left from a template", all.length, all.flatMap((x) => { const left = [...new Set(x.text.match(LEFTOVER) ?? [])]; return left.length ? [`${x.Name}: ${left.slice(0, 3).join(", ")}`] : []; }), "No placeholder was left in.", ["A placeholder was left in.", "have a placeholder left in."], "");
  return out;
}

// An app listing.
const near = (a: number, b: number) => Math.abs(a - b) <= 0.02 * Math.max(a, b), ratio = ([w, h]: Size) => w / h;
const LISTED = 30, FIRST = 170, FEW_SHOTS = 3;
/** Whether any main word of a search term is in a text. */
function hasTerm(term: string, text: string): boolean {
  const wanted = mainWords(term), there = new Set(mainWords(text)), low = text.toLowerCase();
  return wanted.some((w) => there.has(w) || there.has(`${w}s`) || (w.endsWith("s") && there.has(w.slice(0, -1))) || (UNSPACED.test(w) && low.includes(w)));
}
/** `sizes` holds one for each of the subject's files, in their order, and null where it isn't known. */
export function listingChecks(subject: Subject, sizes: (Size | null)[]): Check[] {
  const app = readListing(subject), size = (name: string) => { const at = subject.files.findIndex((f) => f.name === name); return at < 0 ? null : sizes[at] ?? null; };
  const out: Check[] = [], add = (...a: Parameters<typeof check>) => out.push(check(...a)), name = graphemes(app.name), sub = graphemes(app.subtitle), start = cutText(app.text, FIRST), low = start.toLowerCase();
  add("name", "words", "App name", name > LISTED ? "warning" : "pass", name > LISTED ? `The name is ${name} characters. Stores show 30 at most.` : "The name is 30 characters or fewer.");
  add("subtitle", "words", "Subtitle", !sub || sub > LISTED ? "warning" : "pass", !sub ? "There is no subtitle. It is the line people read under the name." : sub > LISTED ? `The subtitle is ${sub} characters. Keep it to 30, so none of it is cut.` : "The subtitle is 30 characters or fewer.");
  const again = app.name && low.startsWith(app.name.toLowerCase()), welcome = /^welcome to(?!\p{L})/iu.test(start);
  add("firstLine", "words", "Start of the description", !start || again || welcome ? "warning" : "pass", !start ? "There is no description." : again ? "The description starts with the app’s name again. Start with what people can do with it." : welcome ? "The description starts with “Welcome to”. Start with what people can do with it." : "The description doesn’t start with the app’s name or “Welcome to”.");
  const shots = app.shots.map((f) => ({ name: f.name, size: size(f.name) })), known = shots.flatMap((s) => (s.size ? [ratio(s.size)] : [])), mixed = known.some((r) => !near(r, known[0]!));
  add("shots", "creative", "Pictures", shots.length < FEW_SHOTS || mixed ? "warning" : known.length < shots.length ? "notChecked" : "pass", shots.length < FEW_SHOTS ? `${shots.length ? `Only ${plural(shots.length, "picture")}` : "No pictures"}. Show at least three.` : mixed ? "The pictures have different shapes, so they don’t line up." : known.length < shots.length ? "The size of some pictures isn’t known." : `${plural(shots.length, "picture")} of the same shape.`,
    mixed ? shots.flatMap((s) => (s.size ? [`${s.name}: ${s.size[0]} × ${s.size[1]}`] : [])) : []);
  const icon = app.icon && size(app.icon.name), square = icon && near(icon[0], icon[1]);
  add("icon", "creative", "Icon", !app.icon || (icon && !square) ? "warning" : icon ? "pass" : "notChecked", !app.icon ? "There is no icon." : !icon ? "The icon’s size isn’t known." : square ? "The icon is square." : `The icon is ${icon[0]} × ${icon[1]}. It should be square.`);
  if (app.term) { const has = hasTerm(app.term, `${app.name} ${app.subtitle} ${start}`); add("term", "words", "Search words", !mainWords(app.term).length ? "notChecked" : has ? "pass" : "warning", !mainWords(app.term).length ? "The search has no word to look for." : has ? "A word people search for is in the name, the subtitle or the first line." : `No word of “${brief(app.term)}” is in the name, the subtitle or the first line.`); }
  if (!app.price) add("price", "words", "Price", "notChecked", "No price was typed.");
  add("others", "creative", "The other apps", "notChecked", "The other apps’ icons are simple drawings, so yours may stand out more here than in a real store.");
  return out;
}

// A video.
const capitals = (s: string) => { const w = s.match(/\p{L}+/gu) ?? []; return s === s.toUpperCase() && s !== s.toLowerCase() && w.filter((x) => x.length > 3).length > 1; };
export function videoChecks(subject: Subject, o: { thumb: Size | null; seconds: number | null }): Check[] {
  const clip = readClip(subject), n = graphemes(clip.title), shouts = capitals(clip.title), marks = clip.title.match(/[!！]/g)?.length ?? 0, picture = subject.files.some((f) => isPicture(f.mime));
  const problems = [n > 70 && `It is ${n} characters, and lists cut titles after about 60.`, shouts && "It is all in capitals.", marks > 1 && "It has more than one exclamation mark."].filter((p) => p !== false);
  const out = [check("title", "words", "Title", problems.length ? "warning" : "pass", problems.join(" ") || "The title is 70 characters or fewer, and isn’t shouted.")], wide = o.thumb && near(ratio(o.thumb), 16 / 9);
  out.push(!picture ? check("thumb", "creative", "Thumbnail", "warning", "There is no thumbnail.") : !o.thumb ? check("thumb", "creative", "Thumbnail", "notChecked", "The thumbnail’s size isn’t known.")
    : !wide || o.thumb[0] < 1280 ? check("thumb", "creative", "Thumbnail", "warning", `The thumbnail is ${o.thumb[0]} × ${o.thumb[1]}. ${wide ? "Make it at least 1,280 pixels wide." : "Make it 16:9, such as 1280 × 720, so nothing is cut off."}`) : check("thumb", "creative", "Thumbnail", "pass", "The thumbnail is 16:9 and wide enough."));
  if (!clip.video) out.push(check("opening", "creative", "Opening", "notChecked", "Upload the first 30 seconds to test the opening."));
  else {
    out.push(o.seconds === null ? check("opening", "creative", "Opening", "notChecked", "The video’s length isn’t known.") : o.seconds < 5 ? check("opening", "creative", "Opening", "warning", "The video is under 5 seconds, which is too short to judge an opening.") : check("opening", "creative", "Opening", "pass", "The opening is long enough to judge."));
    out.push(clip.captions ? check("captions", "creative", "Captions", "pass", "There are captions.") : check("captions", "creative", "Captions", "warning", "No captions were typed. Many people watch with the sound off."));
  }
  out.push(check("others", "creative", "The other videos", "notChecked", "The other videos’ pictures are simple drawings, so yours may stand out more here than in a real app."));
  return out;
}

// A sequence of emails.
const UTILITY = /unsubscribe|opt-?out|preferences|privacy|terms|view-?(?:in-?browser|online)|webversion/i;
/** Where an email mainly leads: its first web link that isn't there for the rules. Without what tracks a click. */
function mainLink(links: string[]): string | null {
  for (const l of links) { if (!/^https?:\/\//i.test(l) || UTILITY.test(l)) continue; try { const u = new URL(l); return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`; } catch { /* not an address */ } }
  return null;
}
/** Fewer different words than this say little about whether two emails are alike. */
const FEW_WORDS = 10;
export function seriesChecks(emails: Mail[], gaps: number[]): Check[] {
  if (!emails.length) return [];
  const all = emails.map((m) => ({ subject: m.subject.replace(/\s+/g, " ").trim().toLowerCase(), words: new Set(wordsOf(m.text)) })), alike: string[] = [], together: string[] = [];
  for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) {
    const x = all[a]!, y = all[b]!, both = `Emails ${a + 1} and ${b + 1}`, most = Math.max(x.words.size, y.words.size);
    if (x.subject && x.subject === y.subject) alike.push(`${both} have the same subject line`);
    if (most >= FEW_WORDS && [...x.words].filter((w) => y.words.has(w)).length > most * 0.6) alike.push(`${both} share most of their words`);
    if (b === a + 1 && gaps[a] !== undefined && gaps[a] === gaps[b]) together.push(`${both} arrive on the same day`);
  }
  const days = (gaps[emails.length - 1] ?? 0) - (gaps[0] ?? 0), crowded = emails.length > 1 && emails.length > days + 1, links = new Set(emails.flatMap((m) => mainLink(m.links) ?? []));
  return [
    check("count", "words", "Emails and days", "pass", `${plural(emails.length, "email")} ${days ? `over ${plural(days, "day")}` : "on one day"}.`),
    alike.length ? check("repeats", "words", "Repeats", "warning", "Some emails repeat each other.", alike) : check("repeats", "words", "Repeats", "pass", "Every email has its own subject line and its own words."),
    together.length || crowded ? check("spacing", "words", "Days between", "warning", crowded ? "That is more than one email a day on average." : "Two emails arrive on the same day.", together) : check("spacing", "words", "Days between", "pass", "No two emails arrive on the same day."),
    links.size > 3 ? check("ask", "words", "Where they lead", "warning", `The emails’ main links go to ${links.size} different pages. One or two are easier to act on.`, [...links]) : check("ask", "words", "Where they lead", "pass", links.size ? `The emails’ main links go to ${plural(links.size, "page")}.` : "The emails have no main link."),
  ];
}

// A product email.
const INSTRUCTION = /(?<!\p{L})(?:reply|click|tap|go to|visit|open|call|contact|enter|use (?:the|this|your) code|log ?in|sign in|track|download|confirm|choose|check|follow)(?!\p{L})/iu;
const EXPIRES = /(?<!\p{L})(?:expir(?:es?|ed|ing|y)|valid|minutes?|hours?|days?|one use|only once|once only|until)(?!\p{L})/iu;
export function productChecks(email: Mail, moment: string): Check[] {
  const { subject, text } = email, english = inEnglish([subject, text]), linked = email.links.some((l) => /^https?:\/\//i.test(l) && !UTILITY.test(l)), told = linked || INSTRUCTION.test(text), out: Check[] = [];
  out.push(told ? check("next", "words", "What to do next", "pass", "The email has a link or says what to do.") : english ? check("next", "words", "What to do next", "warning", "The email has no link and doesn’t say what to do next.") : check("next", "words", "What to do next", "notChecked", ENGLISH_ONLY));
  if (moment !== "receipt" && moment !== "reset") return out;
  const what = moment === "receipt" ? "receipt" : "password reset", says = /receipt|order|invoice|payment|reset|password/i.test(subject);
  out.push(says ? check("subject", "words", "Says what it is", "pass", "The subject line says what the email is.") : english ? check("subject", "words", "Says what it is", "warning", `The subject line doesn’t say that this is a ${what}.`, subject.trim() ? [quoted(brief(subject))] : []) : check("subject", "words", "Says what it is", "notChecked", ENGLISH_ONLY));
  const all = words(text), selling = spamPhrases(text);
  out.push(all && selling.count * 3 > all ? check("selling", "words", "Selling", "warning", `Over a third of the words sell something, which people don’t expect in a ${what}.`, selling.found.map(quoted)) : ![null, "en"].includes(tongueOf(`${subject}\n${text}`)) ? check("selling", "words", "Selling", "notChecked", ENGLISH_ONLY) : check("selling", "words", "Selling", "pass", "It doesn’t read as a promotion."));
  if (moment === "reset") out.push(EXPIRES.test(text) ? check("expires", "words", "How long the link works", "pass", "The email says how long the link works.") : english ? check("expires", "words", "How long the link works", "warning", "The email doesn’t say how long the link works.") : check("expires", "words", "How long the link works", "notChecked", ENGLISH_ONLY));
  return out;
}
/** The promotion phrases in a text and how many of its words they are. */
function spamPhrases(text: string): { found: string[]; count: number } {
  const found = spamWords(text), low = text.toLowerCase().replace(/\s+/g, " ").replaceAll("’", "'");
  return { found, count: found.reduce((n, p) => n + words(p) * (low.split(p).length - 1), 0) };
}

// A translated page.
/** The 25 words each language uses most. */
const FREQUENT: Record<string, Set<string>> = Object.fromEntries(Object.entries({
  en: "the and to of a in is you that it for on with are this be your we our at or from by have not", es: "de la que el en y a los se del las un por con no una su para es al lo como más le tu",
  de: "der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an wir sie", fr: "de la le et les des en un du une que est pour qui dans a par plus pas au sur ne vous nous ce",
  pt: "de a o que e do da em um para é com não uma os no se na por mais as dos como você sua", it: "di che è la il un a per in una sono mi ho non lo ma ti le con si da del della più i",
  nl: "de en van het een in is dat op te zijn met voor niet aan er om ook als je u wij ze bij uw", pl: "w i na z do się nie to że jest o od po za jak dla co ale przez tak są czy lub oraz być",
  sv: "och i att det som en på är av för med den till inte om ett har de vi du kan från så din eller", tr: "ve bir bu da de için ile çok ne o ama daha gibi en var mi kadar olarak sonra her ya size bizim değil olan",
}).map(([id, all]) => [id, new Set(all.split(" "))]));
const SCRIPT: Record<string, RegExp> = { ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]/gu, ko: /\p{Script=Hangul}/gu, zh: /\p{Script=Han}/gu };
/** How much of a text reads as one language, from 0 to 1: the share of its words among that language's most common ones, or for Japanese, Korean and Chinese the share of its letters in their script. */
export function looksLike(text: string, language: string): number {
  if (SCRIPT[language]) { const letters = text.match(/\p{L}/gu)?.length ?? 0; return letters ? Math.min(1, (text.match(SCRIPT[language])?.length ?? 0) / letters) : 0; }
  const usual = FREQUENT[language], all = text.toLowerCase().normalize("NFC").match(/[\p{L}\p{M}]+/gu) ?? [];
  return usual && all.length ? all.filter((w) => usual.has(w)).length / all.length : 0;
}
const JUDGED = 50;
/** Whether about half of a page or more is English. */
const leftIn = (text: string, language: string) => (SCRIPT[language] ? looksLike(text, language) < 0.4 : looksLike(text, "en") > looksLike(text, language));
export function translatedChecks(t: { language: string; from?: string }, pages: { url: string; text: string; lang: string | null }[]): Check[] {
  if (!pages.length) return [];
  const wrong = pages.filter((p) => p.lang?.trim() && p.lang.trim().toLowerCase().split(/[-_]/)[0] !== t.language), silent = pages.filter((p) => !p.lang?.trim()), long = pages.filter((p) => words(p.text) >= JUDGED), left = long.filter((p) => leftIn(p.text, t.language)), out: Check[] = [];
  out.push(wrong.length ? check("declared", "language", "Declared language", "warning", "These pages say they are in another language, so a screen reader reads them with the wrong voice.", wrong.map((p) => `${p.url}: ${cutText(p.lang!.trim(), 20)}`))
    : silent.length ? check("declared", "language", "Declared language", "notChecked", "These pages don’t say which language they are in.", silent.map((p) => p.url)) : check("declared", "language", "Declared language", "pass", "Every page says it is in the right language."));
  out.push(left.length ? check("leftover", "language", "Left untranslated", "warning", left.length === 1 ? "About half of this page reads as English." : "About half of each of these pages reads as English.", left.map((p) => p.url))
    : !long.length ? check("leftover", "language", "Left untranslated", "notChecked", "A page under 50 words is too short to judge.", pages.map((p) => p.url))
      : check("leftover", "language", "Left untranslated", "pass", long.length === pages.length ? "No page reads as English." : `No page reads as English. ${pages.length - long.length} of ${pages.length} had under 50 words, too few to judge.`));
  return out;
}
