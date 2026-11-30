// Pulls public business contact facts out of one HTML page.

import { parseDocument } from "htmlparser2";
import type { AnyNode, Element } from "domhandler";
import type { SocialNetwork } from "./types";

export type PageLink = { href: string; text: string };

/** A staff member the business lists, with the email and LinkedIn profile shown next to them, if any. */
export type PagePerson = { name: string; role: string | null; email: string | null; linkedin: string | null };

export type PageFacts = {
  title: string | null;
  description: string | null;
  emails: string[];
  phones: string[];
  socials: { network: SocialNetwork; url: string }[];
  people: PagePerson[];
  links: PageLink[];
  address: string | null;
  country: string | null;
};

const SKIP_TEXT_TAGS = new Set(["script", "style", "noscript", "template", "svg", "head", "iframe", "object"]);
const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "li", "ul", "ol", "br", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6",
  "address", "header", "footer", "nav", "aside", "main", "figure", "figcaption", "dd", "dt", "table", "form", "label", "span",
]);

function isElement(n: AnyNode): n is Element {
  return n.type === "tag" || n.type === "script" || n.type === "style";
}

function attr(el: Element, name: string): string | undefined {
  return el.attribs?.[name];
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Visible text with line breaks between blocks, so regexes don't glue neighbours together. */
function visibleText(node: AnyNode, out: string[] = []): string[] {
  if (node.type === "text") {
    out.push((node as unknown as { data: string }).data);
    return out;
  }
  if (isElement(node)) {
    const tag = node.name.toLowerCase();
    if (SKIP_TEXT_TAGS.has(tag)) return out;
    if (BLOCK_TAGS.has(tag)) out.push("\n");
    for (const c of node.children) visibleText(c, out);
    if (BLOCK_TAGS.has(tag)) out.push("\n");
    return out;
  }
  if ("children" in node && Array.isArray((node as { children?: AnyNode[] }).children)) {
    for (const c of (node as { children: AnyNode[] }).children) visibleText(c, out);
  }
  return out;
}

function textOf(node: AnyNode): string {
  return collapse(visibleText(node).join(" "));
}

function walk(node: AnyNode, fn: (el: Element, parents: Element[]) => void, parents: Element[] = []): void {
  if (isElement(node)) {
    fn(node, parents);
    const next = [...parents, node];
    for (const c of node.children) walk(c, fn, next);
    return;
  }
  if ("children" in node && Array.isArray((node as { children?: AnyNode[] }).children)) {
    for (const c of (node as { children: AnyNode[] }).children) walk(c, fn, parents);
  }
}

// ---------- emails ----------

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*\.[a-z]{2,24}/gi;
const FILE_TLDS = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "css", "js", "ico", "pdf", "mp4", "woff", "woff2"]);
const PLACEHOLDER_DOMAINS = /(^|\.)(example\.(com|org|net)|domain\.com|yourdomain\.com|email\.com|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|test\.com|localhost)$/i;

export function cleanEmail(raw: string): string | null {
  let s = raw.trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as-is */
  }
  s = s.replace(/^mailto:/i, "").split("?")[0]!.trim().toLowerCase().replace(/^[.]+|[.]+$/g, "");
  if (!/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,24}$/.test(s)) return null;
  const [local, domain] = s.split("@") as [string, string];
  if (local.length > 64 || domain.length > 253) return null;
  if (FILE_TLDS.has(domain.split(".").pop()!)) return null; // logo@2x.png
  if (PLACEHOLDER_DOMAINS.test(domain)) return null;
  if (/^(?:your|name|user|email|you|someone|firstname|first\.last)$/.test(local)) return null;
  return s;
}

/** Turns "jane [at] acme [dot] com", "jane(at)acme(dot)com" and "jane at acme dot com" into addresses. */
export function deobfuscate(text: string): string {
  let t = text
    .replace(/\s*[[({<]\s*(?:at|@)\s*[\])}>]\s*/gi, "@")
    .replace(/\s*[[({<]\s*(?:dot|\.)\s*[\])}>]\s*/gi, ".");
  // Spelled-out form: only when the result is a plausible address.
  t = t.replace(
    /\b([a-z0-9][a-z0-9._-]{0,63})\s+(?:at|AT)\s+([a-z0-9-]{1,63}(?:\s+(?:dot|DOT)\s+[a-z0-9-]{1,63})+)\b/g,
    (_m, local: string, rest: string) => `${local}@${rest.replace(/\s+(?:dot|DOT)\s+/g, ".")}`,
  );
  return t;
}

