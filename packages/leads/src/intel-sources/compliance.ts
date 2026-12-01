// Compliance and competitor signals from a company's own website
// (docs/intelligence-plan.md step 2): certifications it states (ISO 27001,
// SOC 2, ISO 9001, Cyber Essentials, PCI DSS...), whether it publishes a
// security.txt (RFC 9116), the cookie consent tool on its pages, and the
// workspace's competitors named or linked on its site.
//
// Only what the site itself says, with the page it says it on: a stated
// certification is "observed", not verified with the certifying body. Pages
// are read within robots.txt, at most four per company a week (home, up to
// two trust or security pages it links, and /.well-known/security.txt).

import type { SignalDraft } from "../hiring";
import { BlockedUrlError, safeFetch, type FetchLike } from "../http";
import { extractPage } from "../extract";
import { detectTech } from "../tech";
import { isHtml, loadRobots, sameSite } from "../website";

export type Certification = { name: string; evidence: string; url: string };

const CERTS: [string, RegExp][] = [
  ["ISO 27001", /\bISO(?:\/IEC)?[\s-]?27001\b/i],
  ["ISO 27701", /\bISO(?:\/IEC)?[\s-]?27701\b/i],
  ["ISO 27017", /\bISO(?:\/IEC)?[\s-]?27017\b/i],
  ["ISO 27018", /\bISO(?:\/IEC)?[\s-]?27018\b/i],
  ["ISO 22301", /\bISO[\s-]?22301\b/i],
  ["ISO 9001", /\bISO[\s-]?9001\b/i],
  ["ISO 14001", /\bISO[\s-]?14001\b/i],
  ["ISO 45001", /\bISO[\s-]?45001\b/i],
  ["ISO 13485", /\bISO[\s-]?13485\b/i],
  ["SOC 2", /\bSOC[\s-]?2\b/i],
  ["SOC 1", /\bSOC[\s-]?1\b/i],
  ["Cyber Essentials Plus", /\bCyber Essentials Plus\b/i],
  ["Cyber Essentials", /\bCyber Essentials\b(?!\s+Plus)/i],
  ["PCI DSS", /\bPCI[\s-]?DSS\b/i],
  ["HIPAA", /\bHIPAA[\s-](?:compliant|compliance|certified)\b/i],
  ["HITRUST", /\bHITRUST\b/i],
  ["FedRAMP", /\bFedRAMP\b/i],
  ["CSA STAR", /\bCSA STAR\b/i],
  ["TISAX", /\bTISAX\b/i],
  ["B Corp", /\bCertified B Corp(?:oration)?\b|\bB Corp(?:oration)? certified\b/i],
];

/** Certifications a page's visible text states, each with the words around it. */
export function detectCertifications(text: string, url: string): Certification[] {
  const out: Certification[] = [];
  const flat = text.replace(/\s+/g, " ");
  for (const [name, re] of CERTS) {
    const m = re.exec(flat);
    if (!m) continue;
    // "Cyber Essentials" inside "Cyber Essentials Plus" is the same claim.
    if (name === "Cyber Essentials" && out.some((c) => c.name === "Cyber Essentials Plus")) continue;
    const from = Math.max(0, m.index - 60);
    out.push({ name, evidence: flat.slice(from, m.index + m[0].length + 60).trim().slice(0, 200), url });
  }
  return out;
}

/** security.txt (RFC 9116): a plain-text file with at least one Contact field. */
export function isSecurityTxt(body: string, contentType: string | undefined): boolean {
  if (contentType && !/text\/plain/i.test(contentType)) return false;
  return /^\s*Contact:\s*\S+/im.test(body) && !/<html|<!doctype/i.test(body.slice(0, 500));
}

