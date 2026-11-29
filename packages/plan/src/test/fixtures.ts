// Fixture audits for tests: a small local plumber and an online store.

import type { BusinessProfile, Issue, PageSpeed, SiteAudit } from "../types";

const LOCAL = "https://www.brightplumbing.example";
const lp = (path: string) => `${LOCAL}${path}`;

function issue(code: string, severity: Issue["severity"], title: string, pages: string[], count = pages.length): Issue {
  return { code, severity, title, description: `${title}.`, howToFix: `Fix: ${title.toLowerCase()}.`, pages, count };
}

const localPaths = [
  "/",
  "/about",
  "/contact",
  "/services/boiler-repair",
  "/services/bathroom-fitting",
  "/services/emergency",
  "/areas/leeds",
  "/areas/york",
  "/reviews",
  "/blog/winter-pipes",
  "/old-offers",
  "/faq",
];

export const localAudit: SiteAudit = {
  url: `${LOCAL}/`,
  startedAt: "2026-11-29T10:00:00.000Z",
  finishedAt: "2026-11-29T10:01:00.000Z",
  pages: localPaths.map((p) => ({ url: lp(p), status: p === "/old-offers" ? 404 : 200 })),
  issues: [
    issue("missing-meta-description", "warning", "Missing meta description", [lp("/about"), lp("/faq"), lp("/reviews"), lp("/areas/leeds"), lp("/areas/york")]),
    issue("title-too-long", "notice", "Title too long", [lp("/services/boiler-repair"), lp("/blog/winter-pipes")]),
    issue("duplicate-title", "warning", "Duplicate title", [lp("/areas/leeds"), lp("/areas/york")]),
    issue("broken-page", "critical", "Page not found", [lp("/old-offers")]),
    issue("broken-internal-link", "warning", "Link to a missing page", [lp("/"), lp("/blog/winter-pipes")]),
    issue("thin-content", "warning", "Very little text", [lp("/services/emergency"), lp("/areas/leeds"), lp("/areas/york")]),
    issue("images-missing-alt", "notice", "Images without descriptions", [lp("/"), lp("/about"), lp("/reviews"), lp("/services/bathroom-fitting")], 9),
    issue("missing-h1", "warning", "No main heading", [lp("/faq")]),
    issue("orphan-page", "notice", "No links to this page", [lp("/blog/winter-pipes")]),
  ],
  stats: { pagesCrawled: 12, pagesWithIssues: 11, score: 71, stoppedBecause: "done" },
};

export const localProfile: BusinessProfile = {
  websiteUrl: `${LOCAL}/`,
  businessModel: "local_services",
  offerings: "Boiler repair and bathroom fitting",
  customers: "Homeowners",
  locations: ["Leeds", "York"],
  channels: ["Google", "Word of mouth"],
  goal: "More phone calls",
};

export const localSpeed: PageSpeed = {
  strategy: "mobile",
  performance: 42,
  seo: 88,
  lcpMs: 4100,
  cls: 0.05,
  inpMs: 150,
};

const STORE = "https://shop.example";
const sp = (path: string) => `${STORE}${path}`;
const productPaths = Array.from({ length: 12 }, (_, i) => `/products/mug-${i + 1}`);
const otherPaths = [
  "/",
  "/about",
  "/contact",
  "/collections/mugs",
  "/collections/plates",
  "/collections/gifts",
  "/blog",
  "/blog/care-guide",
  "/faq",
  "/shipping",
  "/returns",
  "/cart",
  "/policies/privacy",
  "/policies/terms",
  "/sale",
  "/new",
  "/gift-cards",
  "/wholesale",
];

export const storeAudit: SiteAudit = {
  url: `${STORE}/`,
  startedAt: "2026-11-29T11:00:00.000Z",
  finishedAt: "2026-11-29T11:03:00.000Z",
  pages: [...otherPaths, ...productPaths].map((p) => ({ url: sp(p), status: 200 })),
  issues: [
    issue("thin-content", "warning", "Very little text", productPaths.slice(0, 6).map(sp)),
    issue("images-missing-alt", "notice", "Images without descriptions", [...productPaths.slice(0, 6).map(sp), sp("/"), sp("/sale")], 40),
    issue("duplicate-meta-description", "warning", "Repeated meta description", productPaths.slice(0, 10).map(sp)),
    issue("noindex", "critical", "Page hidden from search", [sp("/collections/gifts")]),
    issue("redirect-chain", "warning", "Redirect chain", [sp("/sale"), sp("/new"), sp("/gift-cards")]),
    issue("slow-response", "warning", "Slow server response", [sp("/collections/mugs"), sp("/collections/plates")]),
    issue("canonical-conflict", "warning", "Conflicting canonical", [sp("/collections/plates")]),
  ],
  stats: { pagesCrawled: 30, pagesWithIssues: 22, score: 64, stoppedBecause: "done" },
};

export const storeProfile: BusinessProfile = {
  websiteUrl: `${STORE}/`,
  businessModel: "ecommerce",
  offerings: "Handmade mugs and plates",
  customers: "Gift buyers",
  locations: [],
  channels: ["Instagram"],
  goal: null,
};

export const storeSpeed: PageSpeed = {
  strategy: "mobile",
  performance: 71,
  seo: 92,
  lcpMs: 2100,
  cls: 0.25,
  inpMs: 120,
};

export const emptyAudit: SiteAudit = {
  url: "https://empty.example/",
  startedAt: "2026-11-29T12:00:00.000Z",
  finishedAt: "2026-11-29T12:00:05.000Z",
  pages: [],
  issues: [],
  stats: { pagesCrawled: 0, pagesWithIssues: 0, score: 0, stoppedBecause: "site did not respond" },
};

export const NOW = new Date("2026-11-29T12:00:00.000Z");
