// Site actions (growth plan): use or run a website audit, list broken links
// with replacements, check contact details, fix climbOS landing pages, build
// LocalBusiness structured data, find the slowest page on phones, and write
// page titles. climbOS can't edit the owner's own website, so every change
// there comes back as a fix brief; climbOS landing pages are changed as
// drafts, and anything live waits for the owner's approval.

import { z } from "zod";
import { count, flag, line, phrases, prose, url } from "../schemas";
import { contactIssues, contactSnippet, siteContacts, type ContactIssue, type Official, type SiteContacts } from "../site/contact";
import { BUSINESS_TYPES, jsonLdScript, localBusinessJsonLd, openingHours, typeLabel, validateLocalBusiness } from "../site/jsonld";
import { landingLinks, replaceLinks } from "../site/landing";
import { byPage, escapeHtml, linkChanges, shortUrl, statusText, suggestReplacement, type CheckedLink } from "../site/links";
import { bytes, seconds, speedBrief } from "../site/speed";
import { counted, templateTitles, TITLE_MAX } from "../site/titles";
import { ISSUE_ITEMS_MAX, ISSUE_PAGES_MAX, issueItems, taskItems } from "../site/issues";
import type { ActionContext, FixBrief, PlanFacts, SiteAudit, SitePage, SpeedReport, TitleInput } from "../types";
import { defineAction, mapLimit, outputOf, plural } from "./define";

/** Credits per AI-written title and description (ai_feature_cost('playbook_titles')). */
export const TITLE_CREDITS = 1;
/** Rough seconds for one PageSpeed run (Google runs a full Lighthouse pass). */
const SPEED_SECONDS = 40;

const DAY = 86_400_000;
export const ageDays = (iso: string, now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY));
const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const hostOf = (u: string | null | undefined) => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : "your website";
  } catch {
    return "your website";
  }
};

/** The latest audit's numbers, for preview lines. */
function auditLine(facts: PlanFacts): string {
  const a = facts.audit;
  if (!a) return "";
  const n = (code: string) => a.issues.find((i) => i.code === code)?.count ?? 0;
  const broken = n("broken-internal-link");
  return `${plural(a.pagesCrawled, "page", "pages")}, ${plural(broken, "broken link", "broken links")}`;
}

// ---------------------------------------------------------------------------
// site.audit
// ---------------------------------------------------------------------------

export type AuditOutput = { auditId: string; finishedAt: string; url: string; fresh: boolean; pages: number };

const needsDetails = (a: SiteAudit) => a.issues.some((i) => i.code === "broken-internal-link" && !i.links?.length);

export const audit = defineAction({
  key: "site.audit",
  title: "Use the latest website audit, or run a fresh one and wait for it",
  params: z.object({ maxAgeDays: count(0, 90, 7), fresh: flag(false) }),
  estimate: (p, { facts, now }) => {
    const a = facts.audit;
    const reuse = !p.fresh && a && ageDays(a.finishedAt, now ?? new Date()) <= p.maxAgeDays;
    if (reuse) return { credits: 0, aiCredits: 0, seconds: 1, text: `Use your website audit from ${dayText(a.finishedAt)} (${auditLine(facts)})` };
    return { credits: 0, aiCredits: 0, seconds: 120, text: `Run a fresh website audit of ${hostOf(facts.profile.website ?? a?.url)} (about 2 minutes)` };
  },
  async run(p, ctx) {
    const latest = await ctx.services.site.latestAudit();
    const now = ctx.now();
    if (latest && !p.fresh && ageDays(latest.finishedAt, now) <= p.maxAgeDays && !needsDetails(latest)) {
      return { output: out(latest, false), summary: `Used your website audit from ${dayText(latest.finishedAt)} (${plural(latest.pages.length, "page", "pages")}).` };
    }
    ctx.progress("starting the audit", 2);
    const fresh = await ctx.services.site.runAudit((detail, percent) => ctx.progress(detail, percent));
    return { output: out(fresh, true), summary: `Audited ${hostOf(fresh.url)}: read ${plural(fresh.pages.length, "page", "pages")}.` };
  },
});

const out = (a: SiteAudit, fresh: boolean): AuditOutput => ({ auditId: a.id, finishedAt: a.finishedAt, url: a.url, fresh, pages: a.pages.length });

/** The audit an earlier step used (the newest one; a newer audit than the step's is fine). */
async function auditOf(ctx: ActionContext, from: string): Promise<SiteAudit> {
  outputOf<AuditOutput>(ctx, from);
  const a = await ctx.services.site.latestAudit();
  if (!a) throw new Error("The website audit isn't there any more. Run this again.");
  return a;
}

// ---------------------------------------------------------------------------
// site.broken_links
// ---------------------------------------------------------------------------

export type BrokenOutput = { broken: CheckedLink[]; pages: number; changes: { fixed: number; still: number; added: number } | null };

