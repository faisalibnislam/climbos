// Social profile links and website values in imported contact files. Each
// network's link becomes one canonical URL and a handle (country and mobile
// subdomains, tracking parameters and trailing slashes dropped; bare handles
// accepted in that network's own column). A website column holding a social,
// marketplace, link-shortener, directory, parked or hosting-platform address
// is never used as the company's domain; social links in it move to their
// own field. The regular expressions are RE2-compatible and the DuckDB import
// builds its SQL from these same specs (normalise.ts, socialSql()).

export const SOCIAL_NETS = ["linkedin_company", "x", "facebook", "instagram", "youtube", "tiktok"] as const;
export type SocialNet = (typeof SOCIAL_NETS)[number];

export type SocialRule = {
  /** Matched against the link's path ("" or "/..."); group 1 is the handle. */
  path: string;
  /** Matched against the query string when the handle is there (group 1). */
  query?: string;
  /** The canonical link, "$1" standing for the handle. */
  url: string;
  lower: boolean;
};
export type SocialSpec = {
  /** The network's hosts (after www., m., country and language subdomains are dropped), as an alternation. */
  hosts: string;
  rules: SocialRule[];
  /** A bare handle in the network's own column, as a full match; group 1 (or 2) the handle. */
  bare?: string;
  /** The canonical link for a bare handle. */
  bareUrl?: string;
  /** Path words that aren't handles. */
  reserved: string[];
};

export const SOCIAL_SPECS: Readonly<Record<SocialNet, SocialSpec>> = {
  linkedin_company: {
    hosts: String.raw`linkedin\.com`,
    rules: [{ path: String.raw`^/(?:company|school|showcase)/([A-Za-z0-9_.%-]{2,100})(?:/.*)?$`, url: "https://www.linkedin.com/company/$1", lower: true }],
    reserved: ["login", "signup", "feed"],
  },
  x: {
    hosts: String.raw`twitter\.com|x\.com`,
    rules: [{ path: String.raw`^/@?([A-Za-z0-9_]{1,15})(?:/.*)?$`, url: "https://x.com/$1", lower: true }],
    bare: String.raw`@?([A-Za-z0-9_]{1,15})`,
    bareUrl: "https://x.com/$1",
    reserved: ["home", "share", "intent", "i", "search", "hashtag", "explore", "settings", "login", "signup", "messages", "notifications", "compose", "tos", "privacy", "about", "yes", "no", "true", "false"],
  },
  facebook: {
    hosts: String.raw`facebook\.com|fb\.com`,
    rules: [
      { path: String.raw`^/profile\.php/?$`, query: String.raw`(?:^|&)id=([0-9]{5,20})(?:&|$)`, url: "https://www.facebook.com/profile.php?id=$1", lower: false },
      { path: String.raw`^/(?:pages|pg)/(?:[^/]+/)*([0-9]{5,20})/?$`, url: "https://www.facebook.com/$1", lower: false },
      { path: String.raw`^/(?:pg/|people/[^/]+/)?([A-Za-z0-9.-]{2,80})(?:/.*)?$`, url: "https://www.facebook.com/$1", lower: true },
    ],
    bare: String.raw`([A-Za-z0-9]{5,50})`,
    bareUrl: "https://www.facebook.com/$1",
    reserved: ["pages", "pg", "groups", "events", "sharer", "sharer.php", "share", "share.php", "watch", "marketplace", "people", "home.php", "login", "login.php", "dialog", "plugins", "photo.php", "permalink.php", "story.php", "hashtag", "gaming", "l.php", "profile.php", "help", "policies", "yes", "no", "true", "false", "none"],
  },
  instagram: {
    hosts: String.raw`instagram\.com|instagr\.am`,
    rules: [{ path: String.raw`^/([A-Za-z0-9_.]{1,30})(?:/.*)?$`, url: "https://www.instagram.com/$1", lower: true }],
    bare: String.raw`@([A-Za-z0-9_.]{1,30})|([A-Za-z0-9_]{1,30})`,
    bareUrl: "https://www.instagram.com/$1",
    reserved: ["p", "reel", "reels", "explore", "stories", "accounts", "tv", "direct", "about", "legal", "developer", "yes", "no", "true", "false"],
  },
  youtube: {
    hosts: String.raw`youtube\.com`,
    rules: [
      { path: String.raw`^/@([A-Za-z0-9_.-]{3,30})(?:/.*)?$`, url: "https://www.youtube.com/@$1", lower: true },
      { path: String.raw`^/channel/(UC[A-Za-z0-9_-]{22})(?:/.*)?$`, url: "https://www.youtube.com/channel/$1", lower: false },
      { path: String.raw`^/c/([A-Za-z0-9_.-]{1,100})(?:/.*)?$`, url: "https://www.youtube.com/c/$1", lower: true },
      { path: String.raw`^/user/([A-Za-z0-9_.-]{1,100})(?:/.*)?$`, url: "https://www.youtube.com/user/$1", lower: true },
    ],
    bare: String.raw`@([A-Za-z0-9_.-]{3,30})`,
    bareUrl: "https://www.youtube.com/@$1",
    reserved: [],
  },
  tiktok: {
    hosts: String.raw`tiktok\.com`,
    rules: [{ path: String.raw`^/@([A-Za-z0-9_.]{2,24})(?:/.*)?$`, url: "https://www.tiktok.com/@$1", lower: true }],
    bare: String.raw`@([A-Za-z0-9_.]{2,24})|([A-Za-z0-9_]{2,24})`,
    bareUrl: "https://www.tiktok.com/@$1",
    reserved: ["yes", "no", "true", "false"],
  },
};