/** Competitors (by domain) the page links to or names in its text. */
export function competitorMentions(text: string, links: readonly { href: string }[], competitors: readonly { domain: string; name: string }[], ownDomain: string): { domain: string; how: "link" | "name"; evidence: string }[] {
  const out: { domain: string; how: "link" | "name"; evidence: string }[] = [];
  const flat = text.replace(/\s+/g, " ");
  for (const c of competitors) {
    // A competitor from the business profile may be a name only (no site): it's found by name.
    if (c.domain && (c.domain === ownDomain || ownDomain.endsWith(`.${c.domain}`))) continue;
    const id = c.domain || c.name;
    const link = !c.domain ? undefined : links.find((l) => {
      try {
        const h = new URL(l.href).hostname.toLowerCase().replace(/^www\./, "");
        return h === c.domain || h.endsWith(`.${c.domain}`);
      } catch {
        return false;
      }
    });
    if (link) {
      out.push({ domain: id, how: "link", evidence: link.href.slice(0, 300) });
      continue;
    }
    // A name of five or more letters, as a whole word, written with a capital (a brand, not an ordinary word).
    if (c.name.length < 5) continue;
    const m = new RegExp(`(^|[^\\p{L}\\p{N}])(${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[^\\p{L}\\p{N}])`, "iu").exec(flat);
    if (m && /^\p{Lu}/u.test(m[2]!)) out.push({ domain: id, how: "name", evidence: flat.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60).trim().slice(0, 200) });
  }
  return out;
}

export type ComplianceReading = {
  certifications: Certification[];
  securityTxt: string | null;
  consentTools: string[];
  competitors: { domain: string; how: "link" | "name"; evidence: string; url: string }[];
  pagesRead: number;
};

export type ComplianceState = { certs: string[]; security_txt: boolean; consent: string[]; competitors: string[]; at: string };

const TRUST_LINK = /(^|\/)(security|trust|trust-center|compliance|certifications?|privacy-and-security|gdpr|accreditations?|quality)(\/|$|\.)/i;

/**
 * Reads the company's home page, up to two security or trust pages it links
 * and /.well-known/security.txt, within robots.txt and a second apart.
 */
export async function readCompliance(website: string, competitors: readonly { domain: string; name: string }[], deps: { fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {}): Promise<ComplianceReading> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const start = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
  const out: ComplianceReading = { certifications: [], securityTxt: null, consentTools: [], competitors: [], pagesRead: 0 };
  const robots = await loadRobots(start.origin, deps.fetch, timeoutMs);
  const gap = Math.max(1_000, robots.crawlDelayMs);
  const own = start.hostname.toLowerCase().replace(/^www\./, "");
  const read = async (url: string) => {
    if (!robots.isAllowed(url)) return null;
    try {
      const res = await safeFetch(url, { fetch: deps.fetch, timeoutMs, maxBytes: 1_500_000 });
      out.pagesRead += 1;
      return res;
    } catch (e) {
      if (e instanceof BlockedUrlError) throw e;
      return null;
    }
  };
  const home = await read(start.href);
  if (!home || home.status >= 400 || !isHtml(home.headers, home.body) || !sameSite(new URL(home.url), start)) return out;
  const homeUrl = new URL(home.url);
  const page = extractPage(home.body, homeUrl.href, null);
  const text = (h: string) => h.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&");
  const certs = new Map<string, Certification>();
  for (const c of detectCertifications(text(home.body), homeUrl.href)) certs.set(c.name, c);
  out.consentTools = detectTech(home.body, home.headers).filter((t) => t.category === "Cookie consent").map((t) => t.name);
  for (const m of competitorMentions(text(home.body), page.links, competitors, own)) out.competitors.push({ ...m, url: homeUrl.href });
  const trust = [...new Set(page.links.map((l) => l.href.replace(/#.*$/, "")).filter((h) => {
    try {
      const u = new URL(h);
      return sameSite(u, homeUrl) && TRUST_LINK.test(u.pathname) && u.href !== homeUrl.href;
    } catch {
      return false;
    }
  }))].slice(0, 2);
  for (const url of trust) {
    await sleep(gap);
    const res = await read(url);
    if (!res || res.status >= 400 || !isHtml(res.headers, res.body)) continue;
    for (const c of detectCertifications(text(res.body), res.url)) if (!certs.has(c.name)) certs.set(c.name, c);
  }
  out.certifications = [...certs.values()];
  await sleep(gap);
  const sec = await read(`${homeUrl.origin}/.well-known/security.txt`);
  if (sec && sec.status === 200 && isSecurityTxt(sec.body, sec.headers["content-type"])) out.securityTxt = sec.url;
  return out;
}