export const brokenLinks = defineAction({
  key: "site.broken_links",
  title: "List each broken link with its page, text, status and a working page to point it to",
  params: z.object({ from: line(40, "audit"), playbook: line(80, "") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 2, text: "List every broken link with its page, its text and a working page to point it to" }),
  async run(p, ctx) {
    const a = await auditOf(ctx, p.from);
    const links = a.issues.find((i) => i.code === "broken-internal-link")?.links ?? [];
    const broken: CheckedLink[] = links.slice(0, 100).map((l) => ({ ...l, suggestion: suggestReplacement(l, a.pages) }));
    const last = p.playbook ? await ctx.services.site.lastRun(p.playbook) : null;
    const before = (last?.outputs[stepIdOf(last.outputs, "broken")] as BrokenOutput | undefined)?.broken;
    const changes = before ? linkChanges(before, broken) : null;
    const pages = new Set(broken.map((b) => b.from)).size;
    const found = broken.length
      ? `Found ${plural(broken.length, "broken link", "broken links")} on ${plural(pages, "page", "pages")}; ${broken.filter((b) => b.suggestion).length} with a suggested replacement.`
      : "Found no broken links.";
    const since = changes ? ` Since the last check: ${changes.fixed} fixed, ${changes.still} still broken, ${changes.added} new.` : "";
    return { output: { broken, pages, changes }, summary: found + since };
  },
});

/** An earlier run's step output by the shape it holds (step ids are stable within a recipe). */
function stepIdOf(outputs: Record<string, unknown>, prefer: string): string {
  if (prefer in outputs) return prefer;
  return Object.keys(outputs).find((k) => Array.isArray((outputs[k] as { broken?: unknown })?.broken)) ?? prefer;
}

// ---------------------------------------------------------------------------
// site.contact_check
// ---------------------------------------------------------------------------

export type ContactOutput = { official: Official; issues: ContactIssue[]; found: Pick<SiteContacts, "checked" | "contactPage"> & { phones: number; emails: number; addresses: number } };

const officialParams = {
  name: line(120, ""),
  phone: line(40, ""),
  email: line(120, ""),
  address: prose(300, ""),
};

/** The owner's phone number: given, or confirmed from what the site shows (the run pauses once to ask). */
function phoneFor(ctx: ActionContext, given: string, found: SiteContacts): string | null {
  if (given) return given;
  if (!found.phones.length) return null;
  const options = found.phones.slice(0, 5).map((p) => ({ value: p.value, label: p.value, detail: `On ${plural(p.pages.length, "page", "pages")}` }));
  const answer = ctx.ask<string>({
    key: "phone",
    kind: "choice",
    label: "Which is your main phone number?",
    help: "Your site shows more than one number, or none is in your Business profile. climbOS checks every page against the one you pick.",
    options: [...options, { value: "none", label: "None of these" }],
    required: true,
    value: options[0]!.value,
  });
  return typeof answer === "string" && answer !== "none" ? answer.slice(0, 40) : null;
}

export const contactCheck = defineAction({
  key: "site.contact_check",
  title: "Check that every page shows the same name, address, phone and email as the business profile",
  params: z.object(officialParams),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 1, text: "Check every page shows your phone, email and address, and that they match your business profile" }),
  async run(p, ctx) {
    const a = await auditOf(ctx, "audit");
    const business = await ctx.services.site.business();
    const found = siteContacts(a.pages);
    const official: Official = {
      name: p.name || business.name,
      phone: phoneFor(ctx, p.phone, found),
      email: p.email || null,
      address: p.address || business.address,
    };
    const issues = contactIssues(found, official);
    const missingPhone = issues.find((i) => i.kind === "missing_phone");
    const mismatches = issues.filter((i) => i.kind === "other_phone" || i.kind === "other_email" || i.kind === "address_mismatch" || i.kind === "name_mismatch").length;
    const summary = `Checked ${plural(found.checked.length, "page", "pages")}: ${missingPhone ? `${plural(missingPhone.pages.length, "page shows", "pages show")} no phone number` : "every page shows a phone number"}, ${plural(mismatches, "detail doesn't", "details don't")} match your business profile.`;
    return {
      output: { official, issues, found: { checked: found.checked, contactPage: found.contactPage, phones: found.phones.length, emails: found.emails.length, addresses: found.addresses.length } },
      summary,
    };
  },
});

// ---------------------------------------------------------------------------
// site.fix_landing_links
// ---------------------------------------------------------------------------

export type LandingFixOutput = { pages: number; fixed: number; approvals: number; unresolved: { page: string; title: string; link: string; status: number }[] };

