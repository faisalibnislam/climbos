// The other ads and results on the page: what makes a written set usable, and a made-up set for when there is none.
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

const MOST = { business: 25, site: 25, headline: 90, description: 180, title: 70, snippet: 200, related: 60, host: 60, path: 15, link: 25 } as const;
const SHOWN = { ads: 3, organic: 8, related: 6, path: 2, links: 4 } as const;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** Control characters, halves of a broken character, and marks that turn the reading direction or take no room. */
const HIDDEN = /[\p{Cc}\p{Cs}\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;

/** Plain text: whole tags go first, then any bracket left over. Whitespace of any kind becomes one space. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(HIDDEN, "").replace(/<[/!]?[a-z][^<>]*>/gi, "").replace(/[<>]/g, "").replace(/ +/g, " ").trim();
/** At most `most` characters, ending on a whole word where one is near, with … in place of the rest. */
function cut(text: string, most: number): string {
  const all = [...text];
  if (all.length <= most) return text;
  const room = all.slice(0, most - 1).join(""), space = room.lastIndexOf(" ");
  return `${(space > room.length * 0.6 ? room.slice(0, space) : room).trimEnd()}…`;
}

const bare = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");
/** Whether a host or a name is the tested advertiser's own. */
function isOwn(own: Own, host: string, name: string): boolean {
  const mine = bare(own.host), theirs = bare(host), called = own.business.trim().toLowerCase();
  return (mine !== "" && (theirs.endsWith(mine) || mine.endsWith(`.${theirs}`))) || (called !== "" && name.trim().toLowerCase() === called);
}

const words = (text: string) => ` ${text.normalize("NFKC").replace(/[\u00AD\u200C\u200D]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Whether the text has a well-known brand in it, other than one the search itself names. */
function namesBrand(text: string, term: string): boolean {
  const said = words(text), asked = words(term);
  return REAL_BRANDS.some((b) => said.includes(words(b)) && !asked.includes(words(b)));
}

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
  if (named.some((x) => x.host.length > MOST.host || !HOST.test(x.host) || isOwn(own, x.host, x.name))) return null;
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
  // A long search is cut before it goes in, so the words around it still show.
  const asked = cut(plain(term), 40) || "this", first = [...asked][0]!;
  const fill = (text: string, most: number) => cut(text.replace(/\{([tT])erm\}/g, (_, t: string) => (t === "T" ? first.toUpperCase() + asked.slice(first.length) : asked)), most);
  return {
    ads: pick(BANK.businesses.filter((b) => !isOwn(own, b.host, b.name)), SHOWN.ads).map((b) => {
      const ad = b.ads[Math.floor(rand() * b.ads.length)]!;
      return { business: b.name, host: b.host, headline: fill(ad.headline, MOST.headline), description: fill(ad.description, MOST.description) };
    }),
    organic: pick(BANK.organic.filter((o) => !isOwn(own, o.host, o.site)), SHOWN.organic).map((o) => ({ site: o.site, host: o.host, title: fill(o.title, MOST.title), snippet: fill(o.snippet, MOST.snippet) })),
    related: pick(BANK.related, SHOWN.related).map((r) => fill(r, MOST.related)),
  };
}
