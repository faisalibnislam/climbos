// Input types. Copied from @climbos/seo's public shapes on purpose so this
// package has no dependency on it; keep them in step if that package changes.

export type Severity = "critical" | "warning" | "notice";

export type Issue = {
  code: string;
  severity: Severity;
  title: string;
  description: string;
  howToFix: string;
  pages: string[];
  count: number;
};

export type SiteAudit = {
  url: string;
  startedAt: string;
  finishedAt: string;
  pages: { url: string; status: number }[];
  issues: Issue[];
  stats: { pagesCrawled: number; pagesWithIssues: number; score: number; stoppedBecause: string };
};

export type PageSpeed = {
  strategy: "mobile" | "desktop";
  performance: number | null;
  seo: number | null;
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
};

export type BusinessModel = "ecommerce" | "local_services" | "agency" | "saas" | "b2b" | "other";

export type BusinessProfile = {
  websiteUrl: string | null;
  businessModel: BusinessModel | null;
  offerings: string | null;
  customers: string | null;
  locations: string[];
  channels: string[];
  goal: string | null;
};

// Output types.

export type Effort = "low" | "medium" | "high";
export type Confidence = "low" | "medium" | "high";
export type PlanModule = "seo" | "cro" | "leads" | "content" | "local";

export type Evidence = {
  kind: "issue" | "pagespeed" | "profile";
  /** issue: the issue code; pagespeed: a PageSpeed field name; profile: a BusinessProfile field name. */
  ref: string;
  detail: string;
  pages?: string[];
  /**
   * The numbers in `detail`, recorded by code when the plan is built. AI
   * rewrites may only use these (and the numbers in the item's own why), never
   * numbers from site text or the owner's profile. Missing on plans built
   * before figures were recorded, which then allow no evidence numbers.
   */
  figures?: number[];
};

export type Impact = {
  metric: string;
  low: number;
  high: number;
  unit: "%" | "visits/month" | "leads/month";
};

export type PlanItem = {
  key: string;
  module: PlanModule;
  title: string;
  why: string;
  steps: string[];
  evidence: Evidence[];
  effort: Effort;
  impact: Impact;
  confidence: Confidence;
  costCredits: number;
  score: number;
  needsApproval: boolean;
};

export type Plan = {
  generatedAt: string;
  summary: string;
  items: PlanItem[];
  notes: string[];
};

export type BuildPlanInput = {
  audit: SiteAudit;
  profile: BusinessProfile;
  pageSpeed?: PageSpeed | null;
  now?: Date;
};
