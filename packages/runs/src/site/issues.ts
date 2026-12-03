// The fix brief for growth plan items that no other recipe covers (fix-what-the-site-check-found): for each problem
// the website check found, the exact change on each page, with a ready snippet where climbOS can write one (the H1,
// the canonical link, the robots tag, the link to an orphan page, the final address of a redirect chain). climbOS
// can't edit the owner's own site, so this is what it builds for their web person. Mirrored in Rust
// (apps/mac/src-tauri/src/tasks/runs/actions/site/issues.rs); keep the wording identical.

import type { FixBrief, SiteAudit, SitePage } from "../types";
import { plural } from "../actions/define";
import { escapeHtml, shortUrl, statusText } from "./links";

type BriefItem = FixBrief["items"][number];
export type IssueItem = BriefItem & { page: string };

/** Pages listed per problem, at most. */
export const ISSUE_PAGES_MAX = 10;
/** Changes in one brief, at most. */
export const ISSUE_ITEMS_MAX = 30;

/** Plain names for the check's problem codes (the run screen's choices). */
export const ISSUE_LABELS: Record<string, string> = {
  "broken-page": "Pages that don't load",
  "server-error": "Pages with a server error",
  "redirect-loop": "Pages that redirect in a loop",
  "broken-internal-link": "Broken links",
  "missing-title": "Missing page titles",
  "title-too-long": "Page titles that are too long",
  "title-too-short": "Page titles that are too short",
  "duplicate-title": "Repeated page titles",
  "missing-meta-description": "Missing descriptions",
  "meta-description-too-long": "Descriptions that are too long",
  "meta-description-too-short": "Descriptions that are too short",
  "duplicate-meta-description": "Repeated descriptions",
  noindex: "Pages hidden from search",
  "canonical-conflict": "Canonical links pointing elsewhere",
  "thin-content": "Pages with little text",
  "duplicate-content": "Pages with the same text",
  "orphan-page": "Pages nothing links to",
  "no-outgoing-links": "Pages that link nowhere",
  "missing-h1": "Pages without a main heading",
  "multiple-h1": "Pages with several main headings",
  "heading-order-skip": "Headings out of order",
  "images-missing-alt": "Images without a description",
  "redirect-chain": "Redirect chains",
  "slow-response": "Pages slow to start loading",
};

export const issueLabel = (code: string) => ISSUE_LABELS[code] ?? code;

