// The tools a company uses, read from its public DNS records without visiting
// its website: the services its SPF record lets send mail for it (HubSpot,
// Salesforce, Mailchimp, Zendesk, Google Workspace, Microsoft 365, ...), the
// domain-verification TXT records services ask for (google-site-verification,
// facebook-domain-verification, MS=, docusign=, ...), and where its mail is
// hosted (MX). Free, no key: Node's resolver with a short timeout and a retry.
//
// The results join the website's tech (tools.ts detectStack) with the source
// "dns". A change in the set between two readings becomes a tool_change
// signal. Answers are cached for a day (DNS changes slowly).
//
// The mapping table below is maintained by hand. Each entry notes where the
// value comes from: the vendor's own help site and the guide there that gives
// its SPF include, MX host or verification record (values as published on
// 2026-12-01). Add new entries the same way, only for values a vendor
// documents, never guessed from one company's records.

import { Resolver } from "@climbos/platform/dns";
import type { SignalDraft } from "./hiring";
import { bareDomain, cachedLookup, DAY_MS, HOUR_MS, type SourceCache } from "./source-cache";
import type { Tech } from "./types";

/** The signal groups tools.ts uses (kept structural so this file doesn't load the detector's data). */
type ToolGroup = "crm" | "ecommerce" | "booking" | "analytics" | "ads" | "email" | "chat" | "hosting";

export type DnsRule = {
  name: string;
  /** companies.tech category (climbOS's own words, as in tech-rules.ts). */
  category: string;
  /** The signal group, when the tool is one (else it is listed in tech only). */
  group?: ToolGroup;
  /** SPF include/redirect domains (a host equal to or under one of these). */
  spf?: string[];
  /** TXT records on the apex that start with one of these (case-insensitive). */
  txt?: string[];
  /** MX hosts equal to or under one of these. */
  mx?: string[];
  /** Where the value is documented. */
  source: string;
};

