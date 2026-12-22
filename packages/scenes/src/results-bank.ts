// The other ads and results on the page: what makes a written set usable, and a made-up set for when there is none.
import { AD_LIMITS, type Device } from "@climbos/engine";
import { hash, mulberry32 } from "./fillers.ts";
import BANK from "./results-bank.json" with { type: "json" };

/** `path` is up to 2 words after the address and `links` up to 4 links under the ad. A page written without them still works. */
export type OtherAd = { business: string; host: string; headline: string; description: string; path?: string[]; links?: string[] };
export type Organic = { site: string; host: string; title: string; snippet: string };
export type Results = { ads: OtherAd[]; organic: Organic[]; related: string[] };
/** The advertiser under test, who must never turn up among the others. */
export type Own = { host: string; business: string };

/** Names no written or built-in result may contain as a word. */
export const REAL_BRANDS: string[] = [
  "Google", "Bing", "Yahoo", "DuckDuckGo", "Baidu", "Yandex", "Amazon", "Apple", "Microsoft", "Meta", "Facebook", "Instagram", "WhatsApp", "YouTube", "Wikipedia", "Reddit",
  "Quora", "Yelp", "eBay", "Etsy", "Walmart", "Costco", "Best Buy", "Home Depot", "IKEA", "AliExpress", "Alibaba", "Temu", "Shein", "Zalando", "Tesco", "Argos",
  "Shopify", "WooCommerce", "WordPress", "Wix", "Squarespace", "GoDaddy", "Salesforce", "HubSpot", "Mailchimp", "Zendesk", "Atlassian", "Notion", "Asana", "Trello", "Slack", "Dropbox",
  "Adobe", "Canva", "Figma", "Oracle", "SAP", "IBM", "Intuit", "QuickBooks", "Xero", "OpenAI", "ChatGPT", "LinkedIn", "TikTok", "Snapchat", "Pinterest", "Netflix",
  "Spotify", "Disney", "PayPal", "Stripe", "Klarna", "Mastercard", "Trustpilot", "Tripadvisor", "Airbnb", "Expedia", "Uber", "Checkatrade", "Angi", "Thumbtack", "TaskRabbit", "Craigslist",
  "Glassdoor", "Fiverr", "Upwork", "Capterra", "G2", "Forbes", "NerdWallet", "Wirecutter", "CNET", "BBC", "CNN", "Nike", "Adidas", "Samsung", "Sony", "Tesla",
];

/** Brands that are also ordinary words: in a text they count only with a capital letter, as in "Slack" but not "slack". */
const ORDINARY = new Set(["Apple", "Slack", "Notion", "Stripe", "Meta", "Oracle", "Canva", "Adobe", "Asana", "Thumbtack", "SAP"]);

