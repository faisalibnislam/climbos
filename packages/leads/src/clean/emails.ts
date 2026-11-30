// Email addresses in imported contact files: typos fixed (only on the big
// free-mail providers' domains and in impossible endings like ".con"),
// team inboxes recognised, throwaway and test addresses refused, each address
// classed as work, personal, role or sole trader, and how well the address
// matches the person's name.

import { DISPOSABLE_DOMAINS } from "../disposable-domains";
import { normaliseNamePart } from "../emails";
import { companyKey } from "./companies";
import { nameVariants } from "./nicknames";

/**
 * The free-mail domains, exactly as public.is_free_mail() lists them
 * (supabase/migrations/20261129320000_security_hardening.sql). A test reads
 * the function's definition and checks the two lists are the same.
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "yahoo.es", "yahoo.it", "yahoo.ca",
  "yahoo.com.au", "ymail.com", "rocketmail.com", "hotmail.com", "hotmail.co.uk", "hotmail.fr", "hotmail.de", "hotmail.it",
  "hotmail.es", "outlook.com", "outlook.co.uk", "live.com", "live.co.uk", "live.ca", "live.com.au", "msn.com", "aol.com",
  "aol.co.uk", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net",
  "gmx.co.uk", "web.de", "mail.com", "yandex.com", "yandex.ru", "mail.ru", "zoho.com", "zohomail.com", "fastmail.com",
  "hey.com", "tutanota.com", "tuta.io", "btinternet.com", "sky.com", "virginmedia.com", "talktalk.net", "ntlworld.com",
  "blueyonder.co.uk", "orange.fr", "free.fr", "laposte.net", "wanadoo.fr", "libero.it", "virgilio.it", "t-online.de",
  "qq.com", "163.com", "126.com", "naver.com", "rediffmail.com", "shaw.ca", "rogers.com", "sympatico.ca", "bigpond.com",
  "bigpond.net.au", "optusnet.com.au", "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "cox.net", "earthlink.net",
]);

/** The same test as public.is_free_mail(): the address is at a free-mail provider. */
export function isPersonalEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return FREE_MAIL_DOMAINS.has(email.trim().split("@")[1]?.toLowerCase() ?? "");
}

/** Endings that no domain has, written for .com, .net, .org or .co.uk. Applied to every domain. */
export const TLD_TYPOS: Readonly<Record<string, string>> = {
  con: "com", cmo: "com", comm: "com", coom: "com", ocm: "com", vom: "com", xom: "com", cpm: "com", comn: "com", cim: "com",
  cpom: "com", colm: "com", conm: "com", ccom: "com", c0m: "com", copm: "com", cokm: "com", clm: "com", "come": "com",
  nett: "net", nte: "net", ner: "net",
  ogr: "org", orgg: "org", rog: "org", prg: "org",
  "co.ukk": "co.uk", "co.uj": "co.uk", "co.ul": "co.uk", "co.ik": "co.uk", "co.yk": "co.uk", "couk": "co.uk",
};