/** Cloudflare "email protection": first byte is the XOR key. */
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

function emailsInText(text: string): string[] {
  const out: string[] = [];
  for (const m of deobfuscate(text).matchAll(EMAIL_RE)) {
    const e = cleanEmail(m[0]);
    if (e) out.push(e);
  }
  return out;
}

// ---------- phones ----------

const CALLING_CODES: Record<string, { code: string; trunk: boolean; nsn: [number, number] }> = {
  GB: { code: "44", trunk: true, nsn: [9, 10] },
  IE: { code: "353", trunk: true, nsn: [7, 9] },
  AU: { code: "61", trunk: true, nsn: [9, 9] },
  NZ: { code: "64", trunk: true, nsn: [8, 9] },
  DE: { code: "49", trunk: true, nsn: [6, 11] },
  AT: { code: "43", trunk: true, nsn: [6, 12] },
  CH: { code: "41", trunk: true, nsn: [9, 9] },
  FR: { code: "33", trunk: true, nsn: [9, 9] },
  NL: { code: "31", trunk: true, nsn: [9, 9] },
  BE: { code: "32", trunk: true, nsn: [8, 9] },
  ES: { code: "34", trunk: false, nsn: [9, 9] },
  IT: { code: "39", trunk: false, nsn: [6, 11] },
  US: { code: "1", trunk: false, nsn: [10, 10] },
  CA: { code: "1", trunk: false, nsn: [10, 10] },
};

const TLD_COUNTRY: Record<string, string> = {
  uk: "GB", ie: "IE", au: "AU", nz: "NZ", de: "DE", at: "AT", ch: "CH", fr: "FR", nl: "NL", be: "BE", es: "ES", it: "IT", us: "US", ca: "CA",
};

export function countryFromHost(host: string): string | null {
  const tld = host.toLowerCase().split(".").pop() ?? "";
  return TLD_COUNTRY[tld] ?? null;
}

const COUNTRY_NAMES: Record<string, string> = {
  "united kingdom": "GB", uk: "GB", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  ireland: "IE", australia: "AU", "new zealand": "NZ", germany: "DE", deutschland: "DE", austria: "AT", switzerland: "CH",
  france: "FR", netherlands: "NL", belgium: "BE", spain: "ES", italy: "IT", "united states": "US", usa: "US", us: "US", canada: "CA",
};

export function normaliseCountry(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase() === "UK" ? "GB" : s.toUpperCase();
  return COUNTRY_NAMES[s.toLowerCase()] ?? null;
}

/** Returns an E.164 number when the country can be worked out, else a tidied number, else null. */
export function normalisePhone(raw: string, country: string | null): string | null {
  const trimmed = raw.replace(/^tel:/i, "").replace(/\s*(?:ext|x|extension)\.?\s*\d+$/i, "").trim();
  let digits = trimmed.replace(/[^\d+]/g, "");
  if (digits.indexOf("+") > 0) return null;
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  // "+44 (0)20 ..." keeps a trunk zero after the country code.
  digits = digits.replace(/^\+(\d{1,3})0(?=\d{8,})/, (m, cc: string) => (Object.values(CALLING_CODES).some((c) => c.code === cc && c.trunk) ? `+${cc}` : m));
  if (digits.startsWith("+")) {
    const n = digits.slice(1);
    return n.length >= 8 && n.length <= 15 ? `+${n}` : null;
  }
  if (digits.length < 7 || digits.length > 15) return null;
  const info = country ? CALLING_CODES[country] : undefined;
  if (info) {
    let nsn = digits;
    if (info.code === "1" && nsn.length === 11 && nsn.startsWith("1")) nsn = nsn.slice(1);
    if (info.trunk && nsn.startsWith("0")) nsn = nsn.slice(1);
    if (nsn.length >= info.nsn[0] && nsn.length <= info.nsn[1]) return `+${info.code}${nsn}`;
  }
  return digits.length >= 9 ? collapse(trimmed) : null;
}

