// Landing page actions: read the owner's website, make new drafts of climbOS
// landing pages with a change made, ask to publish them (request_page_publish,
// one approval per page), and write a fix brief for the owner's own site.

import { z } from "zod";
import { SECONDS } from "../limits";
import { cleanText, flag, ids, isUuid, line } from "../schemas";
import type { SitePageElements } from "../types";
import { defineAction, outputOf, plural } from "./define";
import { siteBrief } from "./pages-briefs";
import { applyChange, asPuck, puckProblems, quoteName, quoteRole, type PageChange, type PriceItem, type Tier } from "./pages-puck";

export const PAGE_LIMITS = { landing: 5, site: 5, quotes: 3, tiers: 4, prices: 8 } as const;

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

const text = (v: unknown, max: number) => cleanText(v, max);

const tiers = (v: unknown): Tier[] =>
  (Array.isArray(v) ? v : []).slice(0, PAGE_LIMITS.tiers).flatMap((t) => {
    const x = (t ?? {}) as Record<string, unknown>;
    const name = text(x.name, 40);
    const price = text(x.price, 20);
    if (!name || !price) return [];
    return [{ name, price, period: text(x.period, 20), includes: (Array.isArray(x.includes) ? x.includes : []).map((i) => text(i, 120)).filter(Boolean).slice(0, 8) }];
  });

const prices = (v: unknown): PriceItem[] =>
  (Array.isArray(v) ? v : []).slice(0, PAGE_LIMITS.prices).flatMap((t) => {
    const x = (t ?? {}) as Record<string, unknown>;
    const name = text(x.name, 60);
    const price = text(x.price, 30);
    return name && price ? [{ name, price, note: text(x.note, 120) }] : [];
  });

const safeHref = (v: unknown) => {
  const h = text(v, 300);
  return /^#[A-Za-z0-9_-]+$/.test(h) || /^(mailto:|tel:)[^\s<>"]+$/i.test(h) || /^https?:\/\/[^\s<>"]+$/i.test(h) || /^\/[^\s<>"/]*[^\s<>"]*$/.test(h) ? h : "";
};

/** The change a run makes, clamped: owner-entered facts only, never anything the schema can't check. */
export const pageChange = z.unknown().optional().transform((v): PageChange => {
  const c = (v ?? {}) as Record<string, unknown>;
  switch (c.kind) {
    case "tiers": {
      const t = tiers(c.tiers);
      const h = Number(c.highlight);
      return { kind: "tiers", tiers: t, highlight: Number.isInteger(h) && h >= 0 && h < t.length ? h : Math.floor((t.length - 1) / 2), heading: text(c.heading, 80) };
    }
    case "form":
      return { kind: "form", keepName: c.keepName !== false, keepPhone: c.keepPhone === true, keepMessage: c.keepMessage !== false, replyTime: text(c.replyTime, 60) };
    case "price":
      return { kind: "price", items: prices(c.items) };
    case "quotes":
      return {
        kind: "quotes",
        permission: c.permission === true,
        quotes: (Array.isArray(c.quotes) ? c.quotes : []).slice(0, PAGE_LIMITS.quotes).flatMap((x) => {
          const q = (x ?? {}) as Record<string, unknown>;
          return isUuid(q.id) ? [{ id: String(q.id).toLowerCase(), text: "", name: "", role: "" }] : [];
        }),
      };
    default:
      return { kind: "cta", label: text(c.label, 40) || "Get in touch", href: safeHref(c.href) || "#contact", heading: text(c.heading, 80) || "Ready when you are" };
  }
});

/** http(s) addresses, at most `max`, without repeats. */
export const urlList = (max: number) =>
  z.unknown().optional().transform((v) => {
    const out: string[] = [];
    for (const x of Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : []) {
      if (typeof x !== "string" || !x.trim()) continue;
      const s = /^[a-z][a-z0-9+.-]*:/i.test(x.trim()) ? x.trim() : `https://${x.trim()}`;
      try {
        const u = new URL(s);
        if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password) {
          u.hash = "";
          const href = u.toString().slice(0, 500);
          if (!out.includes(href)) out.push(href);
        }
      } catch {
        /* not an address */
      }
      if (out.length >= max) break;
    }
    return out;
  });

