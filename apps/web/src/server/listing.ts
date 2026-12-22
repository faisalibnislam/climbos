// What an app's public page says of itself, for the person to check in the New test form. One address someone typed, read once, and only where robots.txt lets us.
// The page is material: it is parsed as text, nothing in it runs, and no other address in it is opened. Nothing is stored or started here.
import "server-only";
import { cut } from "@climbos/cloud/cut";
import { decodeHtml, htmlInCharset, pageFacts, textOf } from "@climbos/email";
import { MOST_SHOTS, webAddress } from "@climbos/engine";
import { oneLine } from "@/lib/subject-lines";
import { CloudError } from "./cloud";
import { address as checkedAddress, fetchPublic, robotsAllow, type Refused } from "./link";

export const LISTING_REFUSED = "That page refuses automated reading. Type the listing in, or upload its pictures.";
export const NO_LISTING = "That page has nothing climbOS can read as a listing. Type it in instead.";
const NOT_OPENED = "That page didn’t open. Check the address, or type the listing in.", TOO_LARGE = "That page is too large to read. Type the listing in instead.";
const MOST_PAGE = 3 * 1024 * 1024, SECONDS = 15, MOST_NAME = 100, MOST_LISTING = 4000;

/** `icon` and `shots` are addresses for the person to see. climbOS never opens them. */
export type ListingRead = { name: string; subtitle: string; maker: string; category: string; price: string; text: string; icon: string | null; shots: string[] };