const PHONE_CANDIDATE = /(?:\+|00)?\(?\d[\d\s().\-/]{6,18}\d/g;
const PHONE_LABEL = /(?:tel|telephone|phone|call(?:\s+us)?|mobile|mob|fax|whatsapp|t|p|ph)\s*[.:]?\s*$/i;

function phonesInText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PHONE_CANDIDATE)) {
    const cand = m[0].trim();
    const digits = cand.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    if (/^\d{4}[-/.]\d{2}[-/.]\d{2}$/.test(cand) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(cand)) continue; // dates
    const before = text.slice(Math.max(0, m.index! - 24), m.index!);
    const labelled = PHONE_LABEL.test(before);
    const shaped = /^(?:\+|00|\(?0)/.test(cand);
    if (!labelled && !shaped) continue;
    if (/fax\s*[.:]?\s*$/i.test(before)) continue;
    out.push(cand);
  }
  return out;
}

// ---------- socials ----------

const SOCIAL_HOSTS: [RegExp, SocialNetwork][] = [
  [/(^|\.)linkedin\.com$/, "linkedin"],
  [/(^|\.)(facebook\.com|fb\.com)$/, "facebook"],
  [/(^|\.)instagram\.com$/, "instagram"],
  [/(^|\.)(twitter\.com|x\.com)$/, "x"],
  [/(^|\.)youtube\.com$/, "youtube"],
  [/(^|\.)tiktok\.com$/, "tiktok"],
];

export function socialFromUrl(raw: string): { network: SocialNetwork; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const hit = SOCIAL_HOSTS.find(([re]) => re.test(host));
  if (!hit) return null;
  const network = hit[1];
  const path = u.pathname.replace(/\/+$/, "");
  const seg = path.split("/").filter(Boolean);
  if (seg.length === 0) return null;
  const first = seg[0]!.toLowerCase();
  const ok = (() => {
    switch (network) {
      case "linkedin":
        return ["company", "in", "school", "showcase"].includes(first) && seg.length >= 2;
      case "facebook":
        return !["sharer", "sharer.php", "share", "share.php", "dialog", "plugins", "tr", "login", "events", "groups", "hashtag"].includes(first);
      case "instagram":
        return !["p", "reel", "reels", "explore", "stories", "accounts"].includes(first);
      case "x":
        return !["intent", "share", "home", "search", "hashtag", "i"].includes(first) && seg.length === 1;
      case "youtube":
        return first.startsWith("@") || ["channel", "c", "user"].includes(first);
      case "tiktok":
        return first.startsWith("@");
    }
  })();
  if (!ok) return null;
  const keep = network === "facebook" && first === "profile.php" && u.searchParams.get("id") ? `?id=${u.searchParams.get("id")}` : "";
  const canonicalHost = { linkedin: "www.linkedin.com", facebook: "www.facebook.com", instagram: "www.instagram.com", x: "x.com", youtube: "www.youtube.com", tiktok: "www.tiktok.com" }[network];
  return { network, url: `https://${canonicalHost}${path}${keep}` };
}

// ---------- people ----------

const NOT_NAME_WORDS = new Set(
  (
    "our the team meet about contact us services service home welcome book now read more opening hours find get in touch " +
    "staff people practice clinic office news blog privacy policy terms cookies menu call email phone address location " +
    "locations view all profile join careers jobs story history mission values testimonials reviews gallery pricing " +
    "appointments appointment treatments treatment new patients patient dental care company limited ltd llc inc group " +
    "street road lane avenue house floor suite london manchester sydney toronto york management leadership board directors " +
    // Job-title words: "Senior Advisor", "Vice President", "Chief Financial Officer" are titles, not names.
    "chief officer president vice director manager advisor adviser founder co-founder cofounder ceo cfo coo cto cmo cio " +
    "chairman chairwoman chairperson executive senior junior associate partner principal consultant engineer specialist " +
    "coordinator assistant administrator analyst representative supervisor secretary treasurer trustee " +
    // Section and service headings that read like two capitalised words: "Data Centers", "Public Sector".
    "public private sector data center centers centre centres building buildings energy solutions industries industrial " +
    "commercial residential results insights resources expertise ventures strategy audits engineering financing " +
    "implementation certifications reporting compliance newsroom products product features platform pricing support " +
    "development marketing sales operations finance consulting design digital media technology technologies software"
  ).split(" "),
);