const describe = (c: PageChange): string => {
  switch (c.kind) {
    case "cta":
      return `one main button, “${c.label}”`;
    case "tiers":
      return c.tiers.length ? `${c.tiers.length} tiers (${c.tiers.map((t) => t.name).join(", ")})` : "your tiers";
    case "form":
      return "a shorter form";
    case "price":
      return c.items.length ? `starting prices for ${plural(c.items.length, "offering", "offerings")}` : "starting prices";
    case "quotes":
      return c.quotes.length ? plural(c.quotes.length, "customer quote", "customer quotes") : "customer quotes";
  }
};

// ---------------------------------------------------------------------------
// pages.inspect
// ---------------------------------------------------------------------------

export type InspectOutput = { pages: SitePageElements[] };

export const inspect = defineAction({
  key: "pages.inspect",
  title: "Read pages of the owner's website (read-only) for forms, buttons, prices and quotes",
  params: z.object({ urls: urlList(PAGE_LIMITS.site) }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: p.urls.length * 5,
    text: p.urls.length ? `Read ${plural(p.urls.length, "page", "pages")} of your website (nothing there changes)` : "Skip your website: no pages picked",
  }),
  async run(p, ctx) {
    if (!p.urls.length) return { output: { pages: [] }, summary: "No website pages to read." };
    ctx.progress(`reading ${plural(p.urls.length, "page", "pages")}`, 10);
    const pages = await ctx.services.pages.inspect(p.urls);
    const ok = pages.filter((x) => x.ok);
    const forms = ok.reduce((n, x) => n + x.forms.length, 0);
    const buttons = ok.reduce((n, x) => n + x.actions.length, 0);
    const failed = pages.length - ok.length;
    return {
      output: { pages },
      summary: `Read ${plural(ok.length, "page", "pages")}: ${plural(forms, "form", "forms")}, ${plural(buttons, "button", "buttons")}.${failed ? ` Couldn't read ${failed}.` : ""}`,
    };
  },
});

// ---------------------------------------------------------------------------
// pages.edit
// ---------------------------------------------------------------------------

export type EditOutput = { pages: { id: string; title: string; changes: string[] }[] };

export const edit = defineAction({
  key: "pages.edit",
  title: "Make a new draft of climbOS landing pages with a change made (the live page doesn't change)",
  params: z.object({
    pageIds: ids(PAGE_LIMITS.landing),
    change: pageChange,
    /** Preview lines from planning (for the estimate only). */
    preview: z.unknown().optional().transform((v) => (Array.isArray(v) ? v.map((x) => cleanText(x, 160)).filter(Boolean).slice(0, PAGE_LIMITS.landing) : [])),
  }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: p.pageIds.length * SECONDS.write,
    text: p.pageIds.length
      ? `Make new drafts of ${plural(p.pageIds.length, "landing page", "landing pages")} with ${describe(p.change)}${p.preview.length ? `: ${p.preview.join("; ")}` : ""}`
      : "No climbOS landing pages to change",
  }),
  async run(p, ctx) {
    const c: PageChange = { ...p.change };
    if (c.kind === "quotes") {
      if (!c.permission) throw new Error("Confirm you have permission to quote these customers first.");
      // Quote texts always come from Customer insights, never from the plan's params.
      const found = await ctx.services.pages.quotes(c.quotes.map((x) => x.id));
      c.quotes = found.map((f) => ({ id: f.id, text: cleanText(f.text, 400), name: quoteName(f.author), role: quoteRole(f.source) }));
    }
    if (!p.pageIds.length) return { output: { pages: [] }, summary: "No climbOS landing pages to change." };
    const pages = await ctx.services.pages.landing(p.pageIds);
    const done: EditOutput["pages"] = [];
    const skipped: string[] = [];
    for (const [i, page] of pages.entries()) {
      ctx.progress(page.title, ((i + 1) / pages.length) * 100);
      const data = asPuck(page.data);
      if (!data) {
        skipped.push(page.title);
        continue;
      }
      const t = applyChange(data, c);
      if (!t.changed) {
        skipped.push(page.title);
        continue;
      }
      const problems = puckProblems(t.data);
      if (problems.length) throw new Error(`The new draft of “${page.title}” didn't check out: ${problems[0]}`);
      const { draftId } = await ctx.services.pages.saveDraft(page.id, t.data);
      await ctx.record({ kind: "page_draft", ref: draftId, label: `${page.title}: ${describe(c)}`.slice(0, 300), link: `pages/${page.id}/edit` });
      done.push({ id: page.id, title: page.title, changes: t.changes });
    }
    const rest = skipped.length ? ` ${plural(skipped.length, "page needed", "pages needed")} no change.` : "";
    return {
      output: { pages: done },
      summary: done.length ? `Made new drafts of ${plural(done.length, "page", "pages")}: ${done.map((d) => d.title).join(", ")}.${rest}` : `No landing page needed a change.${rest}`,
    };
  },
});