export const fixLandingLinks = defineAction({
  key: "site.fix_landing_links",
  title: "Fix broken links on climbOS landing pages as drafts; publishing waits for approval",
  params: z.object({ from: line(40, "audit"), enabled: flag(true) }),
  estimate: (p) =>
    p.enabled
      ? { credits: 0, aiCredits: 0, seconds: 10, text: "Check the links on your climbOS landing pages and fix broken ones as drafts; live pages wait for your approval", approval: true }
      : { credits: 0, aiCredits: 0, seconds: 0, text: "Leave your climbOS landing pages as they are" },
  async run(p, ctx) {
    if (!p.enabled) return { output: { pages: 0, fixed: 0, approvals: 0, unresolved: [] }, summary: "Left your climbOS landing pages as they are." };
    const a = await auditOf(ctx, p.from);
    const pages = await ctx.services.site.landingPages();
    if (!pages.length) return { output: { pages: 0, fixed: 0, approvals: 0, unresolved: [] }, summary: "You have no climbOS landing pages to check." };
    const crawled = new Map<string, SitePage>();
    for (const pg of a.pages) {
      crawled.set(pg.url, pg);
      crawled.set(pg.finalUrl, pg);
    }
    const all = [...new Set(pages.flatMap((pg) => landingLinks(pg.data).map((l) => l.value)))].slice(0, 60);
    const unknown = all.filter((u) => !crawled.has(u));
    ctx.progress(`checking ${plural(all.length, "link", "links")}`, 20);
    const checked = unknown.length ? await ctx.services.site.checkLinks(unknown) : {};
    const status = (u: string) => crawled.get(u)?.status ?? checked[u] ?? 200;
    let fixed = 0;
    let approvals = 0;
    const unresolved: LandingFixOutput["unresolved"] = [];
    for (const pg of pages) {
      const broken = [...new Set(landingLinks(pg.data).map((l) => l.value))].filter((u) => {
        const s = status(u);
        return s === 0 || s >= 400;
      });
      if (!broken.length) continue;
      const swap = new Map<string, string>();
      for (const u of broken) {
        const onSite = hostOf(u) === hostOf(a.url);
        const suggestion = onSite ? suggestReplacement({ to: u, text: null }, a.pages) : null;
        if (suggestion) swap.set(u, suggestion);
        else unresolved.push({ page: pg.publicUrl, title: pg.title, link: u, status: status(u) });
      }
      if (!swap.size) continue;
      const next = replaceLinks(pg.data, swap);
      await ctx.services.site.updateLandingPage(pg.id, { data: next.data }, pg.updatedAt);
      await ctx.record({ kind: "page_edit", ref: pg.id, label: `Fixed ${plural(swap.size, "link", "links")} on “${pg.title}”`, link: `pages/${pg.id}/edit` });
      fixed += swap.size;
      if (pg.status === "published") {
        await ctx.services.site.requestPublish(pg.id);
        approvals += 1;
      }
    }
    const summary = fixed
      ? `Fixed ${plural(fixed, "broken link", "broken links")} on your climbOS landing pages${approvals ? `; ${plural(approvals, "live page waits", "live pages wait")} for your approval to publish` : " (drafts, not live yet)"}.${unresolved.length ? ` ${plural(unresolved.length, "link needs", "links need")} you to pick a new address.` : ""}`
      : unresolved.length
        ? `${plural(unresolved.length, "link", "links")} on your climbOS landing pages ${unresolved.length === 1 ? "is" : "are"} broken with no clear replacement; they're in the fix brief.`
        : `Checked ${plural(all.length, "link", "links")} on ${plural(pages.length, "landing page", "landing pages")}: none are broken.`;
    return { output: { pages: pages.length, fixed, approvals, unresolved }, summary };
  },
});

// ---------------------------------------------------------------------------
// site.links_brief: one brief, grouped by page
// ---------------------------------------------------------------------------

type BriefItem = FixBrief["items"][number];

/** Fix brief items for contact issues. */
export function contactItems(issues: readonly ContactIssue[], official: Official, origin: string): (BriefItem & { page: string })[] {
  const out: (BriefItem & { page: string })[] = [];
  const pagesText = (pages: string[]) => (pages.length > 4 ? `${pages.slice(0, 4).map((u) => shortUrl(u, origin)).join(", ")} and ${pages.length - 4} more` : pages.map((u) => shortUrl(u, origin)).join(", "));
  for (const i of issues) {
    switch (i.kind) {
      case "missing_phone":
        out.push({
          page: i.all ? "every page" : i.pages[0]!,
          what: official.phone ? `Show your phone number (${official.phone}) in the header or footer` : "Add your phone number to the header or footer",
          where: i.all ? "The header or footer of every page" : `${pagesText(i.pages)} (${plural(i.pages.length, "page", "pages")} without it)`,
          why: "People ready to call look at the top or bottom of the page. A tap-to-call link works on phones.",
          ...(official.phone ? { language: "html", snippet: `<a href="tel:${official.phone.replace(/[^\d+]/g, "")}">${escapeHtml(official.phone)}</a>` } : {}),
        });
        break;
      case "other_phone":
        out.push({ page: i.pages[0]!, what: `Replace ${i.value} with ${official.phone}`, where: pagesText(i.pages), why: "Different numbers on different pages confuse customers, and search engines trust consistent details more." });
        break;
      case "other_email":
        out.push({ page: i.pages[0]!, what: `Check ${i.value}: should it be ${official.email}?`, where: pagesText(i.pages), why: "Every page should send people to the inbox you read." });
        break;
      case "missing_email":
        out.push({ page: i.pages[0]!, what: `Add your email (${official.email})`, where: shortUrl(i.pages[0]!, origin), why: "Some people would rather write than call.", language: "html", snippet: `<a href="mailto:${escapeHtml(official.email ?? "")}">${escapeHtml(official.email ?? "")}</a>` });
        break;
      case "missing_address":
        out.push({
          page: i.pages[0]!,
          what: "Mark up your address so search engines can read it",
          where: `${shortUrl(i.pages[0]!, origin)} and the footer`,
          why: "climbOS found no address in an <address> tag or structured data on any page. If it's there as plain text, wrapping it like this helps search engines match it to your listings.",
          language: "html",
          snippet: contactSnippet(official),
        });
        break;
      case "address_mismatch":
        out.push({ page: i.pages[0]!, what: `Change the address “${i.value}” to “${official.address}”`, where: pagesText(i.pages), why: "The address should match your Business profile and your map listings exactly." });
        break;
      case "name_mismatch":
        out.push({ page: i.pages[0]!, what: `Use your business name “${official.name}” instead of “${i.value}” in the page's structured data`, where: pagesText(i.pages), why: "Search engines match your name, address and phone across the web; small differences split them." });
        break;
    }
  }
  return out;
}

