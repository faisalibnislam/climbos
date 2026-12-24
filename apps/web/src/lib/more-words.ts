// What starting a sequence, product email, app listing, video, AI answer, brand voice or support test asks for, shared by the server, which refuses with these
// sentences, and the New test form, which shows them before the start. Free of React, since the server reads it.
import {
  exchangesText, graphemes, isPicture, isVideo, languages, lengthOf, MOMENTS, MOST_ASKERS, MOST_EXCHANGES, MOST_NEVER, MOST_RIVALS, MOST_RULES, MOST_SHOTS, PIECES, piecesOf, readAsk, readExchanges, READS, removedLine, rulesOf, scrubSupport, SERIES, words,
  type Exchange, type Removed, type Subject,
} from "@climbos/engine";

/** The longest description of a listing, a video's, a piece, an exchange, a rule and what an AI answer test is about, in characters. */
export const MOST_LISTING = 4000, MOST_CLIP = 5000, MOST_PIECE = 6000, MOST_EXCHANGE = 4000, MOST_RULE = 200, MOST_CATEGORY = 120;
/** The longest subject line, and brand’s name in a product email. */
export const MOST_NAMED = 200;
/** name@domain.tld, with letters of any language in the domain. One rule for the server and the forms. */
export const ADDRESS = /^[^\s@<>()[\]",;:]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)$/iu;
/** How many people should read each reply. */
export const READERS_EACH = 3;
export const NO_TASK_HERE = "This test has no task. Choose blind or motivation.";
export const NO_MORE = "This Mac’s climbOS app can’t play this type of test yet. Update it, or run the test on climbOS servers.";
export const NOT_IN_CHAT = "An AI answer test asks Claude on climbOS’s own connection, so a chat app can’t play it. Run it on climbOS servers or on this Mac.";
export const NO_PICTURES = "Upload the icon and at least one screenshot.", LISTING_FILES = `A listing takes one icon and up to ${MOST_SHOTS} screenshots.`, CLIP_FILES = "A video test takes one thumbnail and one video.";
export const SERIES_COUNT = `A sequence has ${SERIES.least} to ${SERIES.most} emails.`;
/** What the two kinds with pictures can show. The same words as their entries in lib/test-types.ts, whose `notShown` needs React. */
export const MORE_SHOWS = { appListing: "pictures (PNG, JPEG, WebP or GIF)", youtube: "one picture and one MP4 or MOV video" } as const;
export const moreNotShown = (type: "appListing" | "youtube") => `${type === "appListing" ? "An app listing" : "A video"} test can show ${MORE_SHOWS[type]}. Upload one of those instead.`;

/** Such a test as asked for. `files` are the ones uploaded; their type is left out until it is known. `people` are how many take part, and `chat` says a chat app plays it. */
export type MoreAsked = { type: string; title?: string; text?: string; link?: string; files: { mime?: string }[]; fields: Record<string, string | undefined>; people?: number; chat?: boolean };
/** Text with a word in it: spaces and characters nobody sees would play as nothing. */
const said = (text: string | undefined) => words(text ?? "") > 0;
const long = (text: string | undefined, most: number) => graphemes((text ?? "").trim()) > most;
/** The fields the engine's readers look at, so both sides count the same lines. */
const read = (a: MoreAsked): Subject => ({ type: a.type as Subject["type"], title: a.title ?? "", text: a.text ?? "", files: [], fields: Object.fromEntries(Object.entries(a.fields).filter((f): f is [string, string] => f[1] !== undefined)) });

function rulesTrouble(a: MoreAsked): string | null {
  const { rules, given } = rulesOf(read(a));
  if (given.rules > MOST_RULES || rules.some((r) => graphemes(r) > MOST_RULE)) return `Give up to ${MOST_RULES} rules, each in one line.`;
  return given.never > MOST_NEVER ? `Give up to ${MOST_NEVER} words to avoid.` : null;
}
const LACKS = { question: "what the customer wrote", reply: "the reply", both: "both sides" } as const;
function exchangesTrouble(a: MoreAsked): string | null {
  const { exchanges, broken } = readExchanges(a.text ?? ""), all = exchanges.length + broken.length;
  if (!exchanges.length) return "Add at least one exchange: what the customer wrote and the reply.";
  if (all > MOST_EXCHANGES) return `A support test takes up to ${MOST_EXCHANGES} exchanges.`;
  if (broken[0]) return `Exchange ${broken[0].n} is missing ${LACKS[broken[0].missing]}.`;
  const over = exchanges.findIndex((x) => graphemes(x.asked) + graphemes(x.reply) > MOST_EXCHANGE);
  if (over >= 0) return `Exchange ${over + 1} is over ${MOST_EXCHANGE.toLocaleString("en-US")} characters. Paste a shorter part.`;
  const need = all * READERS_EACH;
  return a.people !== undefined && a.people < need ? `With ${all} exchange${all === 1 ? "" : "s"} you need at least ${need} people, so each reply is read by three.` : null;
}
/** The words that stand in for what was taken out, as the scrub writes them. */
const MARK: Record<keyof Removed, string> = { emails: "[email]", phones: "[phone]", cards: "[card]", numbers: "[number]", addresses: "[address]", links: "[link]", names: "[name]" };
const times = (text: string, mark: string) => text.split(mark).length - 1;
export type Kept = Exchange & { removed: Removed };
/** Stands in for a side nobody has typed yet, so the exchange is still read as one. */
const EMPTY_SIDE = "…";
/**
 * The exchanges as they are kept, without the personal details climbOS finds, each with what was taken out of it. The form and the server both come through
 * here, so what the form sends is what the server accepts. They are read as one text, because a name found in one place goes everywhere. `company` is the
 * company’s own name, which isn’t anyone’s personal detail.
 */
export function kept(exchanges: Exchange[], company = ""): Kept[] {
  const typed = exchanges.map((x) => ({ asked: x.asked.trim() || EMPTY_SIDE, reply: x.reply.trim() || EMPTY_SIDE })), back = readExchanges(scrubSupport(exchangesText(typed), company).text).exchanges;
  // A text made to upset the scrub loses its cards, so each side is read alone.
  const out = back.length === typed.length ? back : typed.map((x) => ({ asked: scrubSupport(x.asked, company).text, reply: scrubSupport(x.reply, company).text }));
  return out.map((x, i) => {
    const side = (k: "asked" | "reply") => (exchanges[i]![k].trim() ? x[k] : ""), was = `${exchanges[i]!.asked}\n${exchanges[i]!.reply}`, now = `${x.asked}\n${x.reply}`;
    return { asked: side("asked"), reply: side("reply"), removed: Object.fromEntries(Object.entries(MARK).map(([k, mark]) => [k, Math.max(0, times(now, mark) - times(was, mark))])) as Removed };
  });
}
const takeOut = (removed: Removed) => removedLine(removed).replace(/^Removed: (.*)\.$/, "Take these out first: $1.");
/** Why support text can't be kept yet, or null. It says what kinds of personal details are left and never repeats them. */
export function personalTrouble(exchanges: Exchange[], company?: string): string | null {
  const n = kept(exchanges, company).findIndex((x, i) => x.asked !== exchanges[i]!.asked.trim() || x.reply !== exchanges[i]!.reply.trim());
  return n < 0 ? null : `Exchange ${n + 1} still has personal details in it. ${takeOut(kept(exchanges, company)[n]!.removed)}`;
}

/** Why a support test's other words can't be kept yet: its title shows in lists and reports, and its rules reach the report's writer. */
function namedTrouble(a: MoreAsked): string | null {
  const { company = "", rules = "", never = "" } = a.fields, lines = (text: string) => text.split(/\r\n|\n|\r/).filter((l) => l.trim());
  const all: [where: string, text: string][] = [["The title", a.title ?? ""], ["The company name", company], ...lines(rules).map((l, i): [string, string] => [`Rule ${i + 1}`, l]), ...lines(never).map((l, i): [string, string] => [`Word ${i + 1} of the ones you never use`, l])];
  for (const [where, text] of all) {
    const got = scrubSupport(text, company);
    if (got.text !== text) return `${where} still has personal details in it. ${takeOut(got.removed)}`;
  }
  return null;
}

/** Why one of these can't start, by everything that needs no look inside a file and no network, in the order the form asks, or null when it can. */
export function moreTrouble(a: MoreAsked): string | null {
  const { type, title, text, link, files, fields, people, chat } = a;
  switch (type) {
    case "sequence":
      if (text?.trim() || link) return "A sequence is its email files. Leave out the text and the link.";
      if (files.length < SERIES.least || files.length > SERIES.most) return SERIES_COUNT;
      if (fields.inbox && fields.inbox !== "personal" && fields.inbox !== "work") return "inbox: use personal or work.";
      return fields.gaps && !gapsOf(fields.gaps, files.length) ? "gaps: give the day each email arrives, starting at 0 and never going back, such as 0,2,4." : null;
    case "productEmail": return !(MOMENTS as readonly string[]).includes(fields.moment ?? "") ? "Choose when the email arrives." : null;
    case "appListing":
      if (!said(title)) return "Type the app’s name.";
      if (!said(text)) return "Paste the description.";
      if (long(text, MOST_LISTING)) return "The description is over 4,000 characters.";
      if (link) return "A listing is its text and pictures. Leave out the link.";
      if (files.length < 2) return NO_PICTURES;
      if (files.length > MOST_SHOTS + 1) return LISTING_FILES;
      return files.some((f) => f.mime !== undefined && !isPicture(f.mime)) ? moreNotShown("appListing") : null;
    case "youtube": {
      if (!said(title)) return "Type the video’s title.";
      if (link) return "A video is its title, thumbnail and file. Leave out the link.";
      const known = files.every((f) => f.mime !== undefined), pictures = files.filter((f) => isPicture(f.mime ?? "")).length, videos = files.filter((f) => isVideo(f.mime ?? "")).length;
      if (known && pictures + videos < files.length) return moreNotShown("youtube");
      if (!files.length || (known && !pictures)) return "Upload the thumbnail.";
      if (files.length > 2 || pictures > 1 || videos > 1) return CLIP_FILES;
      if (fields.length?.trim() && lengthOf(fields.length) === null) return "Type the whole video’s length in minutes and seconds, such as 12:30.";
      return long(text, MOST_CLIP) ? "The description is over 5,000 characters." : null;
    }
    case "aiAnswer":
      if (!said(title)) return "Type your brand’s name.";
      if (!said(fields.category) || long(fields.category, MOST_CATEGORY)) return "Say what people would ask about, such as “project management software for small teams”.";
      if (readAsk(read(a)).given > MOST_RIVALS) return `Name up to ${MOST_RIVALS} competitors.`;
      if (people !== undefined && people > MOST_ASKERS) return `An AI answer test takes up to ${MOST_ASKERS} people, because each question is a paid search.`;
      if (chat) return NOT_IN_CHAT;
      return text?.trim() || link || files.length ? "An AI answer test needs only the brand and what people ask about. Leave out text, links and files." : null;
    case "brandVoice": {
      const pieces = piecesOf(text ?? "").filter((p) => said(p.text));
      if (pieces.length < PIECES.least) return "Add at least two pieces.";
      if (pieces.length > PIECES.most) return `A voice test takes up to ${PIECES.most} pieces.`;
      const over = pieces.find((p) => graphemes(p.text) > MOST_PIECE);
      if (over) return `“${over.title}” is over 6,000 characters. Paste a shorter part.`;
      return rulesTrouble(a) ?? (link || files.length ? "A voice test is pasted text. Leave out links and files." : null);
    }
    case "support":
      if (fields.from && fields.from !== "person" && fields.from !== "bot") return "from: use person or bot.";
      return exchangesTrouble(a) ?? rulesTrouble(a) ?? (link || files.length ? "A support test is pasted text. Leave out links and files." : null) ?? personalTrouble(readExchanges(text ?? "").exchanges, fields.company) ?? namedTrouble(a);
    default: return null;
  }
}
/** What a sequence’s email without a subject line needs. An .eml keeps its own; an .html file has none unless its title or the person gives one. */
export const noSubject = (name: string, html: boolean) => `“${name}” has no subject line. ${html ? "Type one." : "Add one, save the email again and upload it."}`;
export const NO_SENDER = "Type the address these emails are sent from.", BAD_SENDER = "Type the From address as name@example.com.";
/** The day each email arrives, or null when what was typed doesn't say one for each, starting at 0 and never going back. */
export function gapsOf(typed: string, emails: number): number[] | null {
  const days = typed.split(",").map((d) => d.trim());
  if (days.length !== emails || days.some((d) => !/^\d{1,3}$/.test(d))) return null;
  const n = days.map(Number);
  return n[0] === 0 && n.every((d, i) => i === 0 || d >= n[i - 1]!) ? n : null;
}

const languageName = (id: string) => languages.find((l) => l.id === id)?.title ?? id;
/** Why a page translated to this language can't be tested with these people, or null. */
export const languageTrouble = (id: string): string | null => ((READS as readonly string[]).includes(id) ? null : `climbOS can’t vouch for readers of that language yet. It can for: ${READS.map(languageName).join(", ")}.`);
export const noReaders = (id: string) => `Nobody in this group reads ${languageName(id)} as their first language. Choose another group or write people who do.`;