/** One name word: "Jane", "O’Shea", "McDonald", "SanDoval", "Ramos-Ruiz". */
const NAME_WORD = "\\p{Lu}(?:['’]\\p{Lu})?[\\p{Ll}'’-]+(?:\\p{Lu}[\\p{Ll}'’-]+)?";
const NAME_RE = new RegExp(
  `^(?:(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof)\\.?\\s+)?${NAME_WORD}(?:\\s+(?:\\p{Lu}\\.\\s+)?(?:(?:van|von|de|da|del|der|den|di|le|la|du|bin|al|el)\\s+)*${NAME_WORD}){1,3}(?:,?\\s+(?:Jr|Sr)\\.?|\\s+(?:II|III|IV))?$`,
  "u",
);
/** Ranks and offices written before a name ("Gov.", "Col.", "Ret. Lt. Gen."): dropped from the name. */
const RANKS = /^(?:(?:Gov|Sen|Rep|Hon|Col|Gen|Lt|Ret|Capt|Cpt|Maj|Sgt|Adm|Cmdr|Rev|Fr|Sir|Dame|Judge|Amb)\.?\s+)+/;

export function looksLikeName(raw: string): string | null {
  const s = collapse(raw)
    .replace(/\s*\([^)]*\)/g, "") // "Col. Rick Gonder (USA Retired)"
    .replace(/,\s*(?:[A-Z][A-Za-z.]{1,7})(?:[\s,]+[A-Z][A-Za-z.]{1,7})*$/, "") // "Jane Doe, BDS MSc", "Amir Mortazavi, PhD"
    .replace(RANKS, "")
    .trim();
  if (s.length < 4 || s.length > 50) return null;
  if (!NAME_RE.test(s)) return null;
  const words = s.toLowerCase().replace(/[.]/g, "").split(/\s+/);
  if (words.some((w) => NOT_NAME_WORDS.has(w))) return null;
  return s;
}

function looksLikeRole(raw: string): string | null {
  const s = collapse(raw);
  if (s.length < 2 || s.length > 80) return null;
  if (/@|https?:|www\.|\d{4,}/.test(s)) return null;
  if (s.split(" ").length > 10) return null;
  if (looksLikeName(s)) return null;
  return s;
}

const CARD_CLASS = /\b(team|staff|member|person|people|profile|bio|employee|doctor|dentist|practitioner|clinician|our-people|leadership|founder)/i;
const ROLE_CLASS = /\b(role|position|job|title|designation|subtitle|occupation)\b/i;
const NAME_CLASS = /\b(name|fullname|full-name)\b/i;
const HEADING = new Set(["h2", "h3", "h4", "h5", "h6", "strong", "b"]);

function childElements(el: Element): Element[] {
  return el.children.filter(isElement);
}

function findDescendants(el: Element, pred: (e: Element) => boolean, out: Element[] = []): Element[] {
  for (const c of childElements(el)) {
    if (pred(c)) out.push(c);
    findDescendants(c, pred, out);
  }
  return out;
}

