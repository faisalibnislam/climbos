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
} from "./types";
export { createDnsHostCheck, normaliseSiteUrl } from "./url-policy";
export { pinnedFetch } from "./pinned-fetch";
export { auditSite, SiteAuditError, type SiteAuditErrorCode } from "./audit";
export { pageSpeed } from "./pagespeed";
export { ISSUES, type IssueCode } from "./issues";
export { scoreSite, SEVERITY_WEIGHTS } from "./score";
export { extractPageElements, readPageElements, type PageElements, type PageForm, type FormField, type ReadPageOptions } from "./page-elements";
