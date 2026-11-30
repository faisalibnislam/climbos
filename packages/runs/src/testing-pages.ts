// In-memory landing pages, website, feedback and store for tests of the pages
// and money recipes (used by fakeWorld in ./testing.ts). Not for production.

import type { CommerceService, FeedbackQuote, LandingPage, MoneyPlanData, OrderLite, PagesPlanData, PagesService, PuckData, SiteAuditSummary, SitePageElements, StoreSummary } from "./types";

export type FakePagesWorld = {
  landing: Map<string, LandingPage>;
  /** The draft before each run change (playbook_page_drafts), by draft id. */
  drafts: Map<string, { pageId: string; previous: PuckData }>;
  approvals: { pageId: string; id: string }[];
  /** Pages the publish request refuses, with the reason (e.g. no privacy link). */
  refuse: Map<string, string>;
  audit: SiteAuditSummary | null;
  site: Map<string, SitePageElements>;
  quotes: FeedbackQuote[];
  store: StoreSummary | null;
  orders: OrderLite[];
  /** Set to make live order reads fail. */
  ordersProblem: string | null;
  inspected: string[];
};

let n = 0;
const id = () => `00000000-0000-4000-9000-${(++n).toString(16).padStart(12, "0")}`;

export function fakePages(seed: Partial<FakePagesWorld> = {}) {
  const w: FakePagesWorld = {
    landing: new Map(),
    drafts: new Map(),
    approvals: [],
    refuse: new Map(),
    audit: null,
    site: new Map(),
    quotes: [],
    store: null,
    orders: [],
    ordersProblem: null,
    inspected: [],
    ...seed,
  };

  const pages: PagesService = {
    landing: async (ids) => ids.map((i) => w.landing.get(i)).filter((p): p is LandingPage => !!p).map((p) => structuredClone(p)),
    saveDraft: async (pageId, data) => {
      const page = w.landing.get(pageId);
      if (!page) throw new Error("Page not found.");
      const draftId = id();
      w.drafts.set(draftId, { pageId, previous: structuredClone(page.data) });
      page.data = structuredClone(data);
      return { draftId };
    },
    requestPublish: async (pageId) => {
      const reason = w.refuse.get(pageId);
      if (reason) return { ok: false, reason };
      const a = { pageId, id: id() };
      w.approvals.push(a);
      return { ok: true, approvalId: a.id };
    },
    inspect: async (urls) =>
      urls.map((u) => {
        w.inspected.push(u);
        return w.site.get(u) ?? { url: u, ok: false, problem: "the page didn't answer", title: null, h1: null, forms: [], actions: [], prices: [], quotes: 0 };
      }),
    quotes: async (ids) => w.quotes.filter((q) => ids.includes(q.id)),
  };

  const commerce: CommerceService = {
    store: async () => w.store,
    orders: async (days) => {
      if (!w.store) return { ok: false, reason: "No store is connected." };
      if (w.ordersProblem) return { ok: false, reason: w.ordersProblem };
      const since = Date.now() - days * 86_400_000;
      return { ok: true, orders: w.orders.filter((o) => Date.parse(o.createdAt) >= since), partial: false };
    },
  };

  const planPages: PagesPlanData = {
    landing: async (limit) => [...w.landing.values()].sort((a, b) => (b.views30 ?? 0) - (a.views30 ?? 0)).slice(0, limit).map((p) => structuredClone(p)),
    audit: async () => w.audit,
    quotes: async (limit) => w.quotes.slice(0, limit),
  };
  const planMoney: MoneyPlanData = { store: async () => w.store };

  /** "Undo this run" for page drafts, as the database trigger does: restore unless the page changed since. */
  const undoDraft = (draftId: string, after: PuckData): "undone" | "kept" => {
    const d = w.drafts.get(draftId);
    const page = d && w.landing.get(d.pageId);
    if (!d || !page) return "undone";
    if (JSON.stringify(page.data) !== JSON.stringify(after)) return "kept";
    page.data = structuredClone(d.previous);
    return "undone";
  };

  return { world: w, pages, commerce, planPages, planMoney, undoDraft };
}

/** A page document from blocks (ids filled in). */
export function puck(blocks: { type: string; props: Record<string, unknown> }[]): PuckData {
  return { root: { props: { title: "Page" } }, content: blocks.map((b, i) => ({ type: b.type, props: { id: `${b.type}-${i}`, ...b.props } })) };
}

export const HERO = { eyebrow: "", headline: "Bright smiles", subheadline: "Dentistry for families.", primaryLabel: "Book now", primaryHref: "#contact", secondaryLabel: "See prices", secondaryHref: "#pricing", imageUrl: "", imageAlt: "", align: "left", tone: "light" };
export const FEATURES = { anchor: "", heading: "What we do", intro: "", columns: "3", tone: "light", items: [{ title: "Teeth whitening", body: "Brighter in one visit." }, { title: "Check-ups", body: "Twice a year." }] };
export const FORM = {
  anchor: "contact", heading: "Get in touch", intro: "", showName: true, showPhone: true, showMessage: true, buttonLabel: "Send",
  consentText: "I agree to {business} contacting me about my enquiry.", marketingText: "", privacyUrl: "https://brightsmile.example/privacy", successMessage: "Thanks!", tone: "muted",
};
export const CTA = { anchor: "", heading: "Questions?", body: "", buttonLabel: "Call us", buttonHref: "tel:+15125550100", tone: "accent" };
export const SAMPLE_QUOTE = { quote: "They were brilliant from start to finish.", name: "Customer name", role: "", avatarUrl: "", tone: "muted" };

export function order(over: Partial<OrderLite> & { value?: number }, lines: [string, number][] = [["mug", 20]]): OrderLite {
  const subtotal = over.subtotal ?? over.value ?? lines.reduce((s, [, p]) => s + p, 0);
  const discounts = over.discounts ?? 0;
  const shipping = over.shipping ?? 5;
  return {
    createdAt: over.createdAt ?? new Date(Date.now() - 5 * 86_400_000).toISOString(),
    currency: over.currency ?? "USD",
    subtotal,
    discounts,
    shipping,
    tax: over.tax ?? 0,
    total: over.total ?? subtotal - discounts + shipping,
    customer: over.customer ?? null,
    lines: lines.map(([productId, unitPrice]) => ({ productId, title: productId[0]!.toUpperCase() + productId.slice(1), quantity: 1, unitPrice })),
  };
}