// ---------------------------------------------------------------------------
// pages.publish
// ---------------------------------------------------------------------------

export const publish = defineAction({
  key: "pages.publish",
  title: "Ask to publish the new drafts (one approval per page; nothing goes live until approved)",
  params: z.object({ from: line(40, "edit"), enabled: flag(true) }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: SECONDS.write,
    text: p.enabled ? "Send the new drafts to Approvals, so they go live only when you approve" : "Keep the new drafts unpublished, to publish yourself",
    approval: p.enabled,
  }),
  async run(p, ctx) {
    const { pages } = outputOf<EditOutput>(ctx, p.from);
    if (!pages.length) return { output: { approvals: [] }, summary: "Nothing to publish." };
    if (!p.enabled) return { output: { approvals: [] }, summary: `Kept ${plural(pages.length, "draft", "drafts")} unpublished. Publish ${pages.length === 1 ? "it" : "them"} from Landing pages.` };
    const approvals: string[] = [];
    const blocked: string[] = [];
    for (const page of pages) {
      const r = await ctx.services.pages.requestPublish(page.id);
      if (r.ok) approvals.push(r.approvalId);
      else blocked.push(`${page.title}: ${r.reason}`);
    }
    const parts = [approvals.length ? `Sent ${plural(approvals.length, "page", "pages")} to Approvals.` : "", blocked.length ? `Not sent: ${blocked.join("; ")}` : ""].filter(Boolean);
    return { output: { approvals }, summary: parts.join(" ") };
  },
});

// ---------------------------------------------------------------------------
// pages.site_brief
// ---------------------------------------------------------------------------

export const siteBriefAction = defineAction({
  key: "pages.site_brief",
  title: "Write a fix brief for the owner's own website, per page, with copy and HTML",
  params: z.object({ from: line(40, "inspect"), change: pageChange }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: 1, text: "Write a fix brief for your web person, page by page, with ready-to-paste copy and HTML" }),
  async run(p, ctx) {
    const { pages } = outputOf<InspectOutput>(ctx, p.from);
    const c: PageChange = { ...p.change };
    if (c.kind === "quotes") {
      if (!c.permission) return { output: { briefs: 0 }, summary: "No quotes to place without your permission." };
      const found = await ctx.services.pages.quotes(c.quotes.map((x) => x.id));
      c.quotes = found.map((f) => ({ id: f.id, text: cleanText(f.text, 400), name: quoteName(f.author), role: quoteRole(f.source) }));
    }
    const brief = siteBrief(pages, c);
    if (!brief) return { output: { briefs: 0 }, summary: pages.length ? "Your website pages need no change for this." : "No website pages to brief." };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { briefs: 1 }, summary: `Wrote a fix brief with ${plural(brief.items.length, "change", "changes")} for your website.`, briefs: [brief] };
  },
});

export const pageActions = [inspect, edit, publish, siteBriefAction];
