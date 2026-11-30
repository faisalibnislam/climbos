// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.

import type { PageFetchClass } from "./classify-fetch";
import type { PageContact } from "./contact";
import type { PageLink } from "./page-analyzer";

/** Everything the issue checks need about one fetched URL. */
export interface CrawledPage {
  /** URL as requested (normalized). */
  url: string;
  /** Final status after redirects; 0 when the request failed. */
  statusCode: number;
  finalUrl: string;
  fetchClass: PageFetchClass;
  /** [url, ...redirect targets]. Length 1 means no redirect. */
  redirectHops: string[];
  redirectLoop: boolean;
  /**
   * The final URL was already crawled as another page (or is off-site), so
   * this record only stands for the redirect and is not analysed.
   */
  aliasOnly: boolean;
  isHtml: boolean;
  responseTimeMs: number;
  title: string;
  metaDescription: string;
  h1s: string[];
  headingOrder: number[];
  wordCount: number;
  contentHash: string | null;
  javascriptShell: boolean;
  /** Resolved canonical URL (HTML first, then the Link header). */
  canonicalUrl: string | null;
  /** All canonical URLs the page declares (HTML tags and Link header), resolved. */
  canonicalUrls: string[];
  isIndexable: boolean;
  imagesTotal: number;
  imagesMissingAlt: number;
  links: PageLink[];
  inSitemap: boolean;
  /** Contact details the page shows (empty for pages that weren't analysed). */
  contact?: PageContact;
}

export interface DetectedIssue {
  issueType: string;
  pageUrl: string;
}