export const linksBrief = defineAction({
  key: "site.links_brief",
  title: "Write one fix brief for broken links and contact details, grouped by page",
  params: z.object({ links: line(40, "broken"), contact: line(40, "contact"), landing: line(40, "landing") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 1, text: "Write a fix brief for your web person, grouped by page, with the exact changes" }),
  async run(p, ctx) {
    const links = outputOf<BrokenOutput>(ctx, p.links);
    const contact = outputOf<ContactOutput>(ctx, p.contact);
    const landing = p.landing in ctx.outputs ? (ctx.outputs[p.landing] as LandingFixOutput) : null;
    const site = (await ctx.services.site.latestAudit())?.url ?? "";
    const items: (BriefItem & { page: string })[] = [];
    for (const [page, list] of byPage(links.broken)) {
      for (const l of list) {
        items.push({
          page,
          what: l.suggestion ? `Point the link “${l.text ?? shortUrl(l.to, site)}” to ${shortUrl(l.suggestion, site)}` : `Remove the link “${l.text ?? shortUrl(l.to, site)}”, or point it to a page that exists`,
          where: shortUrl(page, site),
          why: `It goes to ${shortUrl(l.to, site)}, which ${statusText(l.status)}.`,
          ...(l.suggestion ? { language: "html", snippet: `<a href="${escapeHtml(shortUrl(l.suggestion, site))}">${escapeHtml(l.text ?? "Link text")}</a>` } : {}),
        });
      }
    }
    items.push(...contactItems(contact.issues, contact.official, site));
    for (const u of landing?.unresolved ?? []) {
      items.push({ page: u.page, what: `Change the broken link ${u.link} on your landing page “${u.title}”`, where: `climbOS > Pages > ${u.title}`, why: `It ${statusText(u.status)}, and climbOS found no page to point it to.` });
    }
    if (!items.length) return { output: { items: 0 }, summary: "Nothing to fix: no broken links, and your contact details are consistent." };
    // Group by page: pages in the order they first appear, site-wide items last.
    const order = [...new Set(items.map((i) => i.page))].sort((a, b) => (a === "every page" ? 1 : b === "every page" ? -1 : 0));
    const grouped = order.flatMap((pg) => items.filter((i) => i.page === pg)).map(({ page: _page, ...rest }) => rest);
    const pages = order.length;
    const brief: FixBrief = {
      title: "Fix broken links and contact details",
      summary: `${plural(grouped.length, "change", "changes")} on ${plural(pages, "page", "pages")}, grouped by page. Each one stops a ready customer hitting a dead end or the wrong number.`,
      items: grouped.slice(0, 30),
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { items: grouped.length }, summary: `Wrote a fix brief with ${plural(grouped.length, "change", "changes")} on ${plural(pages, "page", "pages")}.`, briefs: [brief] };
  },
});

// ---------------------------------------------------------------------------
// site.local_schema (local-search-basics)
// ---------------------------------------------------------------------------