function peopleFromCards(root: AnyNode): PagePerson[] {
  const out: PagePerson[] = [];
  const cards: Element[] = [];
  walk(root, (el) => {
    const cls = `${attr(el, "class") ?? ""} ${attr(el, "id") ?? ""}`;
    if (CARD_CLASS.test(cls)) cards.push(el);
  });
  for (const card of cards) {
    const nameEl = findDescendants(card, (e) => NAME_CLASS.test(attr(e, "class") ?? "") || HEADING.has(e.name))[0];
    if (!nameEl) continue;
    const name = looksLikeName(textOf(nameEl));
    if (!name) continue;
    // Role: an element with a role-ish class, else the next sibling text block after the name.
    let role: string | null = null;
    const roleEl = findDescendants(card, (e) => e !== nameEl && ROLE_CLASS.test(attr(e, "class") ?? "") && !NAME_CLASS.test(attr(e, "class") ?? ""))[0];
    if (roleEl) role = looksLikeRole(textOf(roleEl));
    if (!role) {
      let sib = nameEl.nextSibling;
      while (sib && !(isElement(sib) || (sib.type === "text" && collapse((sib as unknown as { data: string }).data)))) sib = sib.nextSibling;
      if (sib) role = looksLikeRole(isElement(sib) ? textOf(sib) : (sib as unknown as { data: string }).data);
    }
    // Only take an email or LinkedIn profile when the card holds exactly one of
    // each, so a section wrapping several people never hands one person's
    // details to another.
    const names = findDescendants(card, (e) => (NAME_CLASS.test(attr(e, "class") ?? "") || HEADING.has(e.name)) && !!looksLikeName(textOf(e)));
    const single = new Set(names.map((e) => looksLikeName(textOf(e)))).size === 1;
    const anchors = single ? findDescendants(card, (e) => e.name === "a") : [];
    const mails = new Set<string>();
    const profiles = new Set<string>();
    for (const a of anchors) {
      const href = attr(a, "href") ?? "";
      if (/^mailto:/i.test(href)) {
        const e = cleanEmail(href);
        if (e) mails.add(e);
      } else {
        const s = socialFromUrl(href);
        if (s?.network === "linkedin" && /\/in\//.test(s.url)) profiles.add(s.url);
      }
    }
    out.push({ name, role, email: mails.size === 1 ? [...mails][0]! : null, linkedin: profiles.size === 1 ? [...profiles][0]! : null });
  }
  return out;
}

/** Words that make a line a job title: "Chief Executive Officer; Co-Founder", "Director, Marketing". */
const JOB_WORDS =
  /\b(chief|officer|ceo|cfo|coo|cto|cmo|cio|president|founder|co-?founder|owner|partner|director|manager|head|lead|vp|vice|chair|chairman|chairwoman|chairperson|advisor|adviser|principal|associate|engineer|developer|designer|consultant|analyst|specialist|coordinator|administrator|accountant|attorney|lawyer|counsel|dentist|doctor|physician|surgeon|nurse|hygienist|therapist|architect|agent|broker|realtor|secretary|treasurer|trustee|executive|supervisor|superintendent|dean|professor|lecturer|teacher|editor|producer|chef|stylist|technician|representative|recruiter|assistant|controller|strategist|scientist|researcher|officer|board member)\b/i;

const TEAM_PATH = /(^|\/)(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|leaders|founders?|management|board|about|about-us|who-we-are|our-story|company)(\/|$)/i;
const TEXT_BLOCK = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "strong", "b", "span", "div", "dt", "dd", "figcaption", "em"]);
const NAME_TAGS = new Set(["h2", "h3", "h4", "h5", "h6", "strong", "b"]);
const CHROME = new Set(["nav", "header", "footer", "aside", "form", "button", "select"]);

/**
 * People laid out without team classes (page builders such as Elementor,
 * Divi, Wix, Squarespace): a name in a heading, its job title in the next
 * text block or the one after. Kept only on a team/about-type page with 2+
 * such pairs, or on any page with 3+, and only when the line reads as a job
 * title, so ordinary headings never become people.
 */
function peopleFromHeadings(root: AnyNode, pageUrl: string): PagePerson[] {
  const blocks: { text: string; nameish: boolean }[] = [];
  walk(root, (el, parents) => {
    if (!TEXT_BLOCK.has(el.name) || CHROME.has(el.name) || parents.some((p) => CHROME.has(p.name) || SKIP_TEXT_TAGS.has(p.name))) return;
    // A leaf block: no block-level element inside it.
    if (findDescendants(el, (e) => BLOCK_TAGS.has(e.name) && e.name !== "br").length) return;
    const text = textOf(el);
    if (!text || (blocks.length && blocks[blocks.length - 1]!.text === text)) return;
    blocks.push({ text, nameish: NAME_TAGS.has(el.name) || NAME_CLASS.test(attr(el, "class") ?? "") || parents.slice(-2).some((p) => NAME_TAGS.has(p.name)) });
  });
  const out: PagePerson[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i]!.nameish) continue;
    const name = looksLikeName(blocks[i]!.text);
    if (!name) continue;
    for (const next of blocks.slice(i + 1, i + 3)) {
      if (looksLikeName(next.text)) break; // the next person: this one has no title
      const role = looksLikeRole(next.text);
      // A job title is a label, not a sentence ("Chief among our clients are cities." is copy).
      if (role && JOB_WORDS.test(role) && !/[.!?]$/.test(role) && !/\b(are|is|our|we|you|your|for every)\b/i.test(role)) {
        out.push({ name, role, email: null, linkedin: null });
        break;
      }
    }
  }
  let path = "/";
  try {
    path = new URL(pageUrl).pathname;
  } catch {
    // keep "/"
  }
  const distinct = new Set(out.map((p) => p.name.toLowerCase())).size;
  return distinct >= (TEAM_PATH.test(path) ? 2 : 3) ? out : [];
}

