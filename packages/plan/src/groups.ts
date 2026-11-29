// How audit issues are grouped into actions an owner can take.
// One group becomes at most one plan item; codes not listed in any group
// become their own low-confidence item (see build.ts).

import { CREDITS_PER_PAGE, IMPACT } from "./constants";
import type { Confidence, PlanModule } from "./types";

/** quick: one setting or account change; perPage: work grows with each page; technical: a developer job. */
export type EffortKind = "quick" | "perPage" | "technical";

export type IssueGroup = {
  key: string;
  module: PlanModule;
  codes: readonly string[];
  title: string;
  /** Plain-English reason. `pages` is already phrased, e.g. "3 of the 24 pages we checked". */
  why: (pages: string, plural: boolean) => string;
  steps: readonly string[];
  impact: keyof typeof IMPACT;
  metric: string;
  confidence: Confidence;
  effortKind: EffortKind;
  creditsPerPage: number;
};

export const ISSUE_GROUPS: readonly IssueGroup[] = [
  {
    key: "seo-broken-pages",
    module: "seo",
    codes: ["broken-page", "server-error", "redirect-loop", "broken-internal-link"],
    title: "Fix pages that don't load",
    why: (p, pl) =>
      `${p} ${pl ? "fail" : "fails"} to load or ${pl ? "link" : "links"} to a page that doesn't. Visitors who reach a dead end leave, and Google stops showing those pages.`,
    steps: [
      "Open each page in the list and check that it loads.",
      "Bring back any page that was removed by mistake, or point its old address to the closest live page.",
      "Update or remove links that lead to missing pages.",
    ],
    impact: "brokenPages",
    metric: "visits from search",
    confidence: "high",
    effortKind: "technical",
    creditsPerPage: 0,
  },
  {
    key: "seo-titles-descriptions",
    module: "seo",
    codes: [
      "missing-title",
      "title-too-long",
      "title-too-short",
      "duplicate-title",
      "missing-meta-description",
      "meta-description-too-long",
      "meta-description-too-short",
      "duplicate-meta-description",
    ],
    title: "Fix page titles and descriptions",
    why: (p, pl) =>
      `${p} ${pl ? "have titles or descriptions" : "has a title or description"} that are missing, the wrong length or repeated. They are what people read in Google before they click, so clear ones bring more visits.`,
    steps: [
      "Give each page its own title of about 50 to 60 characters that says what the page offers.",
      "Write a description of about 120 to 155 characters that tells people why to click.",
      "Put your main service or product and your town near the start where it fits.",
    ],
    impact: "titles",
    metric: "clicks from search",
    confidence: "medium",
    effortKind: "perPage",
    creditsPerPage: CREDITS_PER_PAGE.titles,
  },
  {
    key: "seo-indexing",
    module: "seo",
    codes: ["noindex", "canonical-conflict"],
    title: "Check pages hidden from Google",
    why: (p, pl) =>
      `${p} ${pl ? "tell" : "tells"} Google not to show ${pl ? "them" : "it"}, or ${pl ? "point" : "points"} Google to a different page. If that isn't on purpose, ${pl ? "they" : "it"} can't bring you any search visits.`,
    steps: [
      "Look at each page in the list and decide if it should appear in Google.",
      "Remove the \"noindex\" setting in your website builder from pages that should show up.",
      "Make sure each page's main address (canonical) points to itself unless it really is a copy.",
    ],
    impact: "indexing",
    metric: "visits from search",
    confidence: "low",
    effortKind: "quick",
    creditsPerPage: 0,
  },
  {
    key: "content-thin-duplicate",
    module: "content",
    codes: ["thin-content", "duplicate-content"],
    title: "Add useful, original text to thin pages",
    why: (p, pl) =>
      `${p} ${pl ? "have" : "has"} very little text or the same text as another page. Pages like this rarely show up in Google, and visitors don't get enough to decide.`,
    steps: [
      "Add the details customers ask about: what it is, who it's for, price or how to get a quote, and what happens next.",
      "Rewrite copied text so each page says something of its own.",
      "Merge pages that cover the same thing into one stronger page.",
    ],
    impact: "content",
    metric: "visits from search",
    confidence: "medium",
    effortKind: "perPage",
    creditsPerPage: CREDITS_PER_PAGE.content,
  },
  {
    key: "seo-internal-links",
    module: "seo",
    codes: ["orphan-page", "no-outgoing-links"],
    title: "Link your pages to each other",
    why: (p, pl) =>
      `${p} ${pl ? "have" : "has"} no links to or from the rest of your site. Google and visitors find pages by following links, so these are easy to miss.`,
    steps: [
      "Add a link to each listed page from a related page or your menu.",
      "On each listed page, link to one or two related pages and to your contact page.",
    ],
    impact: "internalLinks",
    metric: "visits from search",
    confidence: "medium",
    effortKind: "perPage",
    creditsPerPage: 0,
  },
  {
    key: "seo-headings",
    module: "seo",
    codes: ["missing-h1", "multiple-h1", "heading-order-skip"],
    title: "Give each page one clear main heading",
    why: (p, pl) =>
      `${p} ${pl ? "have" : "has"} a missing, repeated or out-of-order heading. A clear main heading helps visitors and Google see what the page is about.`,
    steps: [
      "Give each page one main heading that says what the page is about.",
      "Use smaller headings in order underneath it to break up the text.",
    ],
    impact: "headings",
    metric: "visits from search",
    confidence: "low",
    effortKind: "perPage",
    creditsPerPage: 0,
  },
  {
    key: "seo-image-alt",
    module: "seo",
    codes: ["images-missing-alt"],
    title: "Describe your images",
    why: (p, pl) =>
      `${p} ${pl ? "have" : "has"} images with no description. Descriptions help people using screen readers and help your images show up in Google Images.`,
    steps: [
      "Add a short description to each image that says what it shows.",
      "Skip descriptions for purely decorative images.",
    ],
    impact: "altText",
    metric: "visits from search",
    confidence: "low",
    effortKind: "perPage",
    creditsPerPage: CREDITS_PER_PAGE.altText,
  },
  {
    key: "seo-redirects",
    module: "seo",
    codes: ["redirect-chain"],
    title: "Shorten redirect chains",
    why: (p, pl) =>
      `${p} ${pl ? "send" : "sends"} visitors through more than one redirect before the page opens. Each hop adds waiting time.`,
    steps: [
      "Point each old address straight to the final page in one step.",
      "Update links on your site to use the final address.",
    ],
    impact: "redirects",
    metric: "visits from search",
    confidence: "medium",
    effortKind: "technical",
    creditsPerPage: 0,
  },
];

/** Issue codes handled by the speed item rather than a group above. */
export const SPEED_CODES: readonly string[] = ["slow-response"];

/** Issue codes that say something is wrong with a product page's content. */
export const PRODUCT_PAGE_CODES: readonly string[] = [
  "thin-content",
  "duplicate-content",
  "images-missing-alt",
  "missing-meta-description",
  "duplicate-meta-description",
  "missing-h1",
];
