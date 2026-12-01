// Website intent signals: what an identified visitor's day on the team's own
// site means, and how strong it is. Safe in the browser.
//
// Bands follow the owner's spec: a demo, quote or contact request is Very
// High; pricing, comparisons and repeated evaluation are High; case studies,
// docs and webinars are Medium; general content is Low; a single generic
// visit is Very Low. Each workspace may move a signal to another band or turn
// it off (intent_settings.site_bands, Owner and Admins). Careers pages give no
// signal: job seekers aren't buyers.
//
// Keep SITE_SIGNALS in step with public.site_signal_names() in
// supabase/migrations/20261203100000_site_intent.sql.

import type { Band } from "../intel/bands";
import type { PageKind } from "./pages";

export const SITE_SIGNALS = [
  "demo_request",
  "contact_request",
  "form_submit",
  "pricing_visit",
  "comparison_visit",
  "integration_visit",
  "demo_page_visit",
  "repeat_visits",
  "return_visit",
  "case_study_visit",
  "docs_visit",
  "webinar_visit",
  "security_visit",
  "contact_page_visit",
  "cta_click",
  "product_visit",
  "content_visit",
  "single_visit",
] as const;
export type SiteSignal = (typeof SITE_SIGNALS)[number];
export const isSiteSignal = (v: unknown): v is SiteSignal => typeof v === "string" && (SITE_SIGNALS as readonly string[]).includes(v);

export type SiteBand = Band | "off";
export const isSiteBand = (v: unknown): v is SiteBand => typeof v === "string" && ["very_high", "high", "medium", "low", "very_low", "off"].includes(v);

export const DEFAULT_SITE_BANDS: Record<SiteSignal, Band> = {
  demo_request: "very_high",
  contact_request: "very_high",
  form_submit: "high",
  pricing_visit: "high",
  comparison_visit: "high",
  integration_visit: "high",
  demo_page_visit: "high",
  repeat_visits: "high",
  return_visit: "medium",
  case_study_visit: "medium",
  docs_visit: "medium",
  webinar_visit: "medium",
  security_visit: "medium",
  contact_page_visit: "medium",
  cta_click: "medium",
  product_visit: "low",
  content_visit: "low",
  single_visit: "very_low",
};

/** A band's signal strength (0..1). */
export const BAND_STRENGTH: Record<Band, number> = { very_high: 1, high: 0.8, medium: 0.6, low: 0.4, very_low: 0.2 };

export const SITE_SIGNAL_LABEL: Record<SiteSignal, string> = {
  demo_request: "Asked for a demo",
  contact_request: "Asked for a quote or contact",
  form_submit: "Filled in a form",
  pricing_visit: "Looked at your pricing",
  comparison_visit: "Read a comparison page",
  integration_visit: "Looked at integrations",
  demo_page_visit: "Opened your demo page",
  repeat_visits: "Came back to evaluate",
  return_visit: "Returned after a month or more away",
  case_study_visit: "Read case studies",
  docs_visit: "Read your docs",
  webinar_visit: "Looked at webinars or events",
  security_visit: "Looked at security",
  contact_page_visit: "Opened your contact page",
  cta_click: "Clicked a call to action",
  product_visit: "Looked at product pages",
  content_visit: "Read your content",
  single_visit: "One visit to your website",
};

export const SITE_SIGNAL_HELP: Record<SiteSignal, string> = {
  demo_request: "A form with their email on a demo page.",
  contact_request: "A form with their email on a contact or quote page.",
  form_submit: "A form with their email on any other page.",
  pricing_visit: "A pricing or plans page.",
  comparison_visit: "A page comparing you with others.",
  integration_visit: "Integrations, apps or partner pages.",
  demo_page_visit: "A demo or trial page, without sending the form.",
  repeat_visits: "Visits on three or more days within two weeks.",
  return_visit: "A visit after 30 days or more with none.",
  case_study_visit: "Customer stories and case studies.",
  docs_visit: "Docs, help and guides.",
  webinar_visit: "Webinar and event pages.",
  security_visit: "Security, trust and compliance pages.",
  contact_page_visit: "A contact page, without sending the form.",
  cta_click: "A button you tagged with data-climbos-cta.",
  product_visit: "Product and feature pages, when nothing stronger happened that day.",
  content_visit: "Other pages, when nothing stronger happened that day.",
  single_visit: "A single page view and no other visit.",
};