// ---------- JSON-LD ----------

type JsonLdFacts = {
  name: string | null;
  description: string | null;
  emails: string[];
  phones: string[];
  sameAs: string[];
  people: PagePerson[];
  address: string | null;
  country: string | null;
};

const PERSON_PARENT_KEYS = new Set(["employee", "employees", "founder", "founders", "member", "members", "staff", "owner", "director", "directors", "contactPoint", "@graph", ""]);
const BUSINESS_SKIP_TYPES = new Set(["Person", "PostalAddress", "WebSite", "WebPage", "BreadcrumbList", "ListItem", "ImageObject", "SearchAction", "Review", "Rating", "AggregateRating", "Article", "BlogPosting", "Offer", "Product"]);

function asArray<T>(v: T | T[] | undefined | null): T[] {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

function typesOf(o: Record<string, unknown>): string[] {
  return asArray(o["@type"] as string | string[]).map((t) => String(t).replace(/^https?:\/\/schema\.org\//, ""));
}

function postalToString(a: unknown): { text: string | null; country: string | null } {
  if (typeof a === "string") return { text: collapse(a) || null, country: null };
  if (!a || typeof a !== "object") return { text: null, country: null };
  const o = a as Record<string, unknown>;
  const country = typeof o.addressCountry === "object" && o.addressCountry ? (o.addressCountry as Record<string, unknown>).name : o.addressCountry;
  const parts = [o.streetAddress, o.addressLocality, o.addressRegion, o.postalCode, country]
    .map((p) => (typeof p === "string" ? collapse(p) : ""))
    .filter(Boolean);
  return { text: parts.length ? parts.join(", ") : null, country: normaliseCountry(typeof country === "string" ? country : null) };
}

function parseJsonLd(blocks: string[]): JsonLdFacts {
  const facts: JsonLdFacts = { name: null, description: null, emails: [], phones: [], sameAs: [], people: [], address: null, country: null };
  const visit = (node: unknown, parentKey: string, depth: number) => {
    if (depth > 8 || node == null) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, parentKey, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    const types = typesOf(o);
    if (types.includes("Person")) {
      if (PERSON_PARENT_KEYS.has(parentKey) && typeof o.name === "string") {
        const name = looksLikeName(o.name) ?? (o.name.trim().split(/\s+/).length >= 2 ? collapse(o.name) : null);
        if (name) {
          // A staff member's work email and profile, as the business itself publishes them.
          const email = typeof o.email === "string" ? cleanEmail(o.email) : null;
          const linkedin =
            [...asArray(o.sameAs as string | string[]), ...asArray(o.url as string | string[])]
              .map((u) => (typeof u === "string" ? socialFromUrl(u) : null))
              .find((x) => x?.network === "linkedin" && /\/in\//.test(x.url))?.url ?? null;
          facts.people.push({ name, role: typeof o.jobTitle === "string" ? collapse(o.jobTitle) : null, email, linkedin });
        }
      }
      return; // never take a person's own email/phone from markup of reviewers or authors
    }
    if (parentKey === "review" || parentKey === "author" || parentKey === "creator") return;
    const isBusiness = types.length > 0 && !types.some((t) => BUSINESS_SKIP_TYPES.has(t));
    if (isBusiness || types.includes("ContactPoint")) {
      if (isBusiness && !facts.name && typeof o.name === "string") facts.name = collapse(o.name);
      if (isBusiness && !facts.description && typeof o.description === "string") facts.description = collapse(o.description);
      for (const e of asArray(o.email as string | string[])) if (typeof e === "string") facts.emails.push(e);
      for (const p of asArray(o.telephone as string | string[])) if (typeof p === "string") facts.phones.push(p);
      for (const s of asArray(o.sameAs as string | string[])) if (typeof s === "string") facts.sameAs.push(s);
      if (isBusiness && !facts.address && o.address) {
        const a = postalToString(asArray(o.address)[0]);
        facts.address = a.text;
        facts.country = a.country;
      }
    }
    for (const [k, v] of Object.entries(o)) {
      if (k === "address" || k === "sameAs" || k === "@context") continue;
      if (v && typeof v === "object") visit(v, k, depth + 1);
    }
  };
  for (const raw of blocks) {
    try {
      visit(JSON.parse(raw.trim().replace(/^<!--|-->$/g, "")), "", 0);
    } catch {
      /* broken JSON-LD is common; ignore */
    }
  }
  return facts;
}

// ---------- page ----------

export function extractPage(html: string, pageUrl: string, countryHint: string | null): PageFacts {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  let title: string | null = null;
  const meta = new Map<string, string>();
  const links: PageLink[] = [];
  const jsonLd: string[] = [];
  const emails: string[] = [];
  const phones: string[] = [];
  const addressBlocks: string[] = [];
  const microdata: Record<string, string> = {};

  walk(doc, (el) => {
    const tag = el.name;
    if (tag === "title" && !title) title = textOf(el) || null;
    if (tag === "meta") {
      const key = (attr(el, "name") ?? attr(el, "property"))?.toLowerCase();
      const content = attr(el, "content");
      if (key && content && !meta.has(key)) meta.set(key, collapse(content));
    }
    if (tag === "script" && (attr(el, "type") ?? "").toLowerCase().includes("ld+json")) {
      jsonLd.push(el.children.map((c) => (c as unknown as { data?: string }).data ?? "").join(""));
    }
    if (tag === "a") {
      const href = attr(el, "href");
      if (href) {
        const text = textOf(el);
        if (/^mailto:/i.test(href)) {
          const e = cleanEmail(href);
          if (e) emails.push(e);
        } else if (/^tel:/i.test(href)) {
          phones.push(href.replace(/^tel:/i, ""));
        } else {
          const cf = href.match(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/i);
          if (cf) {
            const e = cleanEmail(decodeCfEmail(cf[1]!) ?? "");
            if (e) emails.push(e);
          } else {
            try {
              links.push({ href: new URL(href, pageUrl).href, text });
            } catch {
              /* bad href */
            }
          }
        }
      }
    }
    const cf = attr(el, "data-cfemail");
    if (cf) {
      const e = cleanEmail(decodeCfEmail(cf) ?? "");
      if (e) emails.push(e);
    }
    if (tag === "address") addressBlocks.push(textOf(el));
    const prop = attr(el, "itemprop");
    if (prop && ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry", "telephone", "email"].includes(prop.toLowerCase())) {
      const v = attr(el, "content") ?? textOf(el);
      if (v && !microdata[prop.toLowerCase()]) microdata[prop.toLowerCase()] = v;
    }
  });

  const ld = parseJsonLd(jsonLd);
  const body = visibleText(doc).join(" ");
  emails.push(...emailsInText(body));
  for (const e of ld.emails) {
    const c = cleanEmail(e);
    if (c) emails.push(c);
  }
  if (microdata.email) {
    const c = cleanEmail(microdata.email);
    if (c) emails.push(c);
  }
  phones.push(...phonesInText(body.replace(/[ \t]+/g, " ")));
  phones.push(...ld.phones);
  if (microdata.telephone) phones.push(microdata.telephone);

  const microAddress = ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry"]
    .map((k) => microdata[k] && collapse(microdata[k]!))
    .filter(Boolean)
    .join(", ");
  const address = ld.address ?? (microAddress || null) ?? null;
  const country = ld.country ?? normaliseCountry(microdata.addresscountry) ?? countryHint;

  const phoneOut = new Set<string>();
  for (const p of phones) {
    const n = normalisePhone(p, country);
    if (n) phoneOut.add(n);
  }

  const socials = new Map<string, { network: SocialNetwork; url: string }>();
  for (const href of [...links.map((l) => l.href), ...ld.sameAs]) {
    const s = socialFromUrl(href);
    if (s) socials.set(s.url.toLowerCase(), s);
  }

  const people = new Map<string, PagePerson>();
  for (const p of [...ld.people, ...peopleFromCards(doc), ...peopleFromHeadings(doc, pageUrl)]) {
    const key = p.name.toLowerCase();
    const prev = people.get(key);
    people.set(key, prev ? { name: prev.name, role: prev.role ?? p.role, email: prev.email ?? p.email, linkedin: prev.linkedin ?? p.linkedin } : p);
  }

  return {
    title: title || meta.get("og:title") || ld.name || null,
    description: meta.get("description") || meta.get("og:description") || ld.description || null,
    emails: [...new Set(emails)],
    phones: [...phoneOut],
    socials: [...socials.values()],
    people: [...people.values()],
    links,
    address: address ?? (addressBlocks.map(collapse).find((a) => a.length > 8 && a.length < 300) || null),
    country,
  };
}