/** Misspellings of the big providers' names, for each provider's own domain. */
const PROVIDER_TYPOS: Record<string, string[]> = {
  "gmail.com": ["gmial", "gmai", "gamil", "gmali", "gmal", "gmil", "gnail", "gmaill", "gmaiil", "gmsil", "gmaul", "gmall", "gmeil", "gemail", "gimail", "gmqil", "gmaik", "gmaio", "gmail1", "gnmail", "gmaol", "gmakl", "gmajl", "g-mail", "gmaile", "ggmail", "gmaii", "gamail", "gmeal", "gmail.", "gmai.l", "gma.il", "gm.ail"],
  "yahoo.com": ["yaho", "yahooo", "yhoo", "yahho", "yaoo", "yahou", "yshoo", "yahooi", "uahoo", "tahoo", "yaboo", "yanoo", "yhaoo", "yahool", "yahhoo"],
  "hotmail.com": ["hotmal", "hotmial", "hotmai", "hotmaill", "hotnail", "homail", "hotamil", "hotmil", "hotmeil", "hotmali", "hptmail", "htmail", "hotmaul", "hormail", "hotmall", "hotmaik", "hoitmail", "hotemail", "hotail", "hotmsil"],
  "outlook.com": ["outlok", "outllook", "outloo", "otlook", "outlookk", "oulook", "outloook", "outlool", "putlook", "outlouk", "ourlook", "outlokk", "outook"],
  "aol.com": ["aol1", "aoll", "ao", "aool"],
  "icloud.com": ["iclod", "icoud", "icluod", "iclould", "icloud1", "icould", "iclud", "icloude", "icload"],
  "comcast.net": ["comcat", "comcas", "comast", "concast"],
  "live.com": ["livr", "lve", "liv"],
  "msn.com": ["msm", "mns"],
  "protonmail.com": ["protonmial", "protonmal", "protomail"],
  "sbcglobal.net": ["sbcgloble", "sbcglobel", "sbcgobal"],
  "verizon.net": ["verizn", "verison", "verzion"],
  "btinternet.com": ["btinternt", "btinterent", "btinernet"],
};
/** Endings that are real elsewhere but a slip on these providers' names (gmail.co, gmail.cm, hotmail.om). */
const PROVIDER_TLD_SLIPS = ["co", "cm", "om", "cn", "net", "org", "c"];

/** Bad domain -> the provider's domain. Never a company's domain: those are only fixed in their ending (TLD_TYPOS). */
export const EMAIL_DOMAIN_TYPOS: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  const providers = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com", "comcast.net", "msn.com", "protonmail.com", "sbcglobal.net", "verizon.net", "btinternet.com", "live.com"];
  for (const p of providers) {
    const [name, tld] = [p.slice(0, p.indexOf(".")), p.slice(p.indexOf(".") + 1)];
    for (const typo of PROVIDER_TYPOS[p] ?? []) if (!typo.endsWith(".")) m.set(`${typo}.${tld}`, p);
    // The provider's name with the wrong real ending: gmail.co, yahoo.cm. Not hotmail.co.uk or yahoo.ca, which exist.
    for (const t of PROVIDER_TLD_SLIPS) {
      if (t === tld) continue;
      if (["live.net", "msn.net", "comcast.com", "verizon.com"].includes(`${name}.${t}`)) continue;
      m.set(`${name}.${t}`, p);
    }
  }
  // Dots typed inside the provider's name.
  for (const t of ["gmai.lcom", "gm.ail.com", "gma.il.com", "g.mail.com"]) m.set(t, "gmail.com");
  // Real domains of their own never count as typos.
  for (const real of FREE_MAIL_DOMAINS) m.delete(real);
  for (const real of ["ao.com", "gmx.com", "live.ca", "msn.co"]) m.delete(real);
  return m;
})();

const tldOf = (d: string) => {
  // Two-part endings first, for the co.uk slips.
  const two = d.split(".").slice(-2).join(".");
  return TLD_TYPOS[two] !== undefined ? two : d.slice(d.lastIndexOf(".") + 1);
};

/**
 * Takes the first address out of an email column and fixes its typing:
 * "John.Smith @ Gmial.con" -> "john.smith@gmail.com". Spaces around @ and
 * dots, double and trailing dots, impossible endings and misspelled big
 * providers. Returns null when there is no "@". `fixed` says a typo was fixed.
 * The import's DuckDB macros (email_pick, email_fix) do the same steps.
 */
export function pickEmail(raw: string | null | undefined): { email: string | null; fixed: boolean } {
  if (!raw) return { email: null, fixed: false };
  const spaced = raw.replace(/^mailto:/i, "");
  const plain = (t: string) => t.split(/[;,\s]+/).find((p) => p.includes("@"))?.trim().replace(/^<|>$/g, "").toLowerCase();
  const asTyped = plain(spaced);
  const e = plain(spaced.replace(/\s*([@.])\s*/g, "$1"));
  if (!e) return { email: null, fixed: false };
  const at = e.lastIndexOf("@");
  const local = e.slice(0, at).replace(/\.{2,}/g, ".").replace(/^\.+|\.+$/g, "");
  let domain = e.slice(at + 1).replace(/\.{2,}/g, ".").replace(/^\.+|\.+$/g, "");
  const tld = tldOf(domain);
  if (TLD_TYPOS[tld] !== undefined) domain = domain.slice(0, domain.length - tld.length) + TLD_TYPOS[tld];
  domain = EMAIL_DOMAIN_TYPOS.get(domain) ?? domain;
  const out = `${local}@${domain}`;
  return { email: out, fixed: out !== asTyped };
}

