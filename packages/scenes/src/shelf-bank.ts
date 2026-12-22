// The other apps and videos on a shelf: what makes a written one usable, and made-up ones for any search when there are none.
import { readClip, readListing, SHELF_OTHERS, type OtherItem, type Subject } from "@climbos/engine";
import { inEnglish } from "./board-bank.ts";
import { visible } from "./doc-files.ts";
import { DRAWINGS, TONES } from "./feed-art.ts";
import { hash, mulberry32 } from "./fillers.ts";
import { namesBrand, plain } from "./results-bank.ts";
import BANK from "./shelf-bank.json" with { type: "json" };

export type Look = "apps" | "videos";
const MOST = { title: 70, by: 40, line: 60, category: 40, body: 600 };
/** Fewer written items than this and the built-in ones are used. */
const LEAST = 4;
/** How many of the built-in ones are picked for what was searched, or for a video's topic. The rest are a mix, as real results are. */
const NEAR = 4;

const named = (names: string[]) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${names.join("|")})(?![\p{L}\p{N}])`, "u");
/** Real stores, assistants, apps and channels that REAL_BRANDS doesn't hold. They count as written here, capitals included. */
const REAL = named([
  "App Store", "Google Play", "Play Store", "Gemini", "Copilot", "Perplexity", "Siri", "Alexa", "Android", "iPhone", "iPad", "iCloud", "Vimeo", "Twitch", "Telegram", "Discord", "Duolingo", "Babbel", "Busuu", "Memrise", "Quizlet", "Anki", "Headspace", "Strava",
  "MyFitnessPal", "Fitbit", "Garmin", "Peloton", "Noom", "Todoist", "TickTick", "Evernote", "Goodnotes", "Obsidian", "OneNote", "YNAB", "Venmo", "Revolut", "Monzo", "Splitwise", "Rocket Money", "NerdWallet", "PocketGuard", "Goodbudget", "Expensify", "Zelle", "Cash App", "Truebill", "Simplifi", "Bitwarden", "LastPass", "1Password", "Dashlane", "EveryDollar", "Mvelopes", "Monarch Money", "Quicken", "Credit Karma", "Experian", "Honeydue", "Mobills", "Afterpay", "SoFi", "Betterment", "Wealthfront", "Nubank", "Paytm", "PhonePe", "GCash", "Robinhood", "Coinbase", "AllTrails", "Komoot", "Citymapper", "Waze",
  "Snapseed", "VSCO", "Lightroom", "Photoshop", "CapCut", "InShot", "Shazam", "SoundCloud", "Audible", "Kindle", "Goodreads", "Coursera", "Udemy", "Khan Academy", "Skillshare", "Roblox", "Minecraft", "Fortnite", "Candy Crush", "Wordle", "Tinder", "Lyft", "DoorDash", "Instacart", "AccuWeather",
  "MrBeast", "Veritasium", "Kurzgesagt", "Vsauce", "Mark Rober", "PewDiePie", "MKBHD", "Marques Brownlee", "Linus Tech Tips", "Tasty", "Bon Appétit", "Babish", "Joshua Weissman", "Ali Abdaal", "Crash Course", "TED-Ed", "National Geographic", "Vox", "Buzzfeed", "BuzzFeed", "Yoga With Adriene", "Bob Ross",
]);
/** Real apps called by an everyday word. Only a whole name is one: "keep calm" is fine, an app called "Calm" isn't. */
const EVERYDAY = new Set("calm signal mint zoom bear things strong forest flo hevy finch threads tasks notes chrome maps messenger blinkist mimo nike chime acorns wise cleo affirm plum".split(" "));
/** Who someone is or what they earn is never said on a shelf. The short words mean something else in other languages, so those count in English only. */
const WHO = /\b(?:wom[ae]n|girls?|females?|lad(?:y|ies)|gentlem[ae]n|mums?|mommy|mothers?|fathers?|husbands?|wife|wives|boyfriends?|girlfriends?|incomes?|salar(?:y|ies)|wages?|pa(?:yday|ychecks?))(?![\p{L}])/iu, WHO_ENGLISH = /\b(?:m[ae]n|males?|boys?|moms?|dads?|s?he|hers?|his|him|(?:her|him)self)\b/i;

const same = (a: string, b: string) => {
  const low = (t: string) => plain(t).toLowerCase(), first = (t: string) => low(t).split(/\s*[:|–—]\s|\s-\s/)[0]!;
  return visible(a) && visible(b) && (low(a) === low(b) || first(a) === first(b));
};
type Own = { title: string; by: string };
const isTested = (x: { title: string; by: string }, own: Own) => [x.title, x.by].some((t) => same(t, own.title) || same(t, own.by));
/** Whether a drawing is one of ours. "toString" isn't, though every object has it. */
const drawn = (name: unknown): name is string => typeof name === "string" && DRAWINGS.includes(name);

/**
 * The apps or videos written for a test, without those that break a rule: no title, maker or words, the tested one's name, a real one, markup, a field that is too long,
 * who someone is, or a title another has already. The rest are kept. Null when fewer than 4 are left.
 */
export function fitShelf(raw: unknown, look: Look, own: Own): OtherItem[] | null {
  if (!Array.isArray(raw)) return null;
  const titles = new Set<string>(), kept = raw.flatMap((x: unknown): OtherItem[] => {
    if (!x || typeof x !== "object") return [];
    const given = { line: "", ...x, ...(look === "videos" ? { category: "" } : {}) } as Record<string, unknown>, f = {} as Record<keyof typeof MOST, string>;
    for (const k of Object.keys(MOST) as (keyof typeof MOST)[]) {
      const v = given[k];
      if (typeof v !== "string" || v.includes("<") || [...v].length > MOST[k]) return [];
      f[k] = k === "body" ? v.split(/\r\n?|\n/).map(plain).join("\n").trim() : plain(v);
    }
    const all = Object.values(f).join("\n"), key = f.title.toLowerCase();
    if (![f.title, f.by, f.body].every(visible) || (look === "apps" && !visible(f.category)) || titles.has(key) || isTested(f, own)) return [];
    if (namesBrand(all, "") || REAL.test(all) || [f.title, f.by].some((t) => EVERYDAY.has(t.toLowerCase())) || WHO.test(all) || (inEnglish(all) && WHO_ENGLISH.test(all))) return [];
    titles.add(key);
    const from = hash(f.title), tone = given.tone;
    return [{ ...f, draw: drawn(given.draw) ? given.draw : DRAWINGS[from % DRAWINGS.length]!, tone: Number.isInteger(tone) && (tone as number) >= 0 ? (tone as number) % TONES.length : (from >>> 8) % TONES.length }];
  });
  return kept.length < LEAST ? null : kept.slice(0, SHELF_OTHERS);
}

const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
/** "Workouts" is about a workout, but "car" isn't about care. */
const meets = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Made-up apps or videos, picked the same way every time for the same seed. They lean to what was searched for, or to the tested video's topic. */
export function bankShelf(look: Look, term: string, seed: string, n = SHELF_OTHERS): OtherItem[] {
  const rand = mulberry32(hash(`shelf:${look}:${seed}`)), pool = BANK[look].map((x) => ({ item: x as OtherItem & { words?: string }, near: 0 }));
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j]!, pool[i]!]; }
  const asked = [...new Set(tokens(term))];
  for (const p of pool) { const about = tokens(`${p.item.words ?? ""} ${p.item.category}`); p.near = asked.filter((t) => about.some((w) => meets(t, w))).length; }
  const picked = pool.filter((p) => p.near > 0).sort((a, b) => b.near - a.near).slice(0, NEAR), rest = pool.filter((p) => !picked.includes(p));
  // Two of the same drawing side by side would look made up, so those come last.
  const used = new Set(picked.map((p) => p.item.draw)), fresh = rest.filter((p) => !used.has(p.item.draw) && used.add(p.item.draw));
  return [...picked, ...fresh, ...rest.filter((p) => !fresh.includes(p))].slice(0, n).map(({ item: { words: _, ...x } }) => x);
}

/** What stands around the tested app or video: the written ones that can be used, filled up from the built-in ones. `written` when any of the written ones are. */
export function shelfOf(subject: Subject): { others: OtherItem[]; written: boolean } {
  const look: Look = subject.type === "youtube" ? "videos" : "apps", app = readListing(subject), clip = readClip(subject);
  const own = { title: subject.title, by: look === "apps" ? app.maker : clip.channel };
  let raw: unknown = null;
  try { raw = JSON.parse(subject.fields.shelf || "null"); } catch { /* The built-in ones take over. */ }
  const kept = fitShelf(raw, look, own) ?? [], bank = bankShelf(look, look === "apps" ? `${app.term} ${app.category}` : clip.topic, app.seed, BANK[look].length);
  const spare = bank.filter((b) => !isTested(b, own) && !kept.some((k) => isTested(b, k)));
  return { others: [...kept, ...spare].slice(0, SHELF_OTHERS), written: kept.length > 0 };
}