/** A page that asks whether a person is reading it. */
const ROBOT = /\b(verify (that )?you('|’)?(re| are)( a)? human|(are you|you[’']re not|not) a robot|checking your browser|unusual traffic|security check|enable javascript and cookies to continue|just a moment|press (and|&) hold)\b/i;
/** A page with fewer characters than this says one thing, such as "Just a moment". */
const SHORT = 600;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
const decoded = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, dec: string, hex: string, name: string) => {
  if (name) return NAMED[name.toLowerCase()]!;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
});
/** Someone else's text as plain words: no tags, no control characters, and none that hide or turn the text around. Joiners stay, since emoji and many scripts need them. */
function plain(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  // Far more than is kept, so a huge text costs little.
  let text = decoded(value.slice(0, most * 20));
  // Taking a tag out can join the halves of another.
  for (let before = "", n = 0; before !== text; n++) { before = text; text = n < 10 ? text.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<\/?[a-z!][^<>]*>?/gi, "") : text.replace(/[<>]/g, ""); }
  text = text.replace(/\r\n?/g, "\n").replace(/[\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, (c) => (c === "\n" ? c : c === "\t" ? " " : ""));
  return cut(text.split("\n").map((l) => l.replace(/[^\S\n]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim(), most).trim();
}
const line = (value: unknown, most = MOST_NAME) => cut(oneLine(plain(value, most)), most);

type Thing = Record<string, unknown>;
const isThing = (x: unknown): x is Thing => typeof x === "object" && x !== null && !Array.isArray(x);
const many = (x: unknown): unknown[] => (Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]);
const first = (x: unknown) => many(x)[0];
const APP = /^(?:https?:\/\/schema\.org\/)?(?:SoftwareApplication|MobileApplication)$/i;
/** The first app described in a page's JSON-LD. A block that can't be read is passed over. */
function appIn(blocks: string[]): Thing | null {
  for (const block of blocks.slice(0, 50)) {
    let data: unknown;
    try { data = JSON.parse(block); } catch { continue; }
    const top = many(data).filter(isThing), found = top.flatMap((x) => [x, ...many(x["@graph"]).filter(isThing)]).find((x) => many(x["@type"]).some((t) => typeof t === "string" && APP.test(t)));
    if (found) return found;
  }
  return null;
}
const nameIn = (x: unknown): unknown => { const one = first(x); return isThing(one) ? one.name : one; };
/** "1,299.00" and "1.299,00" are both 1299, and "2,99" is 2.99. A comma before exactly three digits stands between thousands. */
const numberIn = (t: string) => Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replaceAll(",", "") : /^\d{1,3}(\.\d{3})+,\d+$/.test(t) ? t.replaceAll(".", "").replace(",", ".") : t.replace(",", "."));
/** "$2.99", or nothing for a free app or one without a price. */
function priceIn(x: unknown): string {
  const offer = first(x);
  if (!isThing(offer)) return "";
  const said = line(String(offer.price ?? offer.lowPrice ?? ""), 20), n = numberIn(said), currency = line(offer.priceCurrency, 3).toUpperCase();
  if (!said || !Number.isFinite(n)) return Number.isNaN(n) && /\d/.test(said) ? said : "";
  if (n <= 0) return "";
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n); } catch { return said; }
}
/** The web addresses of these pictures, read against the page's own. */
function pictures(x: unknown, page: string, most: number): string[] {
  const out = new Set<string>();
  for (const one of many(x).slice(0, 100)) {
    const typed = isThing(one) ? (one.url ?? one.contentUrl) : one;
    if (typeof typed !== "string" || !typed.trim()) continue;
    try { const url = new URL(decoded(typed.trim()), page); if (/^https?:$/.test(url.protocol) && url.href.length <= 2000) out.add(url.href); } catch { /* not an address */ }
    if (out.size >= most) break;
  }
  return [...out];
}
/** "https://schema.org/HealthApplication" is "Health". */
const categoryIn = (x: unknown) => line(first(x)).replace(/^https?:\/\/schema\.org\//i, "").replace(/(?<=\p{L})Application$/u, "");

/** Reads one listing's page, or says why it can't. Never throws. */
export async function readListing(address: string, signal: AbortSignal): Promise<ListingRead | { refused: string }> {
  let at: string, page: Awaited<ReturnType<typeof fetchPublic>>;
  try {
    at = checkedAddress(address);
    if (!webAddress(at)) return { refused: NOT_OPENED };
    if (!(await robotsAllow(at, signal))) return { refused: signal.aborted ? NOT_OPENED : LISTING_REFUSED };
    page = await fetchPublic(at, {
      allowed: (m) => m === "text/html", most: MOST_PAGE, seconds: SECONDS, accept: "text/html", shown: NO_LISTING, signal,
      before: async (next) => { at = next; if (!(await robotsAllow(next, signal))) throw Object.assign(new CloudError("invalid", LISTING_REFUSED), { status: 403 }); },
    });
  } catch (e) {
    const { status, said } = e as Refused, { message } = e as Error;
    if (status === 401 || status === 403 || status === 429 || status === 451 || (said && ROBOT.test(textOf(said)))) return { refused: LISTING_REFUSED };
    return { refused: status === 413 ? TOO_LARGE : message === NO_LISTING || message.startsWith("That address is only") || message.startsWith("That isn’t a web") ? message : NOT_OPENED };
  }
  const html = decodeHtml(htmlInCharset(page.bytes, page.charset)), { title, meta, data } = pageFacts(html), app = appIn(data);
  if (!app) {
    const words = textOf(html);
    if (ROBOT.test(title) || (words.length < SHORT && ROBOT.test(words))) return { refused: LISTING_REFUSED };
  }
  const name = line(app?.name) || line(meta["og:title"]);
  if (!name) return { refused: NO_LISTING };
  const icon = pictures(app?.image, at, 1)[0] ?? null, shots = pictures(app?.screenshot, at, MOST_SHOTS);
  return {
    name, subtitle: line(app?.alternativeHeadline), maker: line(nameIn(app?.author)) || line(nameIn(app?.publisher)), category: categoryIn(app?.applicationCategory), price: priceIn(app?.offers),
    text: plain(app?.description, MOST_LISTING) || plain(meta["og:description"], MOST_LISTING), icon, shots: shots.length || app ? shots : pictures(meta["og:image"], at, 1),
  };
}
