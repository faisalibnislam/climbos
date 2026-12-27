// What a sequence, a product email, an app listing, a video, an AI answer, a set of pieces and a support exchange are made of: what a stored subject holds, and the paths and limits their scenes use.
// It imports types and the plain file helpers of post.ts, and never the kinds, so the kinds, their checks and the scenes can all read it.
import { isPicture, isVideo } from "./post.ts";
import { hostOf, webAddress, type Persona, type Setup, type Subject, type SubjectFile } from "./types.ts";

const fieldOf = (subject: Subject) => (name: string) => (subject.fields[name] ?? "").trim();
/** One entry per line, without list marks. */
const lines = (text: string) => text.split(/\r\n|\n|\r/).map((l) => l.trim().replace(/^(?:\d+[.)]|[-•*])\s+/, "").replace(/\s+/g, " ").trim()).filter(Boolean);

// A sequence: several emails over several days.
/** How many emails a sequence has. */
export const SERIES = { least: 3, most: 7 } as const;
/** The most actions a reader takes in one day, and in all of them. What a day's last action opened is looked at once more, so a day can take one extra. */
export const DAY_STEPS = 8, SERIES_STEPS = SERIES.most * (DAY_STEPS + 1);
/** How many actions a reader is likely to take in all, to plan what a test costs, and the most they can take. Each email has a day of its own: about five actions to open it, read it and close the inbox. */
export const seriesSteps = (emails: number): { likely: number; most: number } => ({ likely: 5 * emails, most: (DAY_STEPS + 1) * emails });
/** Where a day's inbox is. The first day keeps the paths a single email has. */
export const dayPath = (n: number): string => (n <= 1 ? "" : `/d/${n}`);
const DAY = /^\/d\/([1-9]\d*)(?=\/|$)/;
/** Which day a path belongs to. */
export const dayOf = (path: string): number => Number(DAY.exec(path)?.[1] ?? 1);
/** The path within its day. */
export const inDay = (path: string): string => path.replace(DAY, "") || "/";

export type Series = { emails: SubjectFile[]; /** Days after the first email, one per email, never going down. */ gaps: number[]; inbox: "personal" | "work"; seed: string; /** Each email’s subject line where it was given beside the file, as for an .html one. Empty for an email that has its own. */ subjects: string[] };
export function readSeries(subject: Subject): Series {
  const field = fieldOf(subject), emails = subject.files.filter((f) => !isPicture(f.mime)).slice(0, SERIES.most), typed = field("gaps") ? field("gaps").split(",") : [];
  const gaps: number[] = [];
  for (let i = 0; i < (emails.length || Math.min(typed.length, SERIES.most)); i++) {
    const before = gaps.at(-1), day = typed[i]?.trim() ?? "";
    // The first email is day 0. An entry that is missing, isn't a day or is before the last one is two days after it.
    gaps.push(before === undefined ? 0 : /^\d{1,3}$/.test(day) && Number(day) >= before ? Number(day) : before + 2);
  }
  // Not through `field`, which would drop an empty first line and move every subject up by one.
  const given = (subject.fields.subjects ?? "").split("\n");
  return { emails, gaps, inbox: field("inbox") === "work" ? "work" : "personal", seed: field("seed"), subjects: emails.map((_, i) => given[i]?.trim() ?? "") };
}

// A product email: it arrives at a moment.
export const MOMENTS = ["welcome", "receipt", "reset", "trial", "shipped", "other"] as const;
export type Moment = (typeof MOMENTS)[number];
export const MOMENT_TITLES: Record<Moment, string> = { welcome: "Welcome", receipt: "Receipt", reset: "Password reset", trial: "Trial ending", shipped: "Order shipped", other: "Something else" };
/** What the reader did just before the email came. Empty for a moment nobody named. */
export function momentLine(moment: string, brand: string): string {
  const who = brand.trim() || "a company";
  switch (moment) {
    case "welcome": return `You signed up with ${who} a few minutes ago.`;
    case "receipt": return `You bought something from ${who} a few minutes ago.`;
    case "reset": return `You asked ${who} to reset your password a minute ago.`;
    case "trial": return `Your free trial with ${who} ends in three days.`;
    case "shipped": return `You ordered from ${who} two days ago.`;
    default: return "";
  }
}