export const localSchema = defineAction({
  key: "site.local_schema",
  title: "LocalBusiness structured data, titles for the home and contact pages, a consistency check and a Google Business Profile checklist",
  params: z.object({
    ...officialParams,
    type: line(40, "LocalBusiness"),
    street: line(160, ""),
    locality: line(80, ""),
    region: line(80, ""),
    postcode: line(20, ""),
    country: line(2, ""),
    website: url(),
    hours: prose(200, ""),
    areas: phrases(5, 80),
  }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 2, text: "Write your LocalBusiness structured data, titles for your home and contact pages, a name-address-phone check and a Google Business Profile checklist" }),
  async run(p, ctx) {
    const a = await auditOf(ctx, "audit");
    const business = await ctx.services.site.business();
    const found = siteContacts(a.pages);
    const name = p.name || business.name;
    const phone = phoneFor(ctx, p.phone, found);
    const hours = openingHours(p.hours);
    const type = (BUSINESS_TYPES as readonly string[]).includes(p.type) ? p.type : "LocalBusiness";
    const site = p.website ?? business.website ?? a.url;
    const address = { streetAddress: p.street, addressLocality: p.locality, addressRegion: p.region, postalCode: p.postcode, addressCountry: p.country.toUpperCase() };
    const data = localBusinessJsonLd({ type, name, url: site, phone, email: p.email || null, address, hours: hours.hours, areaServed: p.areas });
    const problems = validateLocalBusiness(data);
    if (problems.length) throw new Error(`The structured data isn't complete: ${problems.join("; ")}. Add the missing details and run this again.`);
    const official: Official = { name, phone, email: p.email || null, address: [p.street, p.locality, p.region, p.postcode].filter(Boolean).join(", ") };

    const home = a.pages.find((pg) => { try { return new URL(pg.url).pathname === "/"; } catch { return false; } }) ?? a.pages[0];
    const contactUrl = found.contactPage;
    const contactPage = contactUrl ? a.pages.find((pg) => pg.url === contactUrl) : undefined;
    const alreadyHas = home?.contact?.schemaTypes.filter((t) => t !== "Organization") ?? [];
    const items: BriefItem[] = [
      {
        what: alreadyHas.length ? `Replace the ${alreadyHas.join(", ")} structured data with this` : "Add this structured data to your home page",
        where: `The <head> of ${home ? shortUrl(home.url) : "your home page"}`,
        why: "It tells search engines your business type, address, phone and hours in a form they read reliably, which helps you appear in local results and on maps.",
        language: "html",
        snippet: jsonLdScript(data),
      },
    ];
    const titleInput = (pg: SitePage | undefined, topic: string | null): TitleInput => ({
      url: pg?.url ?? site,
      current: { title: pg?.title ?? null, description: pg?.metaDescription ?? null, h1: topic ?? pg?.h1[0] ?? null },
      queries: [],
      business: { ...business, name, locations: p.locality ? [p.locality] : business.locations },
    });
    const homeNew = templateTitles(titleInput(home, null));
    items.push({
      what: "Use a title and description that say what you do and where",
      where: home ? shortUrl(home.url) : "Your home page",
      why: "This is what people read in search results before they choose who to click.",
      language: "html",
      snippet: [counted("Title before", home?.title ?? null), counted("Title after", homeNew.title), counted("Description before", home?.metaDescription ?? null), counted("Description after", homeNew.description), "", `<title>${escapeHtml(homeNew.title)}</title>`, `<meta name="description" content="${escapeHtml(homeNew.description)}">`].join("\n"),
    });
    const contactTitle = `Contact ${name}${p.locality ? ` in ${p.locality}` : ""}`.slice(0, TITLE_MAX);
    const contactDesc = `Call ${name}${phone ? ` on ${phone}` : ""}${official.address ? `, or visit us at ${official.address}` : ""}. Find our opening hours and how to get in touch.`.slice(0, 160);
    items.push({
      what: contactPage ? "Give your contact page its own title and description" : "Add a contact page with your address, phone and opening hours",
      where: contactPage ? shortUrl(contactPage.url) : "A new page, linked from the menu and footer",
      why: "People searching for your phone number or directions land here.",
      language: "html",
      snippet: [contactPage ? counted("Title before", contactPage.title) : "", counted("Title after", contactTitle), counted("Description after", contactDesc), "", `<title>${escapeHtml(contactTitle)}</title>`, `<meta name="description" content="${escapeHtml(contactDesc)}">`, contactPage ? "" : `\n${contactSnippet(official)}`].filter((x) => x !== "").join("\n"),
    });
    const nap = contactItems(contactIssues(found, official), official, a.url).map(({ page: _p, ...rest }) => rest);
    items.push(...nap);
    if (hours.unread.length) items.push({ what: `Add your opening hours to the structured data by hand: ${hours.unread.join("; ")}`, where: "The openingHours line above", why: "climbOS couldn't read these hours; write them like Mo-Fr 09:00-17:00." });

    const gbp: FixBrief = {
      kind: "report",
      title: "Google Business Profile: check these by hand",
      summary: "climbOS can't read or change your Google Business Profile: Google offers no connection for it here. Open business.google.com and make each of these match exactly.",
      items: [
        { what: `Business name: ${name}`, where: "Business information > Name", why: "Use your real name only, with no extra keywords, so it matches your site." },
        { what: `Address: ${official.address || "add your address"}`, where: "Business information > Location", why: "Matching addresses on your site and listings help Google trust both." },
        { what: `Phone: ${phone ?? "add your main number"}`, where: "Business information > Contact", why: "The same number as your website." },
        { what: `Website: ${site}`, where: "Business information > Contact", why: "Send people to your own site." },
        { what: `Category: ${typeLabel(type)}`, where: "Business information > Category", why: "The primary category decides which searches you show up for." },
        { what: hours.hours.length ? `Opening hours: ${hours.hours.join("; ")}` : "Opening hours: add them", where: "Business information > Hours", why: "Missing hours make people pick someone else." },
        { what: "Add at least five recent photos and reply to every review", where: "Photos and Reviews", why: "Active profiles get more calls and direction requests." },
      ],
    };
    const brief: FixBrief = { title: "Local search basics for your website", summary: `Structured data, titles and ${plural(nap.length, "consistency fix", "consistency fixes")}, ready to paste.`, items: items.slice(0, 20) };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return {
      output: { jsonLd: data, napIssues: nap.length },
      summary: `Wrote valid ${typeLabel(type)} structured data, titles for your home and contact pages, ${plural(nap.length, "consistency fix", "consistency fixes")} and a Google Business Profile checklist.`,
      briefs: [brief, gbp],
    };
  },
});