export const DNS_RULES: readonly DnsRule[] = [
  // Mail hosting and productivity suites.
  { name: "Google Workspace", category: "Email hosting", spf: ["_spf.google.com"], mx: ["google.com", "googlemail.com"], txt: ["google-gws-recovery-domain-verification="], source: "support.google.com, SPF and MX setup guide" },
  { name: "Microsoft 365", category: "Email hosting", spf: ["spf.protection.outlook.com"], mx: ["mail.protection.outlook.com"], txt: ["MS="], source: "learn.microsoft.com, SPF and MX setup guide" },
  { name: "HEY for Domains", category: "Email hosting", spf: ["_spf.hey.com"], mx: ["app.hey.com"], txt: ["hey-verification:"], source: "hey.com, HEY for Domains setup guide" },
  { name: "Zoho Mail", category: "Email hosting", spf: ["zoho.com", "zoho.eu", "zohomail.com"], mx: ["zoho.com", "zoho.eu"], txt: ["zoho-verification="], source: "www.zoho.com, SPF and MX setup guide" },
  { name: "Proofpoint", category: "Security", spf: ["pphosted.com"], mx: ["pphosted.com", "ppe-hosted.com"], source: "help.proofpoint.com, SPF and MX setup guide" },
  { name: "Mimecast", category: "Security", spf: ["mimecast.com"], mx: ["mimecast.com"], source: "community.mimecast.com, SPF and MX setup guide" },
  { name: "Atlassian", category: "Productivity", spf: ["_spf.atlassian.net"], txt: ["atlassian-domain-verification="], source: "support.atlassian.com, SPF and verification setup" },
  { name: "Slack", category: "Productivity", txt: ["slack-domain-verification="], source: "slack.com, domain verification guide" },
  { name: "Zoom", category: "Video meetings", txt: ["ZOOM_verify_", "zoom-domain-verification="], source: "support.zoom.com, domain verification guide" },
  { name: "Cisco Webex", category: "Video meetings", txt: ["cisco-ci-domain-verification=", "webexdomainverification."], source: "help.webex.com, domain verification guide" },
  { name: "Dropbox", category: "Productivity", txt: ["dropbox-domain-verification="], source: "help.dropbox.com, domain verification guide" },
  { name: "Airtable", category: "Productivity", txt: ["airtable-verification="], source: "support.airtable.com, domain verification guide" },
  { name: "Smartsheet", category: "Productivity", txt: ["smartsheet-site-validation="], source: "help.smartsheet.com, domain verification guide" },
  { name: "Miro", category: "Productivity", txt: ["miro-verification="], source: "help.miro.com, domain verification guide" },
  { name: "Canva", category: "Design", txt: ["canva-site-verification="], source: "www.canva.com, domain verification guide" },
  { name: "Adobe", category: "Design", txt: ["adobe-idp-site-verification="], source: "helpx.adobe.com, domain verification guide" },
  { name: "Adobe Acrobat Sign", category: "E-signature", txt: ["adobe-sign-verification="], source: "helpx.adobe.com, domain verification guide" },
  { name: "DocuSign", category: "E-signature", txt: ["docusign="], source: "support.docusign.com, domain verification guide" },
  { name: "OpenAI", category: "AI", txt: ["openai-domain-verification="], source: "help.openai.com, domain verification guide" },
  { name: "Zapier", category: "Automation", txt: ["zapier-domain-verification-challenge="], source: "help.zapier.com, domain verification guide" },
  { name: "Postman", category: "Developer tools", txt: ["postman-domain-verification="], source: "learning.postman.com, domain verification guide" },
  { name: "1Password", category: "Security", txt: ["1password-site-verification="], source: "support.1password.com, domain verification guide" },
  { name: "LastPass", category: "Security", txt: ["lastpass-verification-code="], source: "support.lastpass.com, domain verification guide" },
  { name: "KnowBe4", category: "Security", txt: ["knowbe4-site-verification="], source: "support.knowbe4.com, domain verification guide" },
  { name: "OneTrust", category: "Cookie consent", txt: ["onetrust-domain-verification="], source: "my.onetrust.com, domain verification guide" },
  { name: "GoTo", category: "Video meetings", txt: ["logmein-verification-code="], source: "support.goto.com, domain verification guide" },
  { name: "Citrix", category: "Productivity", txt: ["citrix-verification-code="], source: "docs.citrix.com, domain verification guide" },
  { name: "Apple Business", category: "Business", txt: ["apple-domain-verification="], source: "support.apple.com, domain verification guide" },
  { name: "Stripe", category: "Payments", txt: ["stripe-verification="], source: "docs.stripe.com, domain verification guide" },
  // Search and ads accounts.
  { name: "Google Search Console", category: "SEO", txt: ["google-site-verification="], source: "support.google.com, domain verification guide" },
  { name: "Bing Webmaster Tools", category: "SEO", txt: ["bing-site-verification="], source: "www.bing.com, domain verification guide" },
  { name: "Yandex Webmaster", category: "SEO", txt: ["yandex-verification:"], source: "yandex.com, domain verification guide" },
  { name: "Ahrefs", category: "SEO", txt: ["ahrefs-site-verification_"], source: "help.ahrefs.com, domain verification guide" },
  { name: "Meta Business", category: "Advertising", txt: ["facebook-domain-verification="], source: "www.facebook.com, domain verification guide" },
  { name: "Pinterest Business", category: "Advertising", txt: ["pinterest-site-verification="], source: "help.pinterest.com, domain verification guide" },
  // CRM and marketing email.
  { name: "HubSpot", category: "CRM", group: "crm", spf: ["hubspotemail.net"], source: "knowledge.hubspot.com, SPF setup guide" },
  { name: "Salesforce", category: "CRM", group: "crm", spf: ["_spf.salesforce.com"], source: "help.salesforce.com, SPF setup guide" },
  { name: "Salesforce Marketing Cloud", category: "Email marketing", group: "email", spf: ["exacttarget.com"], source: "help.salesforce.com, SPF setup guide" },
  { name: "Pardot", category: "Marketing automation", group: "email", spf: ["aspmx.pardot.com"], source: "help.salesforce.com, SPF setup guide" },
  { name: "Marketo", category: "Marketing automation", group: "email", spf: ["mktomail.com"], source: "experienceleague.adobe.com, SPF setup guide" },
  { name: "Mailchimp", category: "Email marketing", group: "email", spf: ["servers.mcsv.net", "mcsv.net"], source: "mailchimp.com, SPF setup guide" },
  { name: "Mailchimp Transactional", category: "Email marketing", group: "email", spf: ["spf.mandrillapp.com"], source: "mailchimp.com, SPF setup guide" },
  { name: "SendGrid", category: "Email marketing", group: "email", spf: ["sendgrid.net"], source: "www.twilio.com, SPF setup guide" },
  { name: "Mailgun", category: "Email marketing", group: "email", spf: ["mailgun.org"], source: "documentation.mailgun.com, SPF setup guide" },
  { name: "Amazon SES", category: "Email marketing", group: "email", spf: ["amazonses.com"], txt: ["amazonses:"], source: "docs.aws.amazon.com, SPF and verification setup" },
  { name: "Postmark", category: "Email marketing", group: "email", spf: ["spf.mtasv.net"], source: "postmarkapp.com, SPF setup guide" },
  { name: "SparkPost", category: "Email marketing", group: "email", spf: ["sparkpostmail.com"], source: "support.sparkpost.com, SPF setup guide" },
  { name: "Constant Contact", category: "Email marketing", group: "email", spf: ["spf.constantcontact.com"], source: "knowledgebase.constantcontact.com, SPF setup guide" },
  { name: "Campaign Monitor", category: "Email marketing", group: "email", spf: ["_spf.createsend.com"], source: "help.campaignmonitor.com, SPF setup guide" },
  { name: "Brevo", category: "Email marketing", group: "email", spf: ["spf.sendinblue.com", "spf.brevo.com"], txt: ["brevo-code:", "sendinblue-code:"], source: "help.brevo.com, SPF and verification setup" },
  { name: "ActiveCampaign", category: "Email marketing", group: "email", spf: ["emsd1.com"], source: "help.activecampaign.com, SPF setup guide" },
  { name: "Keap", category: "Email marketing", group: "email", spf: ["infusionmail.com"], source: "help.keap.com, SPF setup guide" },
  { name: "AWeber", category: "Email marketing", group: "email", spf: ["send.aweber.com"], source: "help.aweber.com, SPF setup guide" },
  { name: "MailerLite", category: "Email marketing", group: "email", spf: ["_spf.mlsend.com"], source: "www.mailerlite.com, SPF setup guide" },
  { name: "Mailjet", category: "Email marketing", group: "email", spf: ["spf.mailjet.com"], source: "documentation.mailjet.com, SPF setup guide" },
  { name: "Zoho Campaigns", category: "Email marketing", group: "email", spf: ["zcsend.net"], source: "help.zoho.com, SPF setup guide" },
  { name: "Twilio", category: "Messaging", txt: ["twilio-domain-verification="], source: "www.twilio.com, domain verification guide" },
  { name: "Segment", category: "Analytics", group: "analytics", txt: ["segment-site-verification="], source: "segment.com, domain verification guide" },
  // Help desks and chat.
  { name: "Zendesk", category: "Helpdesk", spf: ["mail.zendesk.com"], txt: ["zendeskverification="], source: "support.zendesk.com, SPF and verification setup" },
  { name: "Freshdesk", category: "Helpdesk", spf: ["email.freshdesk.com"], source: "support.freshdesk.com, SPF setup guide" },
  { name: "Help Scout", category: "Helpdesk", spf: ["helpscoutemail.com"], source: "docs.helpscout.com, SPF setup guide" },
  { name: "Intercom", category: "Live chat", group: "chat", spf: ["intercom.io"], source: "www.intercom.com, SPF setup guide" },
  // Shops.
  { name: "Shopify", category: "Ecommerce", group: "ecommerce", spf: ["shops.shopify.com"], source: "help.shopify.com, SPF setup guide" },
];