// An app store's results and a video app's suggestions.
/** The scenes' paths. A scene draws them and the engine counts them. */
export const SHELF = { list: "/", own: "/item/own", more: "/item/own/more", shot: "/item/own/shot/", get: "/item/own/get", watch: "/item/own/watch", sound: "/item/own/watch/sound", save: "/item/own/save", other: "/item/" } as const;
/** How many other apps or videos there are, and the most pictures of a listing that are shown. */
export const SHELF_OTHERS = 7, MOST_SHOTS = 8;
/** Another app or video. `line` is its subtitle or its channel's line, `category` an app's own (empty for a video), and `draw` one of the scenes' DRAWINGS. */
export type OtherItem = { title: string; by: string; line: string; category: string; body: string; draw: string; tone: number };

export type Listing = { name: string; subtitle: string; maker: string; category: string; price: string; text: string; term: string; icon: SubjectFile | null; shots: SubjectFile[]; seed: string };
export function readListing(subject: Subject): Listing {
  const field = fieldOf(subject), pictures = subject.files.filter((f) => isPicture(f.mime)), named = field("icon"), icon = (named && pictures.find((f) => f.name === named)) || null;
  return {
    name: subject.title.trim(), subtitle: field("subtitle"), maker: field("maker"), category: field("category"), price: field("price"), text: (subject.text ?? "").trim(), term: field("term") || field("category"),
    icon, shots: pictures.filter((f) => f !== icon).slice(0, MOST_SHOTS), seed: field("seed"),
  };
}

export type Clip = { title: string; channel: string; text: string; topic: string; thumb: SubjectFile | null; video: SubjectFile | null; seconds: number | null; /** How long the whole video is, when that was typed: only its opening is uploaded. */ whole: number | null; captions: string; seed: string };
/** A length as people write one, such as 12:30 or 1:02:05, in seconds. Null for anything else. */
export function lengthOf(typed: string): number | null {
  const m = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/.exec(typed.trim()), [h, min, s] = m ? [Number(m[1] ?? 0), Number(m[2]), Number(m[3])] : [0, 0, 0];
  return (m?.[1] && min > 59) || h + min + s === 0 ? null : h * 3600 + min * 60 + s;
}
export function readClip(subject: Subject): Clip {
  const field = fieldOf(subject), seconds = Number(field("seconds"));
  return {
    title: subject.title.trim(), channel: field("channel"), text: (subject.text ?? "").trim(), topic: field("topic"), thumb: subject.files.find((f) => isPicture(f.mime)) ?? null, video: subject.files.find((f) => isVideo(f.mime)) ?? null,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null, whole: lengthOf(field("length")), captions: field("captions"), seed: field("seed"),
  };
}

// What an AI assistant answers when buyers ask it.
/** The most people who ask, characters of an answer and rivals to look for. How many searches an answer may take is in claude.ts. */
export const MOST_ASKERS = 10, MOST_ANSWER = 6000, MOST_RIVALS = 5;
/** `given` is how many rivals were typed, so a start can refuse more than are looked for. */
export type Ask = { brand: string; category: string; host: string; rivals: string[]; given: number };
export function readAsk(subject: Subject): Ask {
  const field = fieldOf(subject), url = subject.link ? webAddress(subject.link) : null, rivals = lines(subject.fields.rivals ?? "");
  return { brand: subject.title.trim(), category: field("category"), host: field("host") || (url ? hostOf(url) : ""), rivals: rivals.slice(0, MOST_RIVALS), given: rivals.length };
}

