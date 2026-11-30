// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// What a visitor is asked to do on one page: its forms (and their fields),
// the buttons and links that ask for an action, the prices written on it and
// how many quotes or reviews it shows. Used by the "Make it happen" pages
// playbooks to write exact fix briefs for the owner's own site.
//
// The page is read with the audit's guarded request path (SSRF policy on
// every hop, redirects followed by hand, a size cap) and htmlparser2's
// streaming tokenizer, like page-analyzer.ts. Read-only: nothing is sent.

import { Parser } from "htmlparser2";
import { DEFAULT_USER_AGENT, fetchManual, REQUEST_TIMEOUT_MS, type Fetcher } from "./http";
import { MAX_HTML_BYTES, readTextUpTo } from "./html-response";
import { pinnedFetch } from "./pinned-fetch";
import { createDnsHostCheck, isCrawlableUrl, isPublicAddress } from "./url-policy";

export type FormField = { name: string; label: string; type: string; required: boolean };
export type PageForm = { fields: FormField[]; submit: string | null };

export type PageElements = {
  url: string;
  ok: boolean;
  problem?: string;
  title: string | null;
  h1: string | null;
  forms: PageForm[];
  actions: { text: string; href: string | null }[];
  prices: string[];
  quotes: number;
};

const SKIP_TYPES = new Set(["hidden", "submit", "button", "image", "reset"]);
const ACTION_WORDS = /^(book|buy|shop|order|get|start|try|call|contact|request|schedule|reserve|join|sign up|subscribe|enquire|inquire|apply|claim|download|talk|chat|see (our )?(prices|plans)|view (prices|plans)|add to (cart|basket)|check availability|make an? (appointment|booking))\b/i;
const BUTTONISH = /\b(btn|button|cta)\b/i;
const QUOTEISH = /\b(testimonial|review|quote)s?\b/i;
const PRICES = /(?:\b(?:from|starting at)\s+)?(?:[$£€¥₹]\s?\d{1,3}(?:[,.\s]\d{3})*(?:\.\d{1,2})?|\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s?(?:USD|GBP|EUR|AUD|CAD)\b)/gi;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Extracts forms, calls to action, prices and quotes from a page's HTML. */
export function extractPageElements(html: string, url: string): PageElements {
  let title = "";
  let inTitle = false;
  let h1: string | null = null;
  let h1Text: string | null = null;
  let skip = 0; // inside script/style/noscript/template
  let chrome = 0; // inside nav/footer
  let quotes = 0;
  const text: string[] = [];
  const forms: PageForm[] = [];
  let form: PageForm | null = null;
  const labelsFor = new Map<string, string>();
  const fieldIds: { field: FormField; id: string }[] = [];
  const labels: { for: string | null; text: string; fields: FormField[] }[] = [];
  let link: { href: string | null; text: string; buttonish: boolean } | null = null;
  let button: { text: string; type: string; inForm: boolean } | null = null;
  const actions: { text: string; href: string | null }[] = [];

  const addText = (t: string) => {
    if (skip) return;
    if (inTitle) title += t;
    if (h1Text !== null) h1Text += t;
    if (link) link.text += t;
    if (button) button.text += t;
    for (const l of labels) l.text += t;
    text.push(t);
  };
  const addField = (attrs: Record<string, string>, tag: string) => {
    if (!form) return null;
    const type = (attrs.type ?? (tag === "textarea" ? "textarea" : tag === "select" ? "select" : "text")).toLowerCase();
    if (tag === "input" && SKIP_TYPES.has(type)) {
      if (type === "submit" && attrs.value && !form.submit) form.submit = squash(attrs.value).slice(0, 60);
      return null;
    }
    const field: FormField = { name: (attrs.name ?? attrs.id ?? "").slice(0, 80), label: squash(attrs["aria-label"] ?? attrs.placeholder ?? "").slice(0, 80), type, required: "required" in attrs || attrs["aria-required"] === "true" };
    form.fields.push(field);
    if (attrs.id) fieldIds.push({ field, id: attrs.id });
    labels.at(-1)?.fields.push(field);
    return field;
  };

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === "script" || name === "style" || name === "noscript" || name === "template") skip++;
        if (name === "nav" || name === "footer") chrome++;
        if (name === "title") inTitle = true;
        if (name === "h1" && h1 === null) h1Text = "";
        if (name === "blockquote" || QUOTEISH.test(attrs.class ?? "")) quotes++;
        if (name === "form") form = { fields: [], submit: null };
        if (name === "label") labels.push({ for: attrs.for ?? null, text: "", fields: [] });
        if (name === "input" || name === "textarea") addField(attrs, name);
        if (name === "select") addField(attrs, name);
        if (name === "a" && !chrome) link = { href: attrs.href ?? null, text: "", buttonish: BUTTONISH.test(`${attrs.class ?? ""} ${attrs.id ?? ""}`) || attrs.role === "button" };
        if (name === "button") button = { text: "", type: (attrs.type ?? "submit").toLowerCase(), inForm: !!form };
      },
      ontext: addText,
      onclosetag(name) {
        if (name === "script" || name === "style" || name === "noscript" || name === "template") skip = Math.max(0, skip - 1);
        if (name === "nav" || name === "footer") chrome = Math.max(0, chrome - 1);
        if (name === "title") inTitle = false;
        if (name === "h1" && h1Text !== null) {
          h1 = squash(h1Text).slice(0, 200) || null;
          h1Text = null;
        }
        if (name === "label") {
          const l = labels.pop();
          if (l) {
            const t = squash(l.text).replace(/\s*\*$/, "").slice(0, 80);
            if (l.for) labelsFor.set(l.for, t);
            for (const f of l.fields) if (t) f.label = t;
          }
        }
        if (name === "a" && link) {
          const t = squash(link.text).slice(0, 60);
          if (t && (link.buttonish || ACTION_WORDS.test(t))) actions.push({ text: t, href: link.href });
          link = null;
        }
        if (name === "button" && button) {
          const t = squash(button.text).slice(0, 60);
          if (t) {
            if (button.inForm && form && button.type === "submit" && !form.submit) form.submit = t;
            else if (!button.inForm && !chrome) actions.push({ text: t, href: null });
          }
          button = null;
        }
        if (name === "form" && form) {
          forms.push(form);
          form = null;
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  for (const { field, id } of fieldIds) if (labelsFor.has(id) && labelsFor.get(id)) field.label = labelsFor.get(id)!;

  const seen = new Set<string>();
  const uniq = actions.filter((a) => {
    const k = a.text.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const prices = [...new Set((squash(text.join(" ")).match(PRICES) ?? []).map((p) => squash(p)))].slice(0, 10);
  return { url, ok: true, title: squash(title).slice(0, 200) || null, h1, forms: forms.slice(0, 5), actions: uniq.slice(0, 20), prices, quotes: Math.min(quotes, 50) };
}

export type ReadPageOptions = { fetch?: typeof fetch; dnsCheck?: boolean; timeoutMs?: number; userAgent?: string };

/** Reads one public page and extracts its elements; never throws (ok: false with the reason). */
export async function readPageElements(url: string, opts: ReadPageOptions = {}): Promise<PageElements> {
  const fail = (problem: string): PageElements => ({ url, ok: false, problem, title: null, h1: null, forms: [], actions: [], prices: [], quotes: 0 });
  if (!isCrawlableUrl(url)) return fail("that address can't be read");
  const dnsCheck = opts.dnsCheck ?? opts.fetch === undefined;
  const fetcher: Fetcher = {
    fetchImpl: opts.fetch ?? pinnedFetch(isPublicAddress),
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
    hostCheck: dnsCheck ? createDnsHostCheck() : null,
    deadline: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  };
  try {
    const out = await fetchManual(fetcher, url);
    if (out.refused) return fail("it points to a private address");
    if (!out.response) return fail(out.error ? "it didn't answer in time" : "it didn't answer");
    if (out.response.status >= 400) return fail(`it answered with error ${out.response.status}`);
    const type = out.response.headers.get("content-type") ?? "";
    if (type && !/html/i.test(type)) return fail("it isn't a web page");
    const html = await readTextUpTo(out.response, MAX_HTML_BYTES);
    return extractPageElements(html, out.hops.at(-1) ?? url);
  } catch (e) {
    return fail(e instanceof Error && /abort|timeout/i.test(e.message) ? "it didn't answer in time" : "it couldn't be read");
  }
}
