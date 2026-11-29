/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/shared/audit-issues.ts (the issue registry and its
 * severities).
 * Adapted for climbOS: all copy rewritten in plain English for small-business
 * owners, "info" renamed "notice", and checks added for failed requests,
 * canonicals that point elsewhere and robots.txt blocking the homepage.
 */
import type { Severity } from "./types";

interface IssueDescriptor {
  severity: Severity;
  title: string;
  description: string;
  howToFix: string;
}

export const ISSUES = {
  // --- Pages that don't load -------------------------------------------------
  "broken-page": {
    severity: "critical",
    title: "Page not found",
    description:
      "This page shows an error (like \"404 not found\") instead of your content. Visitors and Google hit a dead end.",
    howToFix:
      "Bring the page back, or set up a redirect from this address to the closest page that still exists. Then remove links to the old address.",
  },
  "server-error": {
    severity: "critical",
    title: "Page crashes with a server error",
    description:
      "Your website failed while loading this page (a \"5xx\" error). If Google keeps seeing this, it visits less often and can drop the page from search.",
    howToFix:
      "Ask your web developer or hosting company to check the error logs for this page and fix the fault.",
  },
  "fetch-failed": {
    severity: "warning",
    title: "Page didn't load",
    description:
      "We tried to open this page but got no answer, or it took more than 10 seconds.",
    howToFix:
      "Open the page yourself. If it is slow or doesn't load, ask your hosting company to look into it.",
  },
  "blocked-page": {
    severity: "warning",
    title: "Your site blocked our check",
    description:
      "Your site's security settings refused to show us this page, so we couldn't check it. Strict settings can also slow down search engines.",
    howToFix:
      "If you use a firewall or bot protection (such as Cloudflare), allow visitors whose browser name contains \"ClimbosBot\", then run the check again.",
  },
  "rate-limited-page": {
    severity: "notice",
    title: "Your site asked us to slow down",
    description:
      "Your site refused this page because we asked for pages too quickly, so we couldn't check it.",
    howToFix:
      "Run the check again later. If it keeps happening, ask your hosting company to relax the rate limit for \"ClimbosBot\".",
  },
  "broken-internal-link": {
    severity: "critical",
    title: "Link to a missing page",
    description:
      "This page links to another page on your site that shows an error. Visitors who click it hit a dead end.",
    howToFix:
      "Edit the link so it points to a page that works, or remove it.",
  },
  "robots-blocks-homepage": {
    severity: "critical",
    title: "Your site tells search engines to stay away",
    description:
      "Your robots.txt file asks crawlers not to visit your homepage, so we couldn't check your site. Search engines that follow the same rule may not show it either.",
    howToFix:
      "Ask your web developer to remove the \"Disallow\" rule for your homepage in robots.txt (found at yoursite.com/robots.txt), unless you really want to stay out of search.",
  },

  // --- Speed and redirects ---------------------------------------------------
  "slow-response": {
    severity: "notice",
    title: "Slow to respond",
    description:
      "Your server took more than 1.5 seconds to start sending this page. Slow pages lose visitors and can rank lower.",
    howToFix:
      "Turn on caching, remove plugins you don't need, or ask your hosting company about a faster plan.",
  },
  "redirect-chain": {
    severity: "warning",
    title: "Too many redirects in a row",
    description:
      "This address forwards to another address, which forwards again before reaching the page. Each step slows visitors down.",
    howToFix:
      "Point the first redirect straight at the final page, and update your links to use the final address.",
  },
  "redirect-loop": {
    severity: "critical",
    title: "Redirect loop",
    description:
      "This address keeps forwarding in a circle and never reaches a page. Visitors see an error.",
    howToFix:
      "Check your redirect settings (in your website builder, hosting panel or plugin) and remove the redirect that sends people back to an earlier address.",
  },

  // --- Search visibility -----------------------------------------------------
  "noindex-page": {
    severity: "warning",
    title: "Hidden from Google",
    description:
      "This page tells search engines not to show it in results (a \"noindex\" setting).",
    howToFix:
      "If you want people to find this page on Google, turn off \"hide from search engines\" (or \"noindex\") for it in your website settings.",
  },
  "canonical-conflict": {
    severity: "warning",
    title: "Mixed signals about the main version",
    description:
      "This page names more than one \"main version\" of itself (canonical tags that disagree), so Google has to guess which address to show.",
    howToFix:
      "Keep a single canonical setting for the page, pointing to its own address. SEO plugins and themes sometimes both add one.",
  },
  "canonical-points-elsewhere": {
    severity: "notice",
    title: "Page points Google to a different page",
    description:
      "This page tells Google that another address is the main version, so Google may show that one instead of this page.",
    howToFix:
      "If this page should appear in search on its own, set its canonical address to itself. If it really is a copy, you can leave it.",
  },
  "javascript-rendering-suspected": {
    severity: "notice",
    title: "Content may only appear after scripts run",
    description:
      "This page sends almost no text until it runs scripts in the browser, so we couldn't check its content. Some search engines and AI tools may see a blank page too.",
    howToFix:
      "Ask your developer to turn on server-side rendering or pre-rendering so the text is in the page from the start.",
  },
  "orphan-page": {
    severity: "warning",
    title: "Page with no links to it",
    description:
      "This page is in your sitemap, but no other page on your site links to it. Visitors can't find it, and Google treats it as less important.",
    howToFix:
      "Add a link to this page from your menu or from a related page.",
  },

  // --- Titles and descriptions -----------------------------------------------
  "missing-title": {
    severity: "critical",
    title: "Missing page title",
    description:
      "This page has no title. The title is the blue headline people click in Google results, so Google has to make one up.",
    howToFix:
      "Add a page title of 50 to 60 characters that says what the page is about, for example \"Emergency Plumber in Leeds | Acme Plumbing\".",
  },
  "title-too-long": {
    severity: "notice",
    title: "Page title is too long",
    description:
      "This page title is over 60 characters, so Google will probably cut it off with \"...\".",
    howToFix:
      "Shorten the title to 60 characters or fewer and put the most important words first.",
  },
  "title-too-short": {
    severity: "notice",
    title: "Page title is too short",
    description:
      "This page title is under 10 characters, which doesn't tell searchers much.",
    howToFix:
      "Write a fuller title, about 50 to 60 characters, with what you offer and where.",
  },
  "missing-meta-description": {
    severity: "warning",
    title: "Missing page description",
    description:
      "This page has no description, the short summary under the headline in Google. Without one, Google picks some text from the page.",
    howToFix:
      "Add a description of 70 to 160 characters that tells people what they'll get and why they should click.",
  },
  "meta-description-too-long": {
    severity: "notice",
    title: "Page description is too long",
    description:
      "This description is over 160 characters, so Google will probably cut it off.",
    howToFix: "Trim the description to 160 characters or fewer.",
  },
  "meta-description-too-short": {
    severity: "notice",
    title: "Page description is too short",
    description:
      "This description is under 70 characters, which leaves space unused in Google results.",
    howToFix:
      "Expand it to 70 to 160 characters with what you offer and a reason to click.",
  },
  "duplicate-title": {
    severity: "warning",
    title: "Same title on several pages",
    description:
      "These pages share the same title, so Google can't tell them apart and they compete with each other.",
    howToFix:
      "Give each page its own title that describes what is on that page.",
  },
  "duplicate-meta-description": {
    severity: "warning",
    title: "Same description on several pages",
    description:
      "These pages share the same description, so they look identical in Google results.",
    howToFix: "Write a separate description for each page.",
  },

  // --- Headings and content --------------------------------------------------
  "missing-h1": {
    severity: "warning",
    title: "Missing main heading",
    description:
      "This page has no main heading (H1). The main heading tells visitors and Google what the page is about.",
    howToFix:
      "Add one main heading near the top of the page. In most website builders, set the biggest heading style to \"Heading 1\".",
  },
  "multiple-h1": {
    severity: "notice",
    title: "More than one main heading",
    description:
      "This page has several main headings (H1), which blurs what the page is mainly about.",
    howToFix:
      "Keep one main heading and change the others to Heading 2 or Heading 3.",
  },
  "heading-order-skip": {
    severity: "notice",
    title: "Headings skip a level",
    description:
      "Headings on this page jump a level (for example from Heading 1 straight to Heading 3). Screen readers and search engines read headings as an outline.",
    howToFix:
      "Use heading levels in order: Heading 1, then Heading 2, then Heading 3.",
  },
  "thin-content": {
    severity: "warning",
    title: "Not much text",
    description:
      "This page has fewer than 150 words. Pages with little text rarely rank well because Google can't tell what they offer.",
    howToFix:
      "Add useful detail: what you offer, who it's for, prices, areas you serve, and common questions.",
  },
  "duplicate-content": {
    severity: "warning",
    title: "Same text on several pages",
    description:
      "These pages have exactly the same text. Google usually shows only one of them.",
    howToFix:
      "Rewrite each page so it covers something different, or remove the copies and redirect them to the page you want to keep.",
  },
  "images-missing-alt": {
    severity: "warning",
    title: "Images without descriptions",
    description:
      "Some images on this page have no alt text. Alt text describes an image for blind visitors and for Google Images.",
    howToFix:
      "Add a short description to each image, such as \"Blue front door after repainting\". Most website builders have an \"alt text\" box in the image settings.",
  },
  "no-outgoing-links": {
    severity: "notice",
    title: "Dead-end page",
    description:
      "This page has no links to anywhere else, so visitors and search engines have nowhere to go next.",
    howToFix:
      "Link to related pages, your contact page, or your services from this page.",
  },
} as const satisfies Record<string, IssueDescriptor>;

export type IssueCode = keyof typeof ISSUES;

export function isIssueCode(code: string): code is IssueCode {
  return Object.hasOwn(ISSUES, code);
}