/** Without accents or curly apostrophes, so a name is found however it is written. Only the accents of European letters go: the marks of other scripts are part of a letter. */
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replaceAll("’", "'").replace(/\s+/g, " ").trim();
/** Lower case, each character as long as it was, so a place in it is the same place in the text. */
const lower = (s: string) => [...s].map((c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c; }).join("");
const LETTER = /[\p{L}\p{N}\p{M}]/u, CAPITAL = /\p{Lu}/u;
const SCRIPTS: [name: string, of: RegExp][] = [["kana", /[\p{Script=Katakana}ー]/u], ["loose", /[\p{Script=Han}\p{Script=Hiragana}]/u], ["hangul", /\p{Script=Hangul}/u], ["loose", /[\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u], ["thai", /\p{Script=Thai}/u], ["arabic", /[\p{Script=Arabic}ـ]/u]];
const scriptOf = (c: string | undefined) => (c === undefined || !LETTER.test(c) ? null : SCRIPTS.find(([, of]) => of.test(c))?.[0] ?? "spaced");
// Korean joins particles to the end of a name, and Arabic puts "and", "with", "for" and "the" before one.
const PARTICLES = /^(?:은|는|이|가|을|를|의|에|도|로|와|과|만|나|랑|으로|에서|에게|까지|부터|보다|처럼|이나|이랑|라는|이라는|라고|이라고|입니다|이며|이고|이다)+(?!\p{Script=Hangul})/u, JOINED = /(?<!\p{Script=Arabic})[وف]?[بلك]?(?:ال|ل)?$/u;
let thai: Intl.Segmenter | undefined;
/** Whether a word goes on past the end of a name (or starts before it), so the name is only a part of it. Scripts without spaces touch their neighbours, so a change of script ends a word. */
function continues(text: string, at: number, end: number): boolean {
  const name = [...text.slice(at, end)], before = [...text.slice(Math.max(0, at - 2), at)].at(-1), after = [...text.slice(end, end + 2)][0], front = scriptOf(name[0]), back = scriptOf(name.at(-1));
  // "C" isn't in "C++" or "C#".
  if (back === "spaced" && /^(?:#|\+(?![\p{L}\p{N}]))/u.test(text.slice(end, end + 3))) return true;
  const starts = front !== null && front !== "loose" && front === scriptOf(before), goes = back !== null && back !== "loose" && back === scriptOf(after);
  if ((starts && front === "thai") || (goes && back === "thai")) {
    // Thai has no spaces, so its own words say where one ends. A few words around the name are enough.
    const from = Math.max(0, at - 60), edges = new Set([...(thai ??= new Intl.Segmenter("th", { granularity: "word" })).segment(text.slice(from, end + 60))].map((s) => from + s.index));
    return (starts && !edges.has(at)) || (goes && !edges.has(end));
  }
  return (starts && !(front === "arabic" && JOINED.test(text.slice(Math.max(0, at - 6), at)))) || (goes && !(back === "hangul" && PARTICLES.test(text.slice(end, end + 12))));
}
/** Where a name stands in a text as a whole word. A name typed with a capital needs it at the start of each such word, so "square with your budget" doesn't name Square. */
function places(text: string, name: string): number[] {
  const all = plain(text), low = lower(all), typed = plain(name), one = lower(typed), found: number[] = [];
  if (!one) return found;
  const capitals = [...typed.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].flatMap((w) => { const at = w[0].search(CAPITAL); return at < 0 ? [] : [w.index + at]; });
  for (let at = low.indexOf(one); at >= 0; at = low.indexOf(one, at + one.length)) {
    if (capitals.every((n) => CAPITAL.test(String.fromCodePoint(all.codePointAt(at + n)!))) && !continues(all, at, at + one.length)) found.push(at);
  }
  return found;
}
/** How often a text names something, as a whole word. "Acme" is counted in "Acme Pro". */
export const mentions = (text: string, name: string): number => places(text, name).length;
// Everyday words that companies are also called, and that start sentences.
const EVERYDAY = new Set(("access active air alphabet amazon anchor apple arc arrow atlas aura base basecamp beacon bench bill blend block bloom blue bolt boost box branch brave breeze bridge bright bubble buffer cake calm canvas case chart check chime circle clay clear click close cloud compass copper craft cube current dash deep delta direct double drift drop echo edge element ember even fast field figure flex float flow focus folk forge form forward found frame fresh front gap general glide go grain graph ground grow gusto harvest help hive home hopper hub indeed insight intercom jet jump keep key later lattice lead leap level lever lift light lime line linear link list live local loom loop lucid lush make map mark match maze mercury merge method mint mission mode monday motion move next noble north notion now nova oak on one open orbit outreach pace paper path peak pilot pitch pivot plain plan plaid play point post prime pulse pure quest quick ramp rapid reach ready relay remote ring rise robin root scout seed segment sense shape shell shift signal simple slack smart snap solid spark spring sprout square stack stage standard star stripe strong swift switch table tally target tempo tide toast today together true trust unity up vault via visible vital wave way whole wise wonder word work workable zoom").split(" "));
/** Whether a name is one everyday word, so a sentence that starts with that word is counted as naming it. The report should say the counts may be off. `texts` are what it was looked for in: a word that is also used there without its capital is an everyday one, in any language. */
export function ordinaryName(name: string, texts: string[] = []): boolean {
  const one = plain(name);
  if (!/^\p{L}+$/u.test(one)) return false;
  return EVERYDAY.has(lower(one)) || (CAPITAL.test(one) && texts.some((t) => places(t, lower(one)).length > places(t, name).length));
}
/** The name a text says first. Of two that start together, the longer one. */
export function firstNamed(text: string, names: string[]): string | null {
  const found = names.flatMap((name) => { const at = places(text, name)[0]; return at === undefined ? [] : [{ name, at }]; });
  return found.sort((a, b) => a.at - b.at || b.name.length - a.name.length)[0]?.name ?? null;
}

// Pieces of a company's writing.
export const PIECES = { least: 2, most: 8 } as const;
export type Piece = { title: string; text: string };
/** The words between the three equals signs of a line such as "=== Home page ===", or null for any other line. A row of equals signs is a rule someone drew. */
function marker(line: string): string | null {
  const t = line.trim();
  return t.length > 6 && t.startsWith("===") && t.endsWith("===") && t[3] !== "=" && t.at(-4) !== "=" ? t.slice(3, -3).trim() : null;
}
/** Whether a line is a reply line, which stands between what a customer asked and what came back. */
const replyLine = (line: string) => line.trim().toLowerCase() === "--- reply ---";
/** A line of someone's own words that would be read as one of ours gets a backslash in front, and loses it when it is read. */
const guard = (text: string, ours: (line: string) => boolean) => text.split(/\r\n|\n|\r/).map((l) => (ours(l.replace(/^\\+/, "")) ? `\\${l}` : l)).join("\n");
const unguard = (text: string, ours: (line: string) => boolean) => text.split("\n").map((l) => (l.startsWith("\\") && ours(l.replace(/^\\+/, "")) ? l.slice(1) : l)).join("\n").trim();
const isMarker = (line: string) => marker(line) !== null, ours = (line: string) => isMarker(line) || replyLine(line);
/** The parts of a stored text as they are written, empty ones left out. */
function partsOf(text: string): Piece[] {
  const parts: { title: string; lines: string[] }[] = [{ title: "", lines: [] }];
  for (const line of text.split(/\r\n|\n|\r/)) {
    const title = marker(line);
    if (title === null) parts.at(-1)!.lines.push(line);
    else parts.push({ title, lines: [] });
  }
  return parts.map((p) => ({ title: p.title, text: p.lines.join("\n") })).filter((p) => p.text.trim());
}
/** The pieces of a pasted text. One without a title is called by its number, and empty ones are left out. */
export const piecesOf = (text: string): Piece[] => partsOf(text).map((p, i) => ({ title: p.title || `Piece ${i + 1}`, text: unguard(p.text, isMarker) }));
/** Pieces as one stored text. `piecesOf` gives them back as they were, whatever their words look like. */
export const piecesText = (pieces: Piece[]): string => pieces.map((p) => `=== ${p.title.replace(/\s+/g, " ").trim()} ===\n${guard(p.text, isMarker)}`).join("\n");
/**
 * The order one reader meets the pieces in, as their places in the text. Each reader starts one further on, and after everyone has had each first the next ones go
 * backwards, so no piece keeps the place that sets the tone. `turn` is which of the test's people it is, from 0.
 */
export function pieceOrder(count: number, turn: number): number[] {
  if (!count) return [];
  const from = turn % count, back = Math.floor(turn / count) % 2 === 1;
  return Array.from({ length: count }, (_, i) => (back ? from - 1 - i + 2 * count : from + i) % count);
}
/** The mark a start puts on a brand voice test, whose readers each get an order of their own. Tests from before it all had the one it was pasted in. */
export const MIXED = { order: "each" } as const;
/** How many of its own rules a company can give, and words it never uses. */
export const MOST_RULES = 10, MOST_NEVER = 30;
/** `given` is how many were typed, so a start can refuse more than are used. */
export function rulesOf(subject: Subject): { rules: string[]; never: string[]; given: { rules: number; never: number } } {
  const rules = lines(subject.fields.rules ?? ""), never = lines(subject.fields.never ?? "");
  return { rules: rules.slice(0, MOST_RULES), never: never.slice(0, MOST_NEVER), given: { rules: rules.length, never: never.length } };
}

// Support replies.
export const MOST_EXCHANGES = 5;
export type Exchange = { asked: string; reply: string };
/** What customers asked and what came back, and each one that lacks a side, by its number in the text. */
export function readExchanges(text: string): { exchanges: Exchange[]; broken: { n: number; missing: "question" | "reply" | "both" }[] } {
  const exchanges: Exchange[] = [], broken: { n: number; missing: "question" | "reply" | "both" }[] = [];
  partsOf(text).forEach((part, i) => {
    const all = part.text.split("\n"), found = all.findIndex(replyLine), at = found < 0 ? all.length : found;
    const asked = unguard(all.slice(0, at).join("\n"), ours), reply = unguard(all.slice(at + 1).join("\n"), ours);
    if (asked && reply) exchanges.push({ asked, reply });
    else broken.push({ n: i + 1, missing: asked ? "reply" : reply ? "question" : "both" });
  });
  return { exchanges, broken };
}
/** The whole ones, which readers get. A start refuses a text with a broken one. */
export const exchangesOf = (text: string): Exchange[] => readExchanges(text).exchanges;
/** Exchanges as one stored text. `readExchanges` gives them back as they were, whatever their words look like. */
export const exchangesText = (exchanges: Exchange[]): string => exchanges.map((x, i) => `=== Exchange ${i + 1} ===\n${guard(x.asked, ours)}\n--- reply ---\n${guard(x.reply, ours)}`).join("\n");
/** Which exchange a reader gets, from 0. The second group goes on after the first. */
export function exchangeFor(setup: Setup, reader: string): number {
  const count = exchangesOf(setup.subject?.text ?? "").length, at = [...setup.personas, ...(setup.confirm?.personas ?? [])].findIndex((p) => p.id === reader);
  return count && at > 0 ? at % count : 0;
}
/** Who answered is told to the report's writer only. */
export const readSupport = (subject: Subject): { company: string; from: "person" | "bot" } => ({ company: fieldOf(subject)("company"), from: fieldOf(subject)("from") === "bot" ? "bot" : "person" });

// A translated page, read by people whose first language it is in.
/** The languages a translated page can be in, by their ids in `languages`. */
export const READS = ["es", "de", "fr", "pt", "it", "nl", "pl", "sv", "tr", "ja", "ko", "zh"] as const;
/** What a person's first language is called when it is one of them. A test holds these against `languages`. */
const CALLED: Record<string, readonly string[]> = {
  en: ["english"], es: ["spanish", "español"], de: ["german", "deutsch"], fr: ["french", "français"], pt: ["portuguese", "português"], it: ["italian", "italiano"], nl: ["dutch", "nederlands"], pl: ["polish", "polski"], sv: ["swedish", "svenska"],
  tr: ["turkish", "türkçe"], ja: ["japanese", "日本語"], ko: ["korean", "한국어"], zh: ["chinese", "简体中文", "mandarin", "mandarin chinese"],
};
/** Whether someone's first language is this one. A country or a dialect in brackets, as in "Chinese (Mandarin)", doesn't matter. */
export const reads = (p: Persona, language: string): boolean => (language === "en" || p.english !== "native") && Object.hasOwn(CALLED, language) && CALLED[language]!.includes(p.language.split("(")[0]!.trim().toLowerCase());