/** A workspace's bands: known signals and bands only. */
export function cleanSiteBands(raw: unknown): Partial<Record<SiteSignal, SiteBand>> {
  const out: Partial<Record<SiteSignal, SiteBand>> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (isSiteSignal(k) && isSiteBand(v)) out[k] = v;
  return out;
}

export function siteBandOf(signal: SiteSignal, bands: Partial<Record<SiteSignal, SiteBand>> = {}): SiteBand {
  return bands[signal] ?? DEFAULT_SITE_BANDS[signal];
}

const VIEW_SIGNAL: Partial<Record<PageKind, SiteSignal>> = {
  pricing: "pricing_visit",
  comparison: "comparison_visit",
  integrations: "integration_visit",
  demo: "demo_page_visit",
  contact: "contact_page_visit",
  case_study: "case_study_visit",
  docs: "docs_visit",
  webinar: "webinar_visit",
  security: "security_visit",
};
const FORM_SIGNAL: Partial<Record<PageKind, SiteSignal>> = { demo: "demo_request", contact: "contact_request" };

/** One visitor's page views on one day and page (site_page_views). Days are UTC dates (YYYY-MM-DD). */
export type VisitorDayView = { day: string; path: string; page_kind: PageKind; views: number; seconds: number; last_at: string };
/** One form submit or tagged click (site_actions). */
export type VisitorAction = { kind: "form" | "cta"; path: string; page_kind: PageKind; label: string | null; occurred_at: string };

export type DerivedSiteSignal = {
  day: string;
  signal: SiteSignal;
  band: Band;
  strength: number;
  title: string;
  /** The page it is about (the most viewed one of that kind that day, or the form's page). */
  path: string;
  at: string;
  views: number;
  seconds: number;
  pages: { path: string; views: number }[];
};

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/**
 * The signals in one visitor's history, for the days asked (all days when
 * `only` is omitted). Days need the visitor's earlier days too (repeat and
 * return visits look back 30 days), so pass their whole history in retention.
 * At most one signal per day and kind; turned-off signals are left out.
 */