/**
 * Signals for what is new since the last reading. On the first reading each
 * stated certification and competitor is recorded once as an observed fact
 * (weaker); later, a newly stated certification, a new security.txt, a
 * consent tool appearing and a newly named competitor are stronger.
 */
export function complianceSignals(r: ComplianceReading, prev: ComplianceState | null, opts: { at: string }): { signals: SignalDraft[]; state: ComplianceState } {
  const first = !prev;
  const signals: SignalDraft[] = [];
  const day = opts.at.slice(0, 10);
  for (const c of r.certifications) {
    if (prev?.certs.includes(c.name)) continue;
    signals.push({
      kind: "compliance",
      title: first ? `States ${c.name} on their site` : `Now states ${c.name} on their site`,
      reason: first ? `States ${c.name}` : `New: ${c.name}`,
      detail: { certification: c.name, evidence: c.evidence, verification: "observed", change: first ? "listed" : "added" },
      strength: first ? 0.3 : 0.55,
      eventAt: opts.at,
      source: "website",
      sourceUrl: c.url,
      dedupeKey: `cert:${c.name.toLowerCase()}`,
    });
  }
  if (r.securityTxt && prev && !prev.security_txt)
    signals.push({ kind: "compliance", title: "Published a security.txt (vulnerability disclosure contact)", reason: "Published a security.txt", detail: { change: "added", verification: "observed" }, strength: 0.4, eventAt: opts.at, source: "website", sourceUrl: r.securityTxt, dedupeKey: `security_txt:${day}` });
  for (const t of r.consentTools) {
    if (!prev || prev.consent.includes(t)) continue;
    signals.push({ kind: "compliance", title: `Added a cookie consent tool: ${t}`, reason: `Added cookie consent (${t})`, detail: { tool: t, change: "added", verification: "observed" }, strength: 0.4, eventAt: opts.at, source: "website", sourceUrl: null, dedupeKey: `consent:${t.toLowerCase()}:${day}` });
  }
  for (const c of r.competitors) {
    if (prev?.competitors.includes(c.domain)) continue;
    signals.push({
      kind: "competitor",
      title: `${c.how === "link" ? "Links to" : "Names"} your competitor ${c.domain} on their site`,
      reason: `Mentions competitor ${c.domain}`,
      detail: { competitor: c.domain, how: c.how, evidence: c.evidence, verification: "observed" },
      strength: first ? 0.45 : 0.6,
      eventAt: opts.at,
      source: "website",
      sourceUrl: c.url,
      dedupeKey: `competitor:${c.domain}`,
    });
  }
  return {
    signals,
    state: { certs: r.certifications.map((c) => c.name), security_txt: !!r.securityTxt, consent: r.consentTools, competitors: [...new Set([...(prev?.competitors ?? []), ...r.competitors.map((c) => c.domain)])].slice(0, 20), at: opts.at },
  };
}

/** A competitor's product in the company's detected stack (company_tools / companies.tech). */
export function competitorToolSignals(tools: readonly { name: string; vendor?: string | null }[], competitors: readonly { domain: string; name: string }[], opts: { at: string }): SignalDraft[] {
  const out: SignalDraft[] = [];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const c of competitors) {
    const key = norm(c.name);
    if (key.length < 4) continue;
    const t = tools.find((x) => norm(x.name).startsWith(key) || (x.vendor && norm(x.vendor).startsWith(key)));
    if (!t) continue;
    const id = c.domain || c.name;
    out.push({ kind: "competitor", title: `Uses ${t.name}, from your competitor ${id}`, reason: `Uses competitor's ${t.name}`, detail: { competitor: id, tool: t.name, how: "stack", verification: "observed" }, strength: 0.65, eventAt: opts.at, source: "website", sourceUrl: null, dedupeKey: `competitor_tool:${id}:${norm(t.name)}` });
  }
  return out;
}

export const describeCompliance = (r: ComplianceReading) =>
  [
    r.certifications.length ? `States ${r.certifications.map((c) => c.name).join(", ")}.` : "No certifications stated on the pages read.",
    r.securityTxt ? "Publishes a security.txt." : "",
    r.consentTools.length ? `Cookie consent: ${r.consentTools.join(", ")}.` : "",
    r.competitors.length ? `Names or links ${r.competitors.length} of your competitors.` : "",
  ].filter(Boolean).join(" ");