export type DnsTool = { name: string; category: string; group: ToolGroup | null; evidence: string };

export type DnsRecords = { domain: string; txt: string[]; mx: string[] };

export type DnsResolver = {
  resolveTxt: (domain: string) => Promise<string[][]>;
  resolveMx: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
};

/** Node's resolver: 3 s per try, 2 tries. */
export function nodeDnsResolver(timeoutMs = 3_000): DnsResolver {
  const r = new Resolver({ timeout: timeoutMs, tries: 2 });
  return { resolveTxt: (d) => r.resolveTxt(d), resolveMx: (d) => r.resolveMx(d) };
}

const NO_RECORDS = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENONAME"]);

/** A record type the domain doesn't have is an empty answer; anything else (timeout, refused) is an error. */
async function records<T>(fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (NO_RECORDS.has(code)) return [];
    throw new Error(`DNS lookup failed (${code || (e instanceof Error ? e.message.slice(0, 80) : "error")})`);
  }
}

/** The domain's TXT and MX records (TXT chunks joined, as RFC 7208 says for SPF). */
export async function lookupDnsRecords(domain: string, resolver: DnsResolver = nodeDnsResolver()): Promise<DnsRecords> {
  const [txt, mx] = await Promise.all([records(() => resolver.resolveTxt(domain)), records(() => resolver.resolveMx(domain))]);
  return { domain, txt: txt.map((chunks) => chunks.join("")).slice(0, 100), mx: mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange.toLowerCase().replace(/\.$/, "")).slice(0, 20) };
}