/** Local parts of team inboxes rather than one person (compared without "+tag"). */
export const ROLE_LOCALS: ReadonlySet<string> = new Set([
  "info", "information", "sales", "support", "help", "helpdesk", "hello", "hi", "hey", "admin", "administrator", "office", "contact",
  "contactus", "contact-us", "contact.us", "team", "noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply",
  "billing", "accounts", "accounting", "invoices", "invoice", "payments", "finance", "careers", "career", "jobs", "job", "recruiting",
  "recruitment", "hiring", "hr", "humanresources", "people", "marketing", "press", "media", "pr", "news", "newsletter", "enquiries",
  "enquiry", "inquiries", "inquiry", "service", "services", "customerservice", "customer.service", "customercare", "care", "feedback",
  "webmaster", "postmaster", "hostmaster", "abuse", "security", "privacy", "legal", "compliance", "orders", "order", "shop", "store",
  "bookings", "booking", "reservations", "reception", "frontdesk", "front.desk", "general", "mail", "email", "partners", "partnerships",
  "events", "studio", "hq", "membership", "members", "donations", "volunteer", "volunteers", "operations", "ops", "it", "tech",
  "dispatch", "estimates", "quotes", "quote", "appointments", "accountspayable", "ap", "ar", "purchasing", "procurement", "team.sales",
  "salesteam", "sales.team", "supportteam", "all", "staff", "everyone", "board", "investors", "ir", "community", "social",
]);
export const isRoleLocal = (local: string) => ROLE_LOCALS.has(local.split("+")[0]!);

/** Throwaway inboxes: the hand-picked list in disposable-domains.ts plus these (from the same CC0 list). */
export const THROWAWAY_DOMAINS: ReadonlySet<string> = new Set([
  ...DISPOSABLE_DOMAINS,
  "guerrillamail.info", "grr.la", "pokemail.net", "spam4.me", "yopmail.com", "cool.fr.nf", "jetable.fr.nf", "nospam.ze.tc",
  "nomail.xl.cx", "mega.zik.dj", "speed.1s.fr", "courriel.fr.nf", "moncourrier.fr.nf", "monemail.fr.nf", "monmail.fr.nf",
  "mailinator2.com", "notmailinator.com", "reallymymail.com", "sogetthis.com", "spamherelots.com", "thisisnotmyrealemail.com",
  "mailinater.com", "suremail.info", "binkmail.com", "bobmail.info", "chammy.info", "devnullmail.com", "letthemeatspam.com",
  "mailinator.org", "safetymail.info", "zippymail.info", "10minutemail.co.uk", "10minutemail.de", "10minutemail.org",
  "10minutemail.us", "20minutemail.it", "temp-mail.ru", "tempmail.de", "tempmail.us.com", "tempmailaddress.com", "tempomail.fr",
  "temporaryemail.net", "temporaryinbox.com", "trashmail.at", "trashmail.io", "trashmail.me", "trashmail.ws", "trashmailer.com",
  "wegwerfmail.de", "wegwerfmail.net", "wegwerfmail.org", "einrot.com", "fakemailgenerator.com", "armyspy.com", "cuvox.de",
  "dayrep.com", "fleckens.hu", "gustr.com", "jourrapide.com", "rhyta.com", "superrito.com", "teleworm.us", "mailnull.com",
  "spamex.com", "spamfree24.org", "spaml.com", "emailtemporario.com.br", "minuteinbox.com", "emailfake.com", "fakemail.fr",
  "mailtemp.info", "tempmail.ninja", "tempmail.plus", "inboxkitten.com", "mailsac.com", "getnada.com", "nada.ltd",
  "linshiyouxiang.net", "mvrht.net", "spamdecoy.net", "mailexpire.com",
]);