export function siteSignalsForVisitor(
  views: readonly VisitorDayView[],
  actions: readonly VisitorAction[],
  opts: { bands?: Partial<Record<SiteSignal, SiteBand>>; only?: ReadonlySet<string> } = {},
): DerivedSiteSignal[] {
  const byDay = new Map<string, VisitorDayView[]>();
  for (const v of views) {
    if (v.views <= 0 && v.seconds <= 0) continue;
    const list = byDay.get(v.day) ?? [];
    list.push(v);
    byDay.set(v.day, list);
  }
  const actionsByDay = new Map<string, VisitorAction[]>();
  for (const a of actions) {
    const day = a.occurred_at.slice(0, 10);
    const list = actionsByDay.get(day) ?? [];
    list.push(a);
    actionsByDay.set(day, list);
  }
  const visitDays = [...new Set([...byDay.keys(), ...actionsByDay.keys()])].sort();
  const visitNumbers = visitDays.map(dayNumber);
  const out: DerivedSiteSignal[] = [];

  visitDays.forEach((day, i) => {
    if (opts.only && !opts.only.has(day)) return;
    const dayViews = byDay.get(day) ?? [];
    const dayActions = actionsByDay.get(day) ?? [];
    const found = new Map<SiteSignal, DerivedSiteSignal>();
    const totalViews = dayViews.reduce((s, v) => s + v.views, 0);
    const totalSeconds = dayViews.reduce((s, v) => s + v.seconds, 0);
    const lastAt = [...dayViews.map((v) => v.last_at), ...dayActions.map((a) => a.occurred_at)].sort().at(-1) ?? `${day}T00:00:00.000Z`;
    const add = (signal: SiteSignal, path: string, at: string, pages: VisitorDayView[]) => {
      if (found.has(signal)) return;
      found.set(signal, {
        day,
        signal,
        band: "medium",
        strength: 0,
        title: SITE_SIGNAL_LABEL[signal],
        path,
        at,
        views: pages.reduce((s, v) => s + v.views, 0),
        seconds: pages.reduce((s, v) => s + v.seconds, 0),
        pages: pages
          .slice()
          .sort((a, b) => b.views - a.views || a.path.localeCompare(b.path))
          .slice(0, 5)
          .map((v) => ({ path: v.path, views: v.views })),
      });
    };

    // Forms and tagged clicks.
    for (const a of dayActions.slice().sort((x, y) => x.occurred_at.localeCompare(y.occurred_at))) {
      const signal = a.kind === "cta" ? "cta_click" : (FORM_SIGNAL[a.page_kind] ?? "form_submit");
      add(signal, a.path, a.occurred_at, dayViews.filter((v) => v.path === a.path));
    }
    // Page kinds that mean evaluation or research.
    const byKind = new Map<PageKind, VisitorDayView[]>();
    for (const v of dayViews) byKind.set(v.page_kind, [...(byKind.get(v.page_kind) ?? []), v]);
    for (const [kind, list] of byKind) {
      const signal = VIEW_SIGNAL[kind];
      if (!signal) continue;
      // A form on the same page already says more than the view.
      if ((kind === "demo" && found.has("demo_request")) || (kind === "contact" && found.has("contact_request"))) continue;
      const top = list.slice().sort((a, b) => b.views - a.views || b.last_at.localeCompare(a.last_at))[0]!;
      add(signal, top.path, list.map((v) => v.last_at).sort().at(-1)!, list);
    }
    // Coming back: three or more visit days within two weeks, or the first visit after 30 days away.
    const n = visitNumbers[i]!;
    const recent = visitNumbers.filter((d) => d <= n && d > n - 14).length;
    if (recent >= 3) add("repeat_visits", topPath(dayViews), lastAt, dayViews);
    if (i > 0 && n - visitNumbers[i - 1]! >= 30) add("return_visit", topPath(dayViews), lastAt, dayViews);
    // General content only when nothing else happened; careers pages say nothing about buying.
    if (!found.size) {
      const general = dayViews.filter((v) => v.page_kind === "product" || v.page_kind === "other");
      if (general.length) {
        const signal: SiteSignal =
          visitDays.length === 1 && totalViews === 1 ? "single_visit" : general.some((v) => v.page_kind === "product") ? "product_visit" : "content_visit";
        add(signal, topPath(general), lastAt, general);
      }
    }
    for (const s of found.values()) {
      const band = siteBandOf(s.signal, opts.bands);
      if (band === "off") continue;
      out.push({ ...s, band, strength: BAND_STRENGTH[band], views: s.views || totalViews, seconds: s.seconds || totalSeconds });
    }
  });
  return out;
}

function topPath(list: readonly VisitorDayView[]): string {
  return list.slice().sort((a, b) => b.views - a.views || a.path.localeCompare(b.path))[0]?.path ?? "/";
}

/** The dedupe key of a website signal: one per site, visitor, day and signal. */
export const siteSignalKey = (siteId: string, visitorId: string, day: string, signal: SiteSignal) => `${siteSignalPrefix(siteId, visitorId)}${day}:${signal}`;
/** Every website signal key of one visitor starts with this (ids are letters and digits only, so it is safe in LIKE). */
export const siteSignalPrefix = (siteId: string, visitorId: string) => `site:${siteId.slice(0, 8)}:${visitorId}:`;