/** The page's own name: its title before " | " or " - ", else its address in words, else "Home". */
export function pageName(page: Pick<SitePage, "url" | "title"> | undefined, url: string): string {
  const title = (page?.title ?? "").trim();
  if (title) {
    for (const sep of [" | ", " - "]) {
      const i = title.indexOf(sep);
      if (i > 0) return title.slice(0, i).trim();
    }
    return title;
  }
  let path = "/";
  try {
    path = new URL(url).pathname;
  } catch {
    path = url;
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  const words = last.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Home";
}

const html = (snippet: string) => ({ language: "html", snippet });

/** The change for one problem on one page. */
function change(code: string, title: string, url: string, page: SitePage | undefined, audit: SiteAudit): Omit<BriefItem, "where"> {
  const site = audit.url;
  const name = pageName(page, url);
  switch (code) {
    case "noindex":
      return { what: "Remove the noindex tag so search engines can list this page", why: "It tells search engines to leave the page out of their results.", ...html('<meta name="robots" content="index, follow">') };
    case "canonical-conflict":
      return { what: "Point the page's canonical link to its own address", why: "Its canonical link names another page, so search engines may show that one instead.", ...html(`<link rel="canonical" href="${escapeHtml(url)}">`) };
    case "missing-h1":
      return { what: `Add one main heading: “${name}”`, why: "Each page needs one main heading that says what it is about.", ...html(`<h1>${escapeHtml(name)}</h1>`) };
    case "multiple-h1": {
      const h1 = page?.h1 ?? [];
      return {
        what: "Keep one main heading and make the others subheadings",
        why: h1.length > 1 ? `It has ${h1.length} main headings, which blurs what the page is about.` : "It has more than one main heading, which blurs what the page is about.",
        ...(h1.length > 1 ? html([`<h1>${escapeHtml(h1[0]!)}</h1>`, ...h1.slice(1).map((h) => `<h2>${escapeHtml(h)}</h2>`)].join("\n")) : {}),
      };
    }
    case "heading-order-skip":
      return { what: "Use headings in order: H1, then H2, then H3", why: "It skips a heading level, which makes the page harder to follow for search engines and screen readers." };
    case "images-missing-alt":
      return { what: "Describe each image in a few words (alt text)", why: "Images without a description are invisible to search engines and screen readers.", ...html('<img src="photo.jpg" alt="Describe what the photo shows">') };
    case "orphan-page":
      return { what: `Link to “${name}” from a related page or your menu`, why: "No other page links to it, so visitors and search engines rarely find it.", ...html(`<a href="${escapeHtml(shortUrl(url, site))}">${escapeHtml(name)}</a>`) };
    case "no-outgoing-links": {
      const contact = audit.pages.find((p) => p.status === 200 && /contact/i.test(shortUrl(p.url, site)) && p.url !== url);
      return {
        what: contact ? "Add links from this page to related pages, like your contact page" : "Add links from this page to related pages",
        why: "It links nowhere, so visitors reach a dead end.",
        ...(contact ? html(`<a href="${escapeHtml(shortUrl(contact.url, site))}">Contact us</a>`) : {}),
      };
    }
    case "redirect-chain": {
      const final = page?.finalUrl && page.finalUrl !== url ? page.finalUrl : null;
      return final
        ? { what: `Point links to ${shortUrl(final, site)} directly`, why: `${shortUrl(url, site)} redirects more than once before it loads, which slows visitors and search engines.`, ...html(`<a href="${escapeHtml(shortUrl(final, site))}">${escapeHtml(name)}</a>`) }
        : { what: "Point links straight to the page's final address", why: "It redirects more than once before it loads, which slows visitors and search engines." };
    }
    case "thin-content":
      return { what: "Add more useful text: what you offer, who it is for, prices and how to get in touch", why: page ? `It has ${plural(page.wordCount, "word", "words")}, too few for search engines to know what it offers.` : "It has too little text for search engines to know what it offers." };
    case "duplicate-content":
      return { what: "Rewrite this page's text so it is its own, or point its canonical link to the main version", why: "Its text matches another page, so search engines pick one and may hide the other." };
    case "missing-title":
      return { what: `Give the page a title of about 50 to 60 characters, starting with “${name}”`, why: "It has no title, which is what people read in search results before they click.", ...html(`<title>${escapeHtml(name)}</title>`) };
    case "title-too-long":
    case "title-too-short":
    case "duplicate-title":
      return { what: "Write a title of about 50 to 60 characters that says what this page offers", why: page?.title ? `Its title is “${page.title}” (${plural(page.title.length, "character", "characters")}).` : "Its title is missing or the wrong length." };
    case "missing-meta-description":
    case "meta-description-too-long":
    case "meta-description-too-short":
    case "duplicate-meta-description":
      return { what: "Write a description of about 120 to 155 characters that tells searchers why to click", why: page?.metaDescription ? `Its description is ${plural(page.metaDescription.length, "character", "characters")} long.` : "It has no description, so search engines pick some text for it." };
    case "slow-response":
      return { what: "Ask your web host to speed up how fast this page starts loading", why: page ? `It took ${page.responseMs} ms to start answering.` : "It is slow to start answering." };
    case "broken-page":
    case "server-error":
      return { what: "Fix this page or redirect it to a page that works", why: page ? `It ${statusText(page.status)}.` : "It doesn't load." };
    case "redirect-loop":
      return { what: "Fix the redirect so this page loads", why: "It redirects in a loop and never loads." };
    default:
      return { what: `Fix: ${title}`, why: "The website check found this on this page." };
  }
}

/**
 * Every change for the given problems, page by page: the pages in the order they first appear. `pages` (when not
 * empty) keeps only those pages. Returns the items and the codes the audit no longer finds.
 */
export function issueItems(audit: SiteAudit, codes: readonly string[], pages: readonly string[]): { items: IssueItem[]; open: string[]; fixed: string[] } {
  const keep = pages.length ? new Set(pages) : null;
  const byUrl = new Map(audit.pages.map((p) => [p.url, p]));
  const items: IssueItem[] = [];
  const open: string[] = [];
  const fixed: string[] = [];
  for (const code of codes) {
    const issue = audit.issues.find((i) => i.code === code);
    const at = (issue?.pages ?? []).filter((u) => !keep || keep.has(u));
    if (!issue || !at.length) {
      fixed.push(code);
      continue;
    }
    open.push(code);
    if (code === "broken-internal-link" && issue.links?.length) {
      for (const l of issue.links.filter((x) => !keep || keep.has(x.from)).slice(0, ISSUE_PAGES_MAX)) {
        const text = l.text ?? shortUrl(l.to, audit.url);
        items.push({ page: l.from, what: `Point the link “${text}” to a page that works, or remove it`, where: shortUrl(l.from, audit.url), why: `It goes to ${shortUrl(l.to, audit.url)}, which ${statusText(l.status)}.` });
      }
      continue;
    }
    for (const url of at.slice(0, ISSUE_PAGES_MAX)) {
      items.push({ page: url, where: shortUrl(url, audit.url), ...change(code, issue.title, url, byUrl.get(url), audit) });
    }
  }
  // Group by page: pages in the order they first appear.
  const order = [...new Set(items.map((i) => i.page))];
  return { items: order.flatMap((pg) => items.filter((i) => i.page === pg)), open, fixed };
}

/** The brief's items for a plan item without problem codes: its own steps, for the web person. */
export function taskItems(tasks: readonly string[], title: string): IssueItem[] {
  const name = title.replace(/[.!?]+$/, "");
  return tasks.map((t) => ({ page: "your website", what: t, where: "Your website", why: `From your growth plan: ${name}.` }));
}