// ---------------------------------------------------------------------------
// site.speed_check and site.speed_brief (fix-slowest-mobile-page)
// ---------------------------------------------------------------------------

export type SpeedOutput = {
  measured: { url: string; performance: number | null; lcpMs: number | null }[];
  failed: number;
  report: SpeedReport;
  previous: { url: string; performance: number | null; lcpMs: number | null } | null;
};

/** Pages worth measuring: the home page, then the slowest to answer and those in the sitemap. */
export function speedCandidates(pages: readonly SitePage[], siteUrl: string, max: number): string[] {
  const ok = pages.filter((p) => p.status >= 200 && p.status < 300 && !p.noindex && p.wordCount > 0);
  const home = ok.find((p) => { try { return new URL(p.finalUrl).pathname === "/"; } catch { return false; } })?.finalUrl ?? siteUrl;
  const rest = ok.filter((p) => p.finalUrl !== home).sort((a, b) => Number(!!b.inSitemap) - Number(!!a.inSitemap) || b.responseMs - a.responseMs).map((p) => p.finalUrl);
  return [...new Set([home, ...rest])].slice(0, max);
}

/** Slowest first: the lowest score, then the latest main content. */
const slower = (a: { performance: number | null; lcpMs: number | null }, b: { performance: number | null; lcpMs: number | null }) =>
  (a.performance ?? 101) - (b.performance ?? 101) || (b.lcpMs ?? 0) - (a.lcpMs ?? 0);

export const speedCheck = defineAction({
  key: "site.speed_check",
  title: "Measure pages on phones with PageSpeed Insights and find the slowest",
  params: z.object({ from: line(40, "audit"), candidates: count(1, 8, 5), pageUrl: url(), playbook: line(80, ""), repeat: flag(false) }),
  estimate: (p) => {
    const n = p.pageUrl || p.repeat ? 1 : p.candidates;
    return { credits: 0, aiCredits: 0, seconds: Math.ceil(n / 2) * SPEED_SECONDS, text: p.pageUrl ? `Measure ${shortUrl(p.pageUrl)} on phones with PageSpeed Insights` : p.repeat ? "Measure the same page on phones again" : `Measure up to ${plural(n, "page", "pages")} on phones with PageSpeed Insights and pick the slowest` };
  },
  async run(p, ctx) {
    const a = await auditOf(ctx, p.from);
    const last = p.playbook ? await ctx.services.site.lastRun(p.playbook) : null;
    const before = (last?.outputs.speed as SpeedOutput | undefined) ?? null;
    const previous = before ? { url: before.report.url, performance: before.report.performance, lcpMs: before.report.lcpMs } : null;
    const urls = p.pageUrl ? [p.pageUrl] : p.repeat && previous ? [previous.url] : speedCandidates(a.pages, a.url, p.candidates);
    let done = 0;
    const reports = await mapLimit(urls, 2, async (u) => {
      try {
        return await ctx.services.site.pageSpeed(u);
      } catch {
        return null;
      } finally {
        ctx.progress(`measured ${++done} of ${urls.length}`, (done / urls.length) * 100);
      }
    });
    const ok = reports.filter((r): r is SpeedReport => !!r);
    if (!ok.length) throw new Error("PageSpeed Insights didn't answer for any page. Google limits how often it runs; try again in a few minutes.");
    const report = [...ok].sort(slower)[0]!;
    const measured = ok.map((r) => ({ url: r.url, performance: r.performance, lcpMs: r.lcpMs }));
    const sameAsBefore = previous && previous.url === report.url ? previous : null;
    const change = sameAsBefore ? ` Last time: ${sameAsBefore.performance ?? "no score"} and ${seconds(sameAsBefore.lcpMs)}.` : "";
    const summary = ok.length > 1
      ? `Measured ${plural(ok.length, "page", "pages")}; the slowest on phones is ${shortUrl(report.url)}: ${report.performance ?? "no score"} of 100, main content after ${seconds(report.lcpMs)}.${change}`
      : `${shortUrl(report.url)} scores ${report.performance ?? "no score"} of 100 on phones, main content after ${seconds(report.lcpMs)}.${change}`;
    return { output: { measured, failed: reports.length - ok.length, report, previous: sameAsBefore }, summary };
  },
});