const parentOf = (d: string) => {
  const i = d.indexOf(".");
  const p = i >= 0 ? d.slice(i + 1) : "";
  return p.includes(".") ? p : "";
};

/** A throwaway inbox's domain, or a subdomain of one (x.mailinator.com). */
export function isThrowawayDomain(domain: string | null | undefined): boolean {
  for (let d = domain ?? ""; d; d = parentOf(d)) if (THROWAWAY_DOMAINS.has(d)) return true;
  return false;
}

/** Domains reserved for examples and tests (RFC 2606 and 6761) and stand-ins people type. */
export const TEST_DOMAINS: ReadonlySet<string> = new Set([
  "example.com", "example.org", "example.net", "example.edu", "test.com", "test.org", "test.net", "testing.com", "domain.com",
  "yourdomain.com", "yourcompany.com", "asdf.com", "asdfasdf.com", "qwerty.com", "fake.com",
  "fakeemail.com", "noemail.com", "nomail.com", "none.com", "no.com", "na.com", "null.com", "xxx.com", "aaa.com",
  "sample.com", "dummy.com", "invalid.com", "mailinator.test", "nowhere.com", "noreply.com", "donotreply.com", "blah.com",
]);
/** Endings reserved for tests and local networks. */
export const TEST_TLDS: ReadonlySet<string> = new Set(["test", "example", "invalid", "localhost", "local", "internal", "lan", "home", "corp", "localdomain"]);
/** Local parts people type when they won't give an address. */
export const PLACEHOLDER_LOCALS: ReadonlySet<string> = new Set([
  "test", "testing", "test1", "test123", "tester", "asdf", "asdfasdf", "qwerty", "noemail", "no-email", "no_email", "nomail",
  "no.email", "none", "noone", "no-one", "nobody", "na", "n.a", "null", "nil", "fake", "fakeemail", "sample", "example", "email",
  "youremail", "your.email", "your-email", "yourname", "your.name", "name", "someone", "somebody", "user", "username", "dummy",
  "unknown", "xxx", "xxxx", "abc", "abc123", "123", "1234", "12345", "aaa", "foo", "foobar", "dontemail", "donotemail", "noaddress",
  "declined", "refused", "notprovided", "not.provided", "noemailaddress", "noemailprovided", "none.provided",
]);
/** Keyboard mashes at the start of a local part or domain name. */
export const MASH_PREFIXES: readonly string[] = ["asdf", "qwer", "zxcv", "hjkl", "sdfg", "dfgh", "uiop"];

const sameChar = (s: string) => s.length >= 3 && [...s].every((c) => c === s[0]);

/** True for addresses that are test or placeholder data: test@test.com, a@example.org, noemail@gmail.com, asdf@asdf.com, aaa@aaa.com. */
export function isTestEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at).split("+")[0]!;
  const domain = email.slice(at + 1);
  const label = domain.split(".")[0]!;
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (TEST_DOMAINS.has(domain) || TEST_TLDS.has(tld) || domain.endsWith(".example.com")) return true;
  if (PLACEHOLDER_LOCALS.has(local)) return true;
  if (MASH_PREFIXES.some((m) => local.startsWith(m) || label.startsWith(m))) return true;
  if (sameChar(local.replace(/[._-]/g, "")) && sameChar(label)) return true;
  return false;
}

export type EmailClass = "work" | "personal" | "role" | "sole_trader";
export const EMAIL_CLASS_LABELS: Record<EmailClass, string> = {
  work: "Work email",
  personal: "Personal email",
  role: "Team inbox",
  sole_trader: "Business's own email (free mail)",
};

/**
 * What kind of address it is: a team inbox (info@, sales@...), a work address
 * at a company's own domain, a personal free-mail address, or a sole trader's
 * free-mail address: a business with a name but no website or domain of its
 * own (joesplumbing@gmail.com for "Joe's Plumbing"). A free-mail address that
 * spells the person's name (john.smith@gmail.com) and not the business's is
 * personal; pass the person's names to tell them apart. Null without an address.
 */
