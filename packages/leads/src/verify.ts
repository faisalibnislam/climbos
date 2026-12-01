// Free email checks: syntax, throwaway domains, role addresses and whether
// the domain takes mail at all (MX lookup through an injected resolver).
//
// These never talk to a mail server, so they can't prove a mailbox exists.
// The best they can say is "invalid" or "risky"; anything else is
// "unknown" until Reacher (self-hosted, on a machine allowed to open SMTP
// connections, never from Vercel) or a paid lookup confirms it.

import { resolveMx as nodeResolveMx } from "@climbos/platform/dns";
import { DISPOSABLE_DOMAINS } from "./disposable-domains";
import { classifyEmail } from "./emails";

export type EmailStatus = "valid" | "risky" | "invalid" | "unknown";

/** Same words as contacts.email_status in the database. */
export type DbEmailStatus = "valid" | "risky" | "invalid" | "unverified";

export const toDbStatus = (s: EmailStatus): DbEmailStatus => (s === "unknown" ? "unverified" : s);

export type MxRecord = { exchange: string; priority: number };
export type MxResolver = (domain: string) => Promise<MxRecord[]>;

export const nodeMxResolver: MxResolver = (domain) => nodeResolveMx(domain);

export type EmailCheck = {
  email: string;
  status: EmailStatus;
  reason: string;
  checks: {
    syntax: boolean;
    disposable: boolean;
    role: boolean;
    /** null: the lookup failed for another reason, so we don't know. */
    mx: boolean | null;
    mxHosts: string[];
  };
};

const LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** Practical address syntax (RFC 5321 limits, no quoted local parts or IP literals). */
export function isValidEmailSyntax(raw: string): boolean {
  const email = raw.trim();
  if (email.length > 254) return false;
  const at = email.lastIndexOf("@");
  if (at < 1 || at !== email.indexOf("@")) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_RE.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => !LABEL_RE.test(l))) return false;
  return /^[a-z]{2,24}$/i.test(labels[labels.length - 1]!) || /^xn--[a-z0-9-]+$/i.test(labels[labels.length - 1]!);
}

export function isDisposableDomain(domain: string, list: ReadonlySet<string> = DISPOSABLE_DOMAINS): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  if (list.has(d)) return true;
  // Subdomains of a throwaway service are throwaway too.
  const parts = d.split(".");
  for (let i = 1; i < parts.length - 1; i++) if (list.has(parts.slice(i).join("."))) return true;
  return false;
}

/** Role addresses (info@, sales@) reach a team, not a person. */
export function isRoleAddress(email: string): boolean {
  return classifyEmail(email) === "generic";
}

const NO_DOMAIN_CODES = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN", "ENONAME"]);

type MxOptions = { resolveMx?: MxResolver; mxCache?: Map<string, Promise<MxRecord[] | null | false>> };

/** A domain's MX records: false when the domain doesn't exist, null when the lookup failed. Cached per domain. */
async function lookupMx(domain: string, opts: MxOptions): Promise<MxRecord[] | null | false> {
  const resolver = opts.resolveMx ?? nodeMxResolver;
  let pending = opts.mxCache?.get(domain);
  if (!pending) {
    pending = (async () => {
      try {
        return await resolver(domain);
      } catch (e) {
        const code = (e as { code?: string })?.code;
        return code && NO_DOMAIN_CODES.has(code) ? false : null;
      }
    })();
    opts.mxCache?.set(domain, pending);
  }
  return pending;
}

/** true: takes mail; false: doesn't (no domain, no MX, or a null MX); null: couldn't tell. */
async function takesMail(domain: string, opts: MxOptions): Promise<boolean | null> {
  const records = await lookupMx(domain, opts);
  if (records === null) return null;
  return records !== false && records.some((r) => r.exchange && r.exchange !== ".");
}

/** Second-level labels of country domains ("co.uk", "com.au"): never a company's own domain. */
const SECOND_LEVEL = new Set(["co", "com", "ac", "gov", "edu", "org", "net", "ltd", "plc", "sch", "nhs", "gob", "or", "ne", "go", "gv", "mil"]);

/** "sps.nyu.edu" -> ["nyu.edu"]; "shop.acme.co.uk" -> ["acme.co.uk"]; "acme.com" -> []. */
export function parentDomains(domain: string): string[] {
  let labels = domain.toLowerCase().replace(/^www\./, "").replace(/\.$/, "").split(".").filter(Boolean);
  const out: string[] = [];
  while (labels.length > 2) {
    labels = labels.slice(1);
    if (labels.length === 2 && SECOND_LEVEL.has(labels[0]!) && labels[1]!.length === 2) break;
    out.push(labels.join("."));
  }
  return out;
}

/**
 * The domain a company's people get email at. Usually its website's; when
 * that takes no mail (a school's or a division's site, "sps.nyu.edu"), the
 * nearest parent domain that does ("nyu.edu").
 */
export async function mailDomainFor(domain: string, opts: MxOptions = {}): Promise<string> {
  const own = domain.toLowerCase().replace(/^www\./, "");
  if ((await takesMail(own, opts)) !== false) return own;
  for (const parent of parentDomains(own)) if (await takesMail(parent, opts)) return parent;
  return own;
}

export async function checkEmail(
  raw: string,
  opts: { resolveMx?: MxResolver; disposableDomains?: ReadonlySet<string>; mxCache?: Map<string, Promise<MxRecord[] | null | false>> } = {},
): Promise<EmailCheck> {
  const email = raw.trim().toLowerCase();
  const checks: EmailCheck["checks"] = { syntax: false, disposable: false, role: false, mx: null, mxHosts: [] };
  if (!isValidEmailSyntax(email)) return { email, status: "invalid", reason: "Not a valid email address.", checks };
  checks.syntax = true;
  const domain = email.slice(email.indexOf("@") + 1);
  checks.disposable = isDisposableDomain(domain, opts.disposableDomains);
  checks.role = isRoleAddress(email);

  const records = await lookupMx(domain, opts);
  if (records === false) checks.mx = false;
  else if (records) {
    // RFC 7505 "null MX" (a single "." record) means the domain takes no mail.
    const hosts = records.filter((r) => r.exchange && r.exchange !== ".").sort((a, b) => a.priority - b.priority);
    checks.mx = hosts.length > 0;
    checks.mxHosts = hosts.map((r) => r.exchange.toLowerCase().replace(/\.$/, ""));
  }

  if (checks.mx === false) return { email, status: "invalid", reason: "The domain doesn't accept email.", checks };
  if (checks.disposable) return { email, status: "risky", reason: "A throwaway email service.", checks };
  if (checks.role) return { email, status: "risky", reason: "A shared team address, not a person.", checks };
  if (checks.mx === null) return { email, status: "unknown", reason: "Couldn't look up the domain's mail servers.", checks };
  return { email, status: "unknown", reason: "The domain takes email; the mailbox itself isn't checked yet.", checks };
}
