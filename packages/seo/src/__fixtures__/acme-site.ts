// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// A small fake plumbing site with at least one page for every check.

import { html, redirect, words, type FakeSite } from "./fake-fetch";

export const ORIGIN = "https://acme.test";
const u = (path: string) => `${ORIGIN}${path}`;

const GOOD_META =
  "Acme Plumbing fixes leaks, drains and boilers across Leeds. Same-day visits, fixed prices and friendly local plumbers.";
const SHARED_TITLE = "Plumbing Services and Contact | Acme Plumbing";
const SHARED_META =
  "Get in touch with Acme Plumbing for any plumbing job in Leeds, from dripping taps to full bathroom refits.";

export const ACME_SITE: FakeSite = {
  [u("/robots.txt")]: {
    headers: { "content-type": "text/plain" },
    body: [
      "User-agent: *",
      "Disallow: /nothing-for-everyone/",
      "",
      "User-agent: ClimbosBot",
      "Disallow: /private/",
      "",
      `Sitemap: ${u("/sitemap_index.xml")}`,
    ].join("\n"),
  },
  [u("/sitemap_index.xml")]: {
    headers: { "content-type": "application/xml" },
    body: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>${u("/sitemap-pages.xml")}</loc></sitemap>
</sitemapindex>`,
  },
  [u("/sitemap-pages.xml")]: {
    headers: { "content-type": "application/xml" },
    body: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${u("/")}</loc></url>
  <url><loc>${u("/about")}</loc></url>
  <url><loc>${u("/orphan")}</loc></url>
  <url><loc>${u("/private/staff")}</loc></url>
</urlset>`,
  },

  // Healthy homepage linking to everything else.
  [u("/")]: html({
    title: "Acme Plumbing | Emergency Plumbers in Leeds",
    meta: GOOD_META,
    head: `<link rel="canonical" href="${u("/")}">`,
    body: `<h1>Plumbers in Leeds</h1><h2>What we do</h2><p>${words(200, "home")}</p>
      <img src="/van.jpg" alt="Our van">
      <a href="/about">About</a> <a href="/services">Services</a> <a href="/contact">Contact</a>
      <a href="/blog">Blog</a> <a href="/missing">Old offer</a> <a href="/private/staff">Staff</a>
      <a href="/logo.png">Logo</a> <a href="/old-page">Old page</a> <a href="/loop-a">Loop</a>
      <a href="/elsewhere">Elsewhere</a> <a href="/app">App</a> <a href="/brochure">Brochure</a>
      <a href="/members">Members</a> <a href="/no-title">No title</a> <a href="/slow">Slow</a>
      <a href="/go-internal">Partner</a> <a href="https://other.test/">Other site</a>
      <a href="mailto:hi@acme.test">Email</a> <a href="/about?utm_source=x">About again</a>`,
  }),

  // Long title, no description, no H1, skipped heading level, image without
  // alt, thin content, and a link to a server error.
  [u("/about")]: html({
    title:
      "About Acme Plumbing: Family-Run Plumbers Serving Leeds and the Surrounding Area Since 1998",
    body: `<h2>Our story</h2><h4>Since 1998</h4><p>${words(40, "about")}</p>
      <img src="/team.jpg"><img src="/decor.svg" alt=""><a href="/error">Careers</a> <a href="/">Home</a>`,
  }),

  // Same title, description and text as /contact; two H1s; HTML and header
  // canonicals disagree.
  [u("/services")]: {
    ...html({
      title: SHARED_TITLE,
      meta: SHARED_META,
      head: `<link rel="canonical" href="${u("/services")}">`,
      body: `<h1>Services</h1><h1>Contact</h1><p>${words(180, "shared")}</p><a href="/">Home</a>`,
    }),
    headers: {
      "content-type": "text/html",
      link: `<${u("/services-main")}>; rel="canonical"`,
    },
  },
  // Dead-end page (no links) sharing everything with /services.
  [u("/contact")]: html({
    title: SHARED_TITLE,
    meta: SHARED_META,
    body: `<h1>Services</h1><h1>Contact</h1><p>${words(180, "shared")}</p><span>Home</span>`,
  }),

  // Hidden from search, short title and description.
  [u("/blog")]: html({
    title: "Blog",
    meta: "Plumbing tips.",
    head: `<meta name="robots" content="noindex, follow">`,
    body: `<h1>Blog</h1><p>${words(200, "blog")}</p><a href="/">Home</a>`,
  }),

  [u("/no-title")]: html({
    meta: "x".repeat(200),
    body: `<h1>No title here</h1><p>${words(200, "notitle")}</p><a href="/">Home</a>`,
  }),

  // Canonical points at another page.
  [u("/elsewhere")]: html({
    title: "Boiler Servicing in Leeds | Acme Plumbing",
    meta: GOOD_META.replace("fixes", "services"),
    head: `<link rel="canonical" href="${u("/")}">`,
    body: `<h1>Boiler servicing</h1><p>${words(200, "elsewhere")}</p><a href="/">Home</a>`,
  }),

  // JavaScript app shell.
  [u("/app")]: html({
    title: "Acme Booking App",
    body: `<div id="root"></div><script src="/bundle.js"></script>`,
  }),

  [u("/slow")]: {
    ...html({
      title: "Bathroom Fitting in Leeds | Acme Plumbing",
      meta: GOOD_META.replace("fixes", "fits bathrooms,"),
      body: `<h1>Bathrooms</h1><p>${words(200, "slow")}</p><a href="/">Home</a>`,
    }),
    delayMs: 1_600,
  },

  // Linked only from the sitemap.
  [u("/orphan")]: html({
    title: "Drain Unblocking in Leeds | Acme Plumbing",
    meta: GOOD_META.replace("fixes", "unblocks"),
    body: `<h1>Drains</h1><p>${words(200, "orphan")}</p><a href="/">Home</a>`,
  }),

  // Redirect chain: /old-page -> /older -> /services-new (200).
  [u("/old-page")]: redirect(u("/older")),
  [u("/older")]: redirect("/services-new", 302),
  [u("/services-new")]: html({
    title: "Our Plumbing Services in Leeds | Acme Plumbing",
    meta: GOOD_META.replace("fixes", "repairs"),
    body: `<h1>Services</h1><p>${words(200, "new")}</p><a href="/">Home</a>`,
  }),

  // Redirect loop.
  [u("/loop-a")]: redirect(u("/loop-b"), 302),
  [u("/loop-b")]: redirect(u("/loop-a"), 302),

  // Redirect towards a cloud metadata address must never be requested.
  [u("/go-internal")]: redirect("http://169.254.169.254/latest/meta-data/"),

  [u("/error")]: { status: 500, body: "Internal Server Error", headers: { "content-type": "text/plain" } },
  [u("/members")]: { status: 403, body: "Forbidden", headers: { "content-type": "text/plain" } },
  [u("/brochure")]: { headers: { "content-type": "application/pdf" }, body: "%PDF-1.4" },
};