export function emailClass(
  email: string | null | undefined,
  opts: { companyDomain?: string | null; companyName?: string | null; firstName?: string | null; lastName?: string | null } = {},
): EmailClass | null {
  const e = email?.trim().toLowerCase();
  if (!e || !e.includes("@")) return null;
  const at = e.lastIndexOf("@");
  if (isRoleLocal(e.slice(0, at))) return "role";
  if (!FREE_MAIL_DOMAINS.has(e.slice(at + 1))) return "work";
  // A company domain that is itself a free-mail domain isn't one of its own.
  if ((opts.companyDomain && !FREE_MAIL_DOMAINS.has(opts.companyDomain.toLowerCase())) || !opts.companyName?.trim()) return "personal";
  const match = emailNameMatch(e, opts.firstName, opts.lastName);
  if ((match === "high" || match === "medium") && !namesBusiness(e.slice(0, at), opts.companyName)) return "personal";
  return "sole_trader";
}

/** The address's local part spells a word of the business's name: "joesplumbing" for "Joe's Plumbing", "joe" for "Joes Cafe". */
function namesBusiness(local: string, companyName: string): boolean {
  const loc = local.split("+")[0]!.replace(/[^a-z]/g, "");
  const words = (companyKey(companyName) ?? "").split(" ").filter((w) => w.length >= 3);
  return words.some((w) => loc.includes(w) || (loc.length >= 3 && w.startsWith(loc)));
}

export type NameMatch = "high" | "medium" | "low" | "none" | "other";
export const NAME_MATCH_LABELS: Record<NameMatch, string> = {
  high: "Address spells the person's name",
  medium: "Address has the person's first or last name",
  low: "Address shares part of the name",
  none: "Address doesn't show a name",
  other: "Address names someone else",
};

/**
 * How well an address's local part matches the person: "high" for
 * first.last, firstlast, flast, f.last, firstl, last.first, lastf; "medium"
 * for the first or last name alone or both initials with the last name;
 * "low" when one name (3+ letters) appears in it; "other" when it is clearly
 * someone else's first.last or f.last; else "none". Null for team inboxes or without a name.
 * The import's DuckDB macro name_match() works the same way.
 */
export function emailNameMatch(email: string | null | undefined, first: string | null | undefined, last: string | null | undefined): NameMatch | null {
  if (!email) return null;
  const local = email.slice(0, email.lastIndexOf("@")).split("+")[0]!;
  if (isRoleLocal(local)) return null;
  const f = normaliseNamePart(first?.split(" ")[0] ?? "");
  const l = normaliseNamePart(last?.split(" ").at(-1) ?? "");
  if (!f && !l) return null;
  const loc = local.replace(/[^a-z]/g, "");
  if (!loc) return "none";
  // The first name or any of its nicknames: bob.smith@ is Robert Smith.
  const fs = f ? [f, ...nameVariants(f).slice(1)] : [];
  const li = l.slice(0, 1);
  if (l && fs.some((v) => [v + l, l + v, v[0] + l, v + li, l + v[0]].includes(loc))) return "high";
  if (fs.includes(loc) || (l && loc === l)) return "medium";
  if (l && loc.length > 2 && fs.some((v) => loc === v[0] + li + l || loc === v + l.slice(0, 2))) return "medium";
  if (fs.some((v) => v.length >= 3 && loc.includes(v)) || (l.length >= 3 && loc.includes(l))) return "low";
  // first.last or f.last written for someone else: two name-like parts, neither the person's names or initials.
  const m = /^([a-z]+)[._-]([a-z]{2,})$/.exec(local.replace(/\d+$/, ""));
  if (m && f && l) {
    const known = (p: string) => p === l || p === li || l.startsWith(p) || p.startsWith(l) || fs.some((v) => p === v || p === v[0] || v.startsWith(p) || p.startsWith(v));
    if (!known(m[1]!) && !known(m[2]!)) return "other";
  }
  return "none";
}