export const speedFixBrief = defineAction({
  key: "site.speed_brief",
  title: "Turn PageSpeed findings into a prioritised fix brief with exact files, sizes and code",
  params: z.object({ from: line(40, "speed") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 1, text: "Write a fix brief in order of time saved: images with exact files and sizes, blocking files, fonts and outside scripts" }),
  async run(p, ctx) {
    const { report, previous } = outputOf<SpeedOutput>(ctx, p.from);
    const brief = speedBrief(report, previous);
    if (!brief.items.length) return { output: { items: 0 }, summary: `PageSpeed found nothing big to fix on ${shortUrl(report.url)}.` };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    const top = report.findings[0];
    return {
      output: { items: brief.items.length },
      summary: `Wrote a fix brief with ${plural(brief.items.length, "change", "changes")}${top?.savingsMs ? `; the first saves about ${seconds(top.savingsMs)}` : top?.savingsBytes ? `; the first saves about ${bytes(top.savingsBytes)}` : ""}.`,
      briefs: [brief],
    };
  },
});

// ---------------------------------------------------------------------------
// site.write_titles and site.landing_titles (rewrite-titles-for-searchers)
// ---------------------------------------------------------------------------

/** A page to retitle, with the searches that showed it (from measure.page_queries). */
export type TitleTarget = Omit<TitleInput, "business">;
export type TargetsOutput = { targets: TitleTarget[]; source: "search_console" | "crawl"; notice: string | null };

export type Rewrite = { url: string; before: { title: string | null; description: string | null }; after: { title: string; description: string }; ai: boolean; queries: string[] };

/** A new title and description: AI when it passes the checks, else the plain version. Stops asking AI once credits run out. */
async function retitle(ctx: ActionContext, input: TitleInput, state: { aiOff: boolean; failed: number }) {
  if (!state.aiOff) {
    const r = await ctx.services.site.writeTitles(input);
    if (r.ok) return { title: r.title, description: r.description, ai: true };
    state.failed += 1;
    if (r.credits) state.aiOff = true;
  }
  return { ...templateTitles(input), ai: false };
}

const rewriteSnippet = (r: Rewrite) =>
  [counted("Title before", r.before.title), counted("Title after", r.after.title), counted("Description before", r.before.description), counted("Description after", r.after.description), "", `<title>${escapeHtml(r.after.title)}</title>`, `<meta name="description" content="${escapeHtml(r.after.description)}">`].join("\n");