/** The parts of a link the way DuckDB's regexp_extract reads them: host, path and query. */
export const URL_PARTS = String.raw`^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#]*@)?([^/?#:]*)(?::[^/?#]*)?(/[^?#]*)?(?:\?([^#]*))?`;
/** Subdomains that don't change whose profile it is: www., m., mobile., uk., de-de. */
export const HOST_PREFIXES = String.raw`^(?:(?:www|m|mobile|mbasic|touch|web|business|[a-z]{2}(?:-[a-z]{2})?)\.)+([^.]+\.[^.]+)$`;
/** The handle at the end of a canonical link. */
export const HANDLE_OF_URL = String.raw`[/@=]([^/@=]+)$`;

const re = (src: string, flags = "") => new RegExp(src, flags);
const full = (src: string) => re(`^(?:${src})$`);
const urlOf = (t: string) => (/^https?:\/\//i.test(t) ? t : `https://${t}`);

export function urlParts(raw: string): { host: string; path: string; query: string } {
  const m = re(URL_PARTS).exec(urlOf(raw));
  const host0 = (m?.[1] ?? "").toLowerCase();
  const h = re(HOST_PREFIXES).exec(host0);
  return { host: h ? h[1]! : host0, path: m?.[2] ?? "", query: m?.[3] ?? "" };
}

/** A social profile link as { url, handle }, or null. `raw` has been through tidyField(). */
export function socialLink(net: SocialNet, raw: string | null | undefined): { url: string; handle: string } | null {
  if (!raw) return null;
  const spec = SOCIAL_SPECS[net];
  const t = raw;
  const make = (h: string, rule: { url: string; lower: boolean }) => {
    const handle = rule.lower ? h.toLowerCase() : h;
    return spec.reserved.includes(handle.toLowerCase()) ? null : { url: rule.url.replace("$1", handle), handle };
  };
  if (spec.bare) {
    const m = full(spec.bare).exec(t);
    if (m) return make(m[1] ?? m[2]!, { url: spec.bareUrl!, lower: true });
  }
  const p = urlParts(t);
  if (!full(spec.hosts).test(p.host)) return null;
  for (const rule of spec.rules) {
    const m = re(rule.path).exec(p.path);
    if (!m) continue;
    if (rule.query) {
      const q = re(rule.query).exec(p.query);
      if (q) return make(q[1]!, rule);
      continue;
    }
    const out = make(m[1]!, rule);
    if (out) return out;
  }
  return null;
}

export const socialHandle = (url: string | null | undefined) => (url ? (re(HANDLE_OF_URL).exec(url)?.[1] ?? null) : null);

export type WebsiteKind = "social" | "marketplace" | "directory" | "shortener" | "parked" | "hosted" | "hosted_path";
export const WEBSITE_KIND_LABELS: Record<WebsiteKind, string> = {
  social: "Social profile",
  marketplace: "Marketplace storefront",
  directory: "Directory listing",
  shortener: "Link shortener or link page",
  parked: "Parked domain",
  hosted: "Site on a website builder",
  hosted_path: "Page on a shared site",
};

const LIST: Record<WebsiteKind, string[]> = {
  social: [
    "facebook.com", "fb.com", "fb.me", "instagram.com", "instagr.am", "twitter.com", "x.com", "linkedin.com", "youtube.com", "youtu.be",
    "tiktok.com", "pinterest.com", "snapchat.com", "threads.net", "reddit.com", "vimeo.com", "whatsapp.com", "wa.me", "t.me",
    "telegram.me", "discord.gg", "discord.com", "medium.com", "nextdoor.com", "patreon.com", "twitch.tv", "soundcloud.com",
    "behance.net", "dribbble.com", "github.com", "bsky.app", "mastodon.social", "flickr.com", "quora.com",
  ],
  marketplace: [
    "etsy.com", "amazon.com", "amazon.ca", "amazon.co.uk", "amazon.com.au", "amazon.de", "ebay.com", "ebay.co.uk", "ebay.ca",
    "ebay.com.au", "walmart.com", "aliexpress.com", "alibaba.com", "poshmark.com", "depop.com", "mercari.com", "redbubble.com",
    "teespring.com", "spreadshirt.com", "zazzle.com", "faire.com", "fiverr.com", "upwork.com", "airbnb.com", "vrbo.com",
    "booking.com", "opentable.com", "doordash.com", "ubereats.com", "grubhub.com", "toasttab.com", "gumroad.com", "kickstarter.com",
    "gofundme.com", "eventbrite.com", "thumbtack.com", "taskrabbit.com", "shopify.com", "squareup.com", "clover.com", "vagaro.com",
    "styleseat.com", "booksy.com", "mindbodyonline.com", "calendly.com", "acuityscheduling.com", "square.link",
  ],
  directory: [
    "yelp.com", "yelp.ca", "yelp.co.uk", "yelp.com.au", "yellowpages.com", "yellowpages.ca", "yellowpages.com.au", "yell.com",
    "bbb.org", "angi.com", "angieslist.com", "homeadvisor.com", "houzz.com", "tripadvisor.com", "tripadvisor.ca",
    "crunchbase.com", "zoominfo.com", "manta.com", "mapquest.com", "foursquare.com", "glassdoor.com", "indeed.com",
    "bizapedia.com", "opencorporates.com", "chamberofcommerce.com", "google.com", "maps.google.com", "apple.com",
    "healthgrades.com", "zocdoc.com", "avvo.com", "findlaw.com", "justia.com", "lawyers.com", "superpages.com", "citysearch.com",
    "merchantcircle.com", "hotfrog.com", "dnb.com", "bing.com", "trustpilot.com", "clutch.co", "g2.com", "capterra.com",
    "realtor.com", "zillow.com", "trulia.com", "redfin.com", "apartments.com", "loopnet.com", "truelocal.com.au", "yelp.ie",
    "wikipedia.org", "about.me",
  ],
  shortener: [
    "bit.ly", "bitly.com", "t.co", "goo.gl", "tinyurl.com", "ow.ly", "buff.ly", "rebrand.ly", "lnkd.in", "cutt.ly", "tiny.cc", "is.gd",
    "v.gd", "shorturl.at", "rb.gy", "linktr.ee", "linktree.com", "beacons.ai", "lnk.bio", "linkin.bio", "bio.link", "campsite.bio",
    "tap.bio", "msha.ke", "g.page", "hubs.ly", "bit.do", "s.id", "t.ly", "shor.by", "solo.to", "allmylinks.com",
  ],
  parked: [
    "sedoparking.com", "sedo.com", "hugedomains.com", "dan.com", "afternic.com", "bodis.com", "parkingcrew.net", "above.com",
    "domainmarket.com", "buydomains.com", "undeveloped.com", "uniregistry.com", "godaddy.com", "namecheap.com", "networksolutions.com",
    "register.com", "domains.google", "parked.com", "parklogic.com", "brandbucket.com", "squadhelp.com", "atom.com",
  ],
  hosted: [
    "wordpress.com", "wixsite.com", "wix.com", "squarespace.com", "weebly.com", "blogspot.com", "blogger.com", "myshopify.com",
    "godaddysites.com", "square.site", "webflow.io", "github.io", "netlify.app", "vercel.app", "herokuapp.com", "carrd.co",
    "tumblr.com", "business.site", "strikingly.com", "mystrikingly.com", "jimdo.com", "jimdosite.com", "site123.me", "yolasite.com",
    "webnode.com", "homestead.com", "ueniweb.com", "myportfolio.com", "substack.com", "ghost.io", "bigcartel.com", "storenvy.com",
    "company.site", "mailchimpsites.com", "framer.website", "framer.ai", "durable.co", "hibu.com", "wpengine.com", "wpcomstaging.com",
    "pages.dev", "web.app", "firebaseapp.com", "azurewebsites.net", "edublogs.org",
  ],
  hosted_path: ["sites.google.com", "business.google.com", "notion.site", "canva.site", "my.canva.site"],
};
/** Domain -> what kind of site it is. */
export const WEBSITE_KINDS: ReadonlyMap<string, WebsiteKind> = (() => {
  const m = new Map<string, WebsiteKind>();
  for (const [kind, list] of Object.entries(LIST) as [WebsiteKind, string[]][]) for (const d of list) if (!m.has(d)) m.set(d, kind);
  return m;
})();

const parentOf = (d: string) => {
  const i = d.indexOf(".");
  const p = i >= 0 ? d.slice(i + 1) : "";
  return p.includes(".") ? p : "";
};

/**
 * What a website's domain is when it isn't the business's own: a social
 * network, marketplace, directory, link shortener, parking page or website
 * builder. `own` is true for a business's own subdomain on a website builder
 * (acme.wordpress.com), which counts as its domain. Null for an ordinary domain.
 */
export function websiteKind(domain: string | null | undefined): { kind: WebsiteKind; own: boolean } | null {
  if (!domain) return null;
  const exact = WEBSITE_KINDS.get(domain);
  if (exact) return { kind: exact, own: false };
  const p1 = parentOf(domain);
  const k1 = p1 ? WEBSITE_KINDS.get(p1) : undefined;
  const p2 = p1 ? parentOf(p1) : "";
  const k2 = p2 ? WEBSITE_KINDS.get(p2) : undefined;
  const k = k1 ?? k2;
  if (!k) return null;
  return { kind: k, own: k === "hosted" };
}
