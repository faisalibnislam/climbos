// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// @climbos/seo: the site audit behind "Paste your URL".

export type {
  Severity,
  Issue,
  PageResult,
  SiteAudit,
  PageSpeed,
  AuditOptions,
  PageSpeedOptions,
  BrokenLink,
  PageContact,
} from "./types";
export { phoneDigits, phonesInText } from "./contact";
export { createDnsHostCheck, normaliseSiteUrl } from "./url-policy";
export { pinnedFetch } from "./pinned-fetch";
export { auditSite, SiteAuditError, type SiteAuditErrorCode } from "./audit";
export { pageSpeed } from "./pagespeed";
export { ISSUES, type IssueCode } from "./issues";
export { scoreSite, SEVERITY_WEIGHTS } from "./score";
export { extractPageElements, readPageElements, type PageElements, type PageForm, type FormField, type ReadPageOptions } from "./page-elements";
export {
  pageSpeedReport,
  parsePageSpeedReport,
  type PageSpeedReport,
  type SpeedCategory,
  type SpeedFinding,
  type SpeedItem,
} from "./pagespeed-report";
export { checkLinkStatus, type LinkCheckOptions } from "./link-check";
export { isCrawlableUrl } from "./url-policy";
// Real visitors' Core Web Vitals (Chrome UX Report) and Common Crawl's link rank (plan stage 2c items 6 and 7).
export {
  CRUX_CACHE_MS,
  CruxError,
  cruxHistory,
  cruxQuery,
  formatVital,
  originCandidates,
  pageSpeedField,
  parseCruxHistory,
  parseCruxRecord,
  parsePageSpeedField,
  passesCoreWebVitals,
  readCrux,
  siteOrigin,
  VITAL_LABEL,
  VITAL_METRICS,
  VITAL_THRESHOLDS,
  vitalRating,
  type CruxCache,
  type CruxRecord,
  type CruxReport,
  type CruxTrend,
  type FormFactor,
  type VitalMetric,
  type VitalReading,
} from "./crux";
export {
  buildRankIndex,
  DEFAULT_WEBGRAPH_RELEASE,
  fingerprint,
  newestRelease,
  rankCandidates,
  rankDirFromEnv,
  rankFileUrl,
  RankIndex,
  RankStore,
  reverseHost,
  sharedRankStore,
  type HostRank,
  type RankLevel,
  type RankLookup,
  type RankStatus,
} from "./cc-ranks";
export { checkSite, describeRank, SITE_METRIC_SETTINGS, siteDomain, type CruxRow, type RankRow, type SiteCheck, type SiteCheckDeps, type SiteMetricFlags } from "./site-metrics";