export const writeTitles = defineAction({
  key: "site.write_titles",
  title: "Write a new title and description for each page with AI, from the searches that show it",
  params: z.object({ from: line(40, "queries"), max: count(1, 20, 10) }),
  estimate: (p) => ({ credits: p.max * TITLE_CREDITS, aiCredits: p.max * TITLE_CREDITS, seconds: Math.ceil(p.max / 3) * 8, text: `Write a new title (50 to 60 characters) and description for up to ${plural(p.max, "page", "pages")} with AI` }),
  async run(p, ctx) {
    const { targets, source, notice } = outputOf<TargetsOutput>(ctx, p.from);
    if (!targets.length) return { output: { rewrites: [] }, summary: "No pages to retitle." };
    const business = await ctx.services.site.business();
    const state = { aiOff: false, failed: 0 };
    let done = 0;
    const rewrites: Rewrite[] = await mapLimit(targets.slice(0, p.max), 3, async (t) => {
      const after = await retitle(ctx, { ...t, business }, state);
      ctx.progress(`wrote ${++done} of ${Math.min(p.max, targets.length)}`, (done / Math.min(p.max, targets.length)) * 100);
      return { url: t.url, before: { title: t.current.title, description: t.current.description }, after: { title: after.title, description: after.description }, ai: after.ai, queries: t.queries.slice(0, 3).map((q) => q.query) };
    });
    const site = targets[0]?.url ?? "";
    const brief: FixBrief = {
      title: "New page titles and descriptions",
      summary: `${plural(rewrites.length, "page", "pages")} with a title that names what searchers look for${source === "search_console" ? ", from your Search Console searches of the last 28 days" : ""}. Paste each into the page's SEO settings.${notice ? ` ${notice}` : ""}`,
      items: rewrites.map((r) => ({
        what: `New title: ${r.after.title}`,
        where: shortUrl(r.url, site),
        why: r.queries.length ? `People find this page searching for ${r.queries.map((q) => `“${q}”`).join(", ")}.` : "Written from the page's heading and your business profile.",
        language: "html",
        snippet: rewriteSnippet(r),
      })),
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    const ai = rewrites.filter((r) => r.ai).length;
    return {
      output: { rewrites },
      summary: `Wrote new titles and descriptions for ${plural(rewrites.length, "page", "pages")}${ai < rewrites.length ? ` (${ai} with AI, ${rewrites.length - ai} from a plain pattern because AI ${state.aiOff ? "ran out of reserved credits" : "didn't pass climbOS's checks or isn't set up"})` : " with AI"}.`,
      briefs: [brief],
    };
  },
});

/** The first heading-like text in a Puck document, for a landing page's topic. */
function landingHeading(data: unknown): string | null {
  const content = (data as { content?: { props?: Record<string, unknown> }[] } | null)?.content;
  for (const block of Array.isArray(content) ? content : []) {
    const h = block?.props?.heading ?? block?.props?.title;
    if (typeof h === "string" && h.trim()) return h.trim().slice(0, 120);
  }
  return null;
}

export const landingTitles = defineAction({
  key: "site.landing_titles",
  title: "Retitle climbOS landing pages as drafts; live pages wait for approval",
  params: z.object({ max: count(0, 10, 5), enabled: flag(true) }),
  estimate: (p) =>
    p.enabled && p.max
      ? { credits: p.max * TITLE_CREDITS, aiCredits: p.max * TITLE_CREDITS, seconds: p.max * 4, text: `Retitle up to ${plural(p.max, "climbOS landing page", "climbOS landing pages")} as drafts; live pages wait for your approval`, approval: true }
      : { credits: 0, aiCredits: 0, seconds: 0, text: "Leave your climbOS landing pages' titles as they are" },
  async run(p, ctx) {
    if (!p.enabled || !p.max) return { output: { pages: 0, approvals: 0 }, summary: "Left your climbOS landing pages' titles as they are." };
    const pages = (await ctx.services.site.landingPages()).slice(0, p.max);
    if (!pages.length) return { output: { pages: 0, approvals: 0 }, summary: "You have no climbOS landing pages to retitle." };
    const business = await ctx.services.site.business();
    const state = { aiOff: false, failed: 0 };
    let approvals = 0;
    for (const pg of pages) {
      const after = await retitle(ctx, { url: pg.publicUrl, current: { title: pg.seoTitle ?? pg.title, description: pg.seoDescription, h1: landingHeading(pg.data) }, queries: [], business }, state);
      await ctx.services.site.updateLandingPage(pg.id, { seoTitle: after.title.slice(0, 70), seoDescription: after.description.slice(0, 200) }, pg.updatedAt);
      await ctx.record({ kind: "page_edit", ref: pg.id, label: `New title for “${pg.title}”: ${after.title}`, link: `pages/${pg.id}/edit` });
      if (pg.status === "published") {
        await ctx.services.site.requestPublish(pg.id);
        approvals += 1;
      }
    }
    return {
      output: { pages: pages.length, approvals },
      summary: `Retitled ${plural(pages.length, "landing page", "landing pages")}${approvals ? `; ${plural(approvals, "live page waits", "live pages wait")} for your approval to publish` : " (drafts, not live yet)"}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// site.issues_brief (fix-what-the-site-check-found)
// ---------------------------------------------------------------------------

export type IssuesBriefOutput = { items: number; pages: number; open: string[]; fixed: string[] };

export const issuesBrief = defineAction({
  key: "site.issues_brief",
  title: "Write a fix brief for what the website check found, page by page, with the exact change and a snippet where one helps",
  params: z.object({ from: line(40, "audit"), title: line(120, ""), codes: phrases(12, 60), pages: phrases(60, 300), tasks: phrases(6, 200) }),
  estimate: (p, { facts }) => {
    const issues = (facts.audit?.issues ?? []).filter((i) => p.codes.includes(i.code));
    const pages = issues.reduce((n, i) => n + Math.min(i.pages, ISSUE_PAGES_MAX), 0);
    const text = pages
      ? `Write a fix brief for your web person: ${plural(issues.length, "problem", "problems")} on up to ${plural(pages, "page", "pages")}, each with the exact change`
      : "Write a fix brief for your web person, page by page, with the exact change for each problem";
    return { credits: 0, aiCredits: 0, seconds: 1, text };
  },
  async run(p, ctx) {
    const a = await auditOf(ctx, p.from);
    const title = p.title || "Fix what the website check found";
    const found = p.codes.length ? issueItems(a, p.codes, p.pages) : { items: taskItems(p.tasks, title), open: [], fixed: [] };
    const pages = new Set(found.items.map((i) => i.page)).size;
    const gone = found.fixed.length ? ` ${plural(found.fixed.length, "problem", "problems")} from the plan ${found.fixed.length === 1 ? "is" : "are"} no longer found.` : "";
    if (!found.items.length) {
      return { output: { items: 0, pages: 0, open: found.open, fixed: found.fixed }, summary: "Nothing to fix: the latest website check no longer finds these problems." };
    }
    const brief: FixBrief = {
      title,
      summary: `${plural(found.items.length, "change", "changes")} on ${plural(pages, "page", "pages")}, grouped by page, each with the exact change for your web person.`,
      items: found.items.slice(0, ISSUE_ITEMS_MAX).map(({ page: _page, ...rest }) => rest),
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: title });
    return {
      output: { items: found.items.length, pages, open: found.open, fixed: found.fixed },
      summary: `Wrote a fix brief with ${plural(found.items.length, "change", "changes")} on ${plural(pages, "page", "pages")}.${gone}`,
      briefs: [brief],
    };
  },
});

export const siteActions = [audit, brokenLinks, contactCheck, fixLandingLinks, linksBrief, localSchema, speedCheck, speedFixBrief, writeTitles, landingTitles, issuesBrief];
