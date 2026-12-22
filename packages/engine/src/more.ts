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
/** The most actions a reader takes in one day, and in all of them. */
export const DAY_STEPS = 8, SERIES_STEPS = SERIES.most * DAY_STEPS;
/** Where a day's inbox is. The first day keeps the paths a single email has. */
export const dayPath = (n: number): string => (n <= 1 ? "" : `/d/${n}`);
const DAY = /^\/d\/([1-9]\d*)(?=\/|$)/;
/** Which day a path belongs to. */
export const dayOf = (path: string): number => Number(DAY.exec(path)?.[1] ?? 1);
/** The path within its day. */
export const inDay = (path: string): string => path.replace(DAY, "") || "/";

export type Series = { emails: SubjectFile[]; /** Days after the first email, one per email, never going down. */ gaps: number[]; inbox: "personal" | "work"; seed: string };
export function readSeries(subject: Subject): Series {
  const field = fieldOf(subject), emails = subject.files.filter((f) => !isPicture(f.mime)).slice(0, SERIES.most), typed = field("gaps") ? field("gaps").split(",") : [];
  const gaps: number[] = [];
  for (let i = 0; i < (emails.length || Math.min(typed.length, SERIES.most)); i++) {
    const before = gaps.at(-1), day = typed[i]?.trim() ?? "";
    // The first email is day 0. An entry that is missing, isn't a day or is before the last one is two days after it.
    gaps.push(before === undefined ? 0 : /^\d{1,3}$/.test(day) && Number(day) >= before ? Number(day) : before + 2);
  }
  return { emails, gaps, inbox: field("inbox") === "work" ? "work" : "personal", seed: field("seed") };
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
/** Another app or video. `line` is its subtitle or its channel's line, and `draw` one of the scenes' DRAWINGS. */
export type OtherItem = { title: string; by: string; line: string; body: string; draw: string; tone: number };

export type Listing = { name: string; subtitle: string; maker: string; category: string; price: string; text: string; term: string; icon: SubjectFile | null; shots: SubjectFile[]; seed: string };
export function readListing(subject: Subject): Listing {
  const field = fieldOf(subject), pictures = subject.files.filter((f) => isPicture(f.mime)), named = field("icon"), icon = (named && pictures.find((f) => f.name === named)) || null;
  return {
    name: subject.title.trim(), subtitle: field("subtitle"), maker: field("maker"), category: field("category"), price: field("price"), text: (subject.text ?? "").trim(), term: field("term") || field("category"),
    icon, shots: pictures.filter((f) => f !== icon).slice(0, MOST_SHOTS), seed: field("seed"),
  };
}

export type Clip = { title: string; channel: string; text: string; topic: string; thumb: SubjectFile | null; video: SubjectFile | null; seconds: number | null; captions: string; seed: string };
export function readClip(subject: Subject): Clip {
  const field = fieldOf(subject), seconds = Number(field("seconds"));
  return {
    title: subject.title.trim(), channel: field("channel"), text: (subject.text ?? "").trim(), topic: field("topic"), thumb: subject.files.find((f) => isPicture(f.mime)) ?? null, video: subject.files.find((f) => isVideo(f.mime)) ?? null,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null, captions: field("captions"), seed: field("seed"),
  };
}

// What an AI assistant answers when buyers ask it.
/** The most people who ask, searches per answer, characters of an answer and rivals to look for. */
export const MOST_ASKERS = 10, MOST_SEARCHES = 3, MOST_ANSWER = 6000, MOST_RIVALS = 5;
export type Ask = { brand: string; category: string; host: string; rivals: string[] };
export function readAsk(subject: Subject): Ask {
  const field = fieldOf(subject), url = subject.link ? webAddress(subject.link) : null;
  return { brand: subject.title.trim(), category: field("category"), host: field("host") || (url ? hostOf(url) : ""), rivals: lines(subject.fields.rivals ?? "").slice(0, MOST_RIVALS) };
}

/** Without case, accents or curly apostrophes, so a name is found however it is written. */
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").trim();
// Chinese, Japanese and Korean put no space between a name and the next word, so their letters never continue one.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u, LETTER = /[\p{L}\p{N}]/u;
const continues = (inside: string | undefined, outside: string | undefined) => [inside, outside].every((c) => c !== undefined && LETTER.test(c) && !UNSPACED.test(c));
/** Where a name stands in a text as a whole word. */
function places(text: string, name: string): number[] {
  const all = plain(text), one = plain(name), found: number[] = [];
  if (!one) return found;
  const letters = [...one], first = letters[0], last = letters.at(-1);
  for (let at = all.indexOf(one); at >= 0; at = all.indexOf(one, at + one.length)) {
    const before = [...all.slice(Math.max(0, at - 2), at)].at(-1), after = [...all.slice(at + one.length, at + one.length + 2)][0];
    if (!continues(first, before) && !continues(last, after)) found.push(at);
  }
  return found;
}
/** How often a text names something, as a whole word. */
export const mentions = (text: string, name: string): number => places(text, name).length;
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
/** The pieces of a pasted text. One without a title is called by its number, and empty ones are left out. */
export function piecesOf(text: string): Piece[] {
  const parts: { title: string; lines: string[] }[] = [{ title: "", lines: [] }];
  for (const line of text.split(/\r\n|\n|\r/)) {
    const title = marker(line);
    if (title === null) parts.at(-1)!.lines.push(line);
    else parts.push({ title, lines: [] });
  }
  return parts.map((p) => ({ title: p.title, text: p.lines.join("\n").trim() })).filter((p) => p.text).map((p, i) => ({ title: p.title || `Piece ${i + 1}`, text: p.text }));
}
/** How many of its own rules a company can give, and words it never uses. */
export const MOST_RULES = 10, MOST_NEVER = 30;
export const rulesOf = (subject: Subject): { rules: string[]; never: string[] } => ({ rules: lines(subject.fields.rules ?? "").slice(0, MOST_RULES), never: lines(subject.fields.never ?? "").slice(0, MOST_NEVER) });

// Support replies.
export const MOST_EXCHANGES = 5;
export type Exchange = { asked: string; reply: string };
/** What customers asked and what came back. One without both is left out. */
export function exchangesOf(text: string): Exchange[] {
  return piecesOf(text).flatMap(({ text: both }) => {
    const all = both.split("\n"), at = all.findIndex((l) => l.trim().toLowerCase() === "--- reply ---");
    const asked = all.slice(0, Math.max(at, 0)).join("\n").trim(), reply = all.slice(at + 1).join("\n").trim();
    return at >= 0 && asked && reply ? [{ asked, reply }] : [];
  });
}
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