/** The domains an SPF record names: include:, redirect= (and exists:, which some services use). */
export function spfDomains(txt: readonly string[]): string[] {
  const out: string[] = [];
  for (const record of txt) {
    if (!/^v=spf1\b/i.test(record.trim())) continue;
    for (const term of record.trim().split(/\s+/)) {
      const m = /^[+~?-]?(?:include:|redirect=|exists:)(.+)$/i.exec(term);
      if (m?.[1]) out.push(m[1].toLowerCase().replace(/\.$/, ""));
    }
  }
  return [...new Set(out)];
}

const under = (host: string, base: string) => host === base || host.endsWith(`.${base}`);

/** The tools a domain's records show, one entry per tool, with the first piece of evidence. */
export function detectDnsTools(rec: Pick<DnsRecords, "txt" | "mx">, rules: readonly DnsRule[] = DNS_RULES): DnsTool[] {
  const spf = spfDomains(rec.txt);
  const out = new Map<string, DnsTool>();
  const add = (r: DnsRule, evidence: string) => {
    if (!out.has(r.name)) out.set(r.name, { name: r.name, category: r.category, group: r.group ?? null, evidence });
  };
  for (const r of rules) {
    const s = r.spf && spf.find((d) => r.spf!.some((base) => under(d, base.toLowerCase())));
    if (s) {
      add(r, `SPF include:${s}`);
      continue;
    }
    // The evidence names the record type, never the token in it.
    const prefix = r.txt?.find((p) => rec.txt.some((record) => record.toLowerCase().startsWith(p.toLowerCase())));
    if (prefix) {
      add(r, `TXT ${prefix.replace(/[=:._]$/, "")}`);
      continue;
    }
    const m = r.mx && rec.mx.find((host) => r.mx!.some((base) => under(host, base.toLowerCase())));
    if (m) add(r, `MX ${m}`);
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type DnsReading = {
  domain: string;
  tools: DnsTool[];
  records: number;
  cached: boolean;
  /** The domain's own host names its MX and SPF records name (mail.acme.com): subdomains for the Infrastructure tab. */
  hosts: string[];
};

/** Host names under the domain that its MX hosts and SPF mechanisms (include:, a:, mx:) name. */
export function dnsHosts(domain: string, rec: Pick<DnsRecords, "txt" | "mx">): string[] {
  const d = domain.toLowerCase();
  const spf = rec.txt.filter((t) => /^v=spf1\b/i.test(t)).flatMap((t) => [...t.matchAll(/\b(?:include|a|mx|exists|redirect)[:=]([a-z0-9._-]+)/gi)].map((m) => m[1]!.toLowerCase()));
  return [...new Set([...rec.mx, ...spf].map((h) => h.replace(/\.$/, "")).filter((h) => h.endsWith(`.${d}`)))].slice(0, 20);
}

/** Reads a domain's tools from DNS, cached for a day (an hour when the lookup failed is not cached at all). */
export async function readDnsTools(domainOrUrl: string, opts: { resolver?: DnsResolver; cache?: SourceCache | null } = {}): Promise<DnsReading> {
  const domain = bareDomain(domainOrUrl);
  if (!domain) throw new Error("No domain to look up.");
  const { value, cached } = await cachedLookup(opts.cache, `dns:v1:${domain}`, DAY_MS, () => lookupDnsRecords(domain, opts.resolver), (v) => (v.txt.length || v.mx.length ? DAY_MS : 6 * HOUR_MS));
  return { domain, tools: detectDnsTools(value), records: value.txt.length + value.mx.length, cached, hosts: dnsHosts(domain, value) };
}

/** companies.tech with the DNS tools in (source "dns"), replacing earlier DNS entries; a tool the site already shows keeps its entry. */
export function mergeDnsTech(tech: readonly Tech[], dns: readonly DnsTool[]): Tech[] {
  const kept = tech.filter((t) => t.source !== "dns");
  const names = new Set(kept.map((t) => t.name.toLowerCase()));
  return [...kept, ...dns.filter((d) => !names.has(d.name.toLowerCase())).map((d) => ({ name: d.name, category: d.category, source: "dns" as const }))];
}

/** The DNS tools stored on companies.tech (source "dns"). */
export const dnsToolNames = (tech: readonly Tech[] | null | undefined) => (tech ?? []).filter((t) => t.source === "dns").map((t) => t.name);

export type DnsState = { tools: string[]; at: string };

/**
 * Signals for tools that appeared in or left the DNS records since the last
 * reading. The first reading is a baseline. A reading with no records at all
 * (a broken lookup, a parked domain) never says a tool stopped.
 */
export function dnsToolSignals(prev: readonly string[] | null, reading: Pick<DnsReading, "tools" | "records">, opts: { at: string; domain: string }): SignalDraft[] {
  if (!prev) return [];
  const day = opts.at.slice(0, 10);
  const before = new Set(prev.map((n) => n.toLowerCase()));
  const now = new Set(reading.tools.map((t) => t.name.toLowerCase()));
  const out: SignalDraft[] = [];
  for (const t of reading.tools) {
    if (before.has(t.name.toLowerCase())) continue;
    out.push({
      kind: "tool_change",
      title: `Started using ${t.name} (found in their DNS records)`,
      reason: `Started using ${t.name} (${t.category})`,
      detail: { tool: t.name, category: t.category, change: "started", evidence: t.evidence, domain: opts.domain },
      strength: t.group === "crm" || t.group === "email" || t.group === "ecommerce" ? 0.65 : 0.5,
      eventAt: opts.at,
      source: "dns",
      sourceUrl: null,
      dedupeKey: `dns:start:${t.name.toLowerCase()}:${day}`,
    });
  }
  if (reading.records > 0) {
    for (const name of prev) {
      if (now.has(name.toLowerCase())) continue;
      out.push({
        kind: "tool_change",
        title: `Stopped using ${name} (gone from their DNS records)`,
        reason: `Stopped using ${name}`,
        detail: { tool: name, change: "stopped", domain: opts.domain },
        strength: 0.45,
        eventAt: opts.at,
        source: "dns",
        sourceUrl: null,
        dedupeKey: `dns:stop:${name.toLowerCase()}:${day}`,
      });
    }
  }
  return out;
}

/** "HubSpot, Mailchimp and Google Workspace" for notes. */
export function describeDnsTools(tools: readonly DnsTool[]): string {
  if (!tools.length) return "No tools found in their DNS records.";
  const names = tools.map((t) => t.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]!;
  return `Their DNS records show ${list}.`;
}