const MOST = { business: 25, site: 25, headline: 90, description: 180, title: 70, snippet: 200, related: 60, host: 60, path: 15, link: 25 } as const;
const SHOWN = { ads: 3, organic: 8, related: 6, path: 2, links: 4 } as const;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** Control characters, halves of a broken character, and marks that turn the reading direction or take no room. */
const HIDDEN = /[\p{Cc}\p{Cs}\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;

/** Plain text: whole tags go first, then any bracket left over. Whitespace of any kind becomes one space. */
export const plain = (text: string) => text.replace(/\s+/g, " ").replace(HIDDEN, "").replace(/<[/!]?[a-z][^<>]*>/gi, "").replace(/[<>]/g, "").replace(/ +/g, " ").trim();
/** At most `most` characters, ending on a whole word where one is near, with … in place of the rest. */
export function cut(text: string, most: number): string {
  const all = [...text];
  if (all.length <= most) return text;
  const room = all.slice(0, most - 1).join(""), space = room.lastIndexOf(" ");
  return `${(space > room.length * 0.6 ? room.slice(0, space) : room).trimEnd()}…`;
}

const bare = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");
/** Whether a host or a name is the tested advertiser's own. */
export function isOwn(own: Own, host: string, name: string): boolean {
  const mine = bare(own.host), theirs = bare(host), called = own.business.trim().toLowerCase();
  return (mine !== "" && (theirs === mine || theirs.endsWith(`.${mine}`) || mine.endsWith(`.${theirs}`))) || (called !== "" && name.trim().toLowerCase() === called);
}

const spaced = (text: string) => ` ${text.normalize("NFKC").replace(/[\u00AD\u200C\u200D]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const words = (text: string) => spaced(text).toLowerCase();
/** Whether the text has a well-known brand in it, other than one that `term`, the search or anything else it may repeat, names itself. */
export function namesBrand(text: string, term: string): boolean {
  const said = words(text), asked = words(term), written = spaced(text).split(" ");
  return REAL_BRANDS.some((b) => said.includes(words(b)) && !asked.includes(words(b))
    && (!ORDINARY.has(b) || written.some((w) => w.toLowerCase() === b.toLowerCase() && w[0] !== w[0]!.toLowerCase())));
}
/**
 * The same for a web address, which has no capitals or spaces: apple.com and homedepot.com are the brand, apple-pie-notes.com isn't.
 * A brand with a longer name of one unusual word counts inside another word too (googleplumbers.com). A short one would find "bing" in "plumbing".
 */
const hostNamesBrand = (host: string, term: string) =>
  namesBrand(host, term) || REAL_BRANDS.some((b) => {
    const name = b.toLowerCase().replace(/ /g, ""), inside = name.length >= 6 && !ORDINARY.has(b) && !b.includes(" ");
    return !words(term).includes(words(b)) && !words(term).includes(` ${name} `) && host.split(".").some((part) => part === name || (inside && part.includes(name)));
  });

/**
 * A written results page made safe to show, or null when it can't be used: the wrong shape, too few results, the tested
 * advertiser among the others, or a well-known brand the search (`term`) doesn't name itself.
 */
export function fitResults(raw: unknown, own: Own, term = ""): Results | null {
  if (!raw || typeof raw !== "object") return null;
  const { ads, organic, related = [] } = raw as Record<string, unknown>;
  if (!Array.isArray(ads) || !Array.isArray(organic) || !Array.isArray(related) || ads.length < 3 || organic.length < 6) return null;
  const row = <K extends keyof typeof MOST>(from: unknown, keys: readonly K[]): Record<K, string> | null => {
    const out = {} as Record<K, string>;
    for (const k of keys) {
      const v = (from as Record<string, unknown> | null)?.[k];
      if (typeof v !== "string") return null;
      // A host is refused when it is too long, not cut into another one.
      out[k] = k === "host" ? v.trim().toLowerCase() : cut(plain(v), MOST[k]);
      if (!out[k]) return null;
    }
    return out;
  };
  /** An optional list: left out when it is missing or empty, null when it isn't a list of words. */
  const list = (from: unknown, key: "path" | "links", most: number): Partial<OtherAd> | null => {
    const v = (from as Record<string, unknown>)[key];
    if (v === undefined) return {};
    if (!Array.isArray(v) || v.some((t) => typeof t !== "string")) return null;
    const words = (v as string[]).map((t) => cut(plain(t), most)).filter(Boolean).slice(0, SHOWN[key]);
    return words.length ? { [key]: words } : {};
  };
  const advert = (x: unknown): OtherAd | null => {
    const r = row(x, ["business", "host", "headline", "description"]), path = r && list(x, "path", MOST.path), links = r && list(x, "links", MOST.link);
    return r && path && links ? { ...r, ...path, ...links } : null;
  };
  const a = ads.map(advert), o = organic.map((x) => row(x, ["site", "host", "title", "snippet"]));
  if (a.includes(null) || o.includes(null) || related.some((r) => typeof r !== "string")) return null;
  const fit: Results = {
    ads: (a as OtherAd[]).slice(0, SHOWN.ads), organic: (o as Organic[]).slice(0, SHOWN.organic),
    related: (related as string[]).map((r) => cut(plain(r), MOST.related)).filter(Boolean).slice(0, SHOWN.related),
  };
  const named = [...fit.ads.map((x) => ({ host: x.host, name: x.business })), ...fit.organic.map((x) => ({ host: x.host, name: x.site }))];
  if (named.some((x) => x.host.length > MOST.host || !HOST.test(x.host) || isOwn(own, x.host, x.name) || hostNamesBrand(x.host, term))) return null;
  const said = [...fit.ads, ...fit.organic].flatMap((x) => Object.values(x).flat()).concat(fit.related);
  return said.some((t) => namesBrand(t, term)) ? null : fit;
}

/** Made-up results for any search, picked the same way every time for the same seed. */
export function bankResults(term: string, seed: string, own: Own): Results {
  const rand = mulberry32(hash(`results:${seed}`));
  const pick = <T>(from: readonly T[], n: number): T[] => {
    const all = [...from];
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [all[i], all[j]] = [all[j]!, all[i]!];
    }
    return all.slice(0, n);
  };
  // The search is only ever a label, so any words fit. The mark it ends with goes, since words follow it, and a long one is cut, so they still show.
  const asked = cut(plain(term).replace(/ *\| */g, " ").replace(/[ ?!.]+$/, ""), 40) || "Your search", first = [...asked][0]!;
  const fill = (text: string, most: number) => cut(text.replace(/\{([tT])erm\}/g, (_, t: string) => (t === "T" ? first.toUpperCase() + asked.slice(first.length) : asked)), most);
  // "plumber near me near me" and "plumber price prices" would give the page away.
  const whole = plain(term), had = words(whole).replace(/s(?= )/g, ""), more = BANK.related.filter((r) => !had.includes(words(r).replace(/s(?= )/g, "")));
  return {
    ads: pick(BANK.businesses.filter((b) => !isOwn(own, b.host, b.name)), SHOWN.ads).map((b) => {
      const ad = b.ads[Math.floor(rand() * b.ads.length)]!;
      return { business: b.name, host: b.host, headline: fill(ad.headline, MOST.headline), description: ad.descriptions.join(" "), path: b.path, links: b.links };
    }),
    organic: pick(BANK.organic.filter((o) => !isOwn(own, o.host, o.site)), SHOWN.organic).map((o) => ({ site: o.site, host: o.host, title: fill(o.title, MOST.title), snippet: o.snippet })),
    related: whole && !whole.endsWith("?") ? more.map((r) => `${whole} ${r}`).filter((r) => [...r].length <= MOST.related) : [],
  };
}

/** The first whole sentences that fit in one ad description, or the start of the first one. */
function oneDescription(text: string): string {
  let out = "";
  for (const s of text.split(/(?<=[.!?]) +|(?<=[。！？])/)) {
    const more = out ? `${out} ${s}` : s;
    if ([...more].length > AD_LIMITS.description) break;
    out = more;
  }
  return out || cut(text, AD_LIMITS.description);
}

/**
 * Another ad as it is drawn beside the tested one (`mine`): as many links and address words, at least as many headline parts and descriptions,
 * and no more than the screen gives any ad. What a written ad lacks comes from plain spare words, others for each ad (`n`).
 */
export function beside(ad: OtherAd, n: number, mine: { headlines: number; descriptions: number; links: number; path: number }, device: Device): Required<OtherAd> {
  const upTo = (have: string[], spare: string[], least: number, most = least) => {
    const start = (n * 2) % spare.length, more = [...spare.slice(start), ...spare.slice(0, start)].filter((t) => !have.some((h) => h.toLowerCase() === t.toLowerCase()));
    return [...have, ...more.slice(0, Math.max(0, least - have.length))].slice(0, most);
  };
  const phone = device === "phone", long = [...ad.description].length > AD_LIMITS.description;
  const description = phone ? oneDescription(ad.description) : mine.descriptions > 1 && !long ? `${ad.description} ${BANK.spare.descriptions[n % BANK.spare.descriptions.length]!}` : ad.description;
  return {
    ...ad, description, headline: upTo(ad.headline.split(/ *\| */).filter(Boolean), BANK.spare.headlines, Math.min(mine.headlines, phone ? 2 : 3), phone ? 2 : 3).join(" | "),
    path: upTo(ad.path ?? [], BANK.spare.path, mine.path), links: upTo(ad.links ?? [], BANK.spare.links, mine.links),
  };
}
