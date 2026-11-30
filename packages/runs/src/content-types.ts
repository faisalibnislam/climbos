// Types for the content, ads, experiments and insights playbooks: what those
// actions read and change in a workspace (RunServices), and the read-only
// lookups their recipes make while planning (PlanData). Kept apart from
// types.ts so each module's additions stay in one place.

import type { DraftInput } from "./types";

// ---------------------------------------------------------------------------
// Social channels
// ---------------------------------------------------------------------------

/** The networks climbOS posts to (content_items.channels). */
export type SocialNetwork = "linkedin" | "x" | "facebook" | "instagram" | "threads" | "bluesky";
export const SOCIAL_NETWORKS: readonly SocialNetwork[] = ["linkedin", "x", "facebook", "instagram", "threads", "bluesky"];

export const NETWORK_LABELS: Record<SocialNetwork, string> = {
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  threads: "Threads",
  bluesky: "Bluesky",
};

/**
 * Longest text climbOS writes per network, a little under each network's own
 * limit (packages/social/src/rules.ts: LinkedIn 3,000, X 280 weighted,
 * Facebook 63,206, Threads 500, Bluesky 300).
 */
export const NETWORK_MAX: Record<SocialNetwork, number> = { linkedin: 1300, x: 260, facebook: 1300, instagram: 1300, threads: 480, bluesky: 280 };

// ---------------------------------------------------------------------------
// Customer insights (feedback)
// ---------------------------------------------------------------------------

export type FeedbackItem = {
  id: string;
  source: string;
  author: string | null;
  /** Stars, 1–5 (0 for none). */
  rating: number | null;
  text: string;
  /** When the customer gave it (ISO). */
  createdAt: string;
  /** -1…1, as stored by the analysis. */
  sentiment: number | null;
};

export type FeedbackStats = {
  total: number;
  /** Source "review". */
  reviews: number;
  positive: number;
  negative: number;
  /** The newest feedback's date (ISO), or null. */
  latest: string | null;
};

export type FeedbackQuery = {
  /** positive: sentiment ≥ 0.05 or 4+ stars; negative: ≤ -0.05 or 1–2 stars; reviews: source "review". */
  kind: "positive" | "negative" | "reviews" | "all";
  limit: number;
  /** Only feedback from the last this-many days. */
  days?: number;
  /** Only these rows. */
  ids?: string[];
};

export type ComplaintTheme = {
  key: string;
  label: string;
  /** Items that mention it. */
  count: number;
  /** Mentions that read as negative. */
  negative: number;
  /** count / all items analysed. */
  share: number;
  /** Mean per-mention sentiment, -1…1. */
  sentiment: number;
  /** Example quotes, most negative first. */
  quotes: { id: string; text: string }[];
};

export type FeedbackAnalysisResult = {
  /** Items analysed (the last 12 months, at most 5,000). */
  analysed: number;
  negative: number;
  /** Themes in the window asked for, most complained about first. */
  themes: ComplaintTheme[];
  /** Questions customers asked, most recent first (sentences ending in "?"). */
  questions: string[];
};

export interface InsightsService {
  stats(): Promise<FeedbackStats>;
  /** Feedback, newest first. */
  feedback(q: FeedbackQuery): Promise<FeedbackItem[]>;
  /**
   * Runs the existing analysis (@climbos/insights: sentiment and themes, no
   * external AI) over the last 12 months, stores it the way Customer insights
   * does, and returns the themes of the last `days`.
   */
  analyse(days: number): Promise<FeedbackAnalysisResult>;
}

// ---------------------------------------------------------------------------
// Content calendar
// ---------------------------------------------------------------------------

export type ContentDraft = {
  title: string;
  body: string;
  kind: "social" | "blog";
  channels: SocialNetwork[];
  /** Shorter versions for networks with small limits. */
  channelText: Partial<Record<SocialNetwork, string>>;
  /** ISO time; null for an unscheduled draft. */
  scheduledAt: string | null;
};

export interface ContentService {
  /** Social accounts connected to the workspace. */
  channels(): Promise<{ network: SocialNetwork; status: "connected" | "error" }[]>;
  /** The run starter's time zone (Settings), or null for UTC. */
  timeZone(): Promise<string | null>;
  /** Times already taken by planned or scheduled posts in [from, to). */
  taken(from: string, to: string): Promise<string[]>;
  /** A draft in the calendar (never scheduled: only an approval schedules a post). */
  create(post: ContentDraft): Promise<{ id: string }>;
  /** request_content_publish: one approval per post, each editable in Content. */
  requestPublish(contentId: string): Promise<{ approvalId: string }>;
}

// ---------------------------------------------------------------------------
// Ads
// ---------------------------------------------------------------------------

export type AdAccountSummary = {
  id: string;
  platform: "meta" | "google";
  name: string;
  currency: string;
  /** This calendar month's whole-account spend, in the account's currency (minor units). */
  monthSpentMinor: number;
  /** The last 30 days' spend (minor units). */
  last30Minor: number;
  syncedAt: string | null;
  syncError: string | null;
};

export type AdsOverview = {
  accounts: AdAccountSummary[];
  cap: { minor: number; currency: string } | null;
  /** Live climbOS campaigns and their daily budgets added up, per currency. */
  live: { count: number; dailyMinor: Record<string, number> };
  /** Why spend couldn't be read (new launches wait), or null. */
  spendUnknown: string | null;
};

export interface AdsService {
  overview(): Promise<AdsOverview>;
  /** set_ad_spend_cap as the run's starter (owners set or raise; editors may only lower). */
  setCap(capMinor: number, currency: string): Promise<{ previous: { minor: number; currency: string } | null }>;
  /** The starter's "Ads" notification settings (the guard's alerts). */
  alerts(): Promise<{ email: boolean; push: boolean }>;
  setAlerts(on: { email: boolean; push: boolean }): Promise<void>;
}

// ---------------------------------------------------------------------------
// Experiments and landing pages
// ---------------------------------------------------------------------------

export type LandingPageSummary = {
  id: string;
  slug: string;
  title: string;
  status: "draft" | "published";
  /** Views and form responses in the last 30 days. */
  views: number;
  responses: number;
  /** The offer as the page states it now (first Hero's subheadline and button), or null. */
  offer: string | null;
};

export type LandingPageDoc = LandingPageSummary & { data: unknown; seoTitle: string | null; seoDescription: string | null; themeColor: string };

export type NewExperiment = {
  name: string;
  hypothesis: string;
  metricName: string;
  unitName: string;
  variations: { key: string; name: string; weight: number }[];
  /** Percent (4 = 4%), as the Experiments form stores it. */
  baselineValue: number | null;
  /** Relative change to detect (0.2 = 20%). */
  mde: number | null;
  dailyUnits: number | null;
  plannedUnitsPerVariation: number | null;
  plannedDays: number | null;
  decisionRule: string;
};

export interface ExperimentsService {
  /** The workspace's climbOS landing pages, most visited first. */
  pages(): Promise<LandingPageSummary[]>;
  page(id: string): Promise<LandingPageDoc | null>;
  /** The workspace's address prefix for pages, e.g. "/p/bright". */
  pagePrefix(): Promise<string>;
  /** A draft landing page; the slug gets a number when it's taken. */
  createPage(input: { slug: string; title: string; data: unknown; themeColor: string; seoTitle: string | null; seoDescription: string | null }): Promise<{ id: string; slug: string }>;
  /** request_page_publish: the owner or an editor approves before it goes live. */
  requestPagePublish(pageId: string): Promise<{ approvalId: string }>;
  createExperiment(input: NewExperiment): Promise<{ id: string }>;
  /** request_experiment_start. */
  requestStart(experimentId: string): Promise<{ approvalId: string }>;
}

// ---------------------------------------------------------------------------
// Copy written by AI during a run (posts, stories, review replies, offers)
// ---------------------------------------------------------------------------

export type CopyKind = "post" | "blog" | "story" | "review_reply" | "offer_headline";

export type CopyInput = {
  kind: CopyKind;
  sender: DraftInput["sender"];
  /** What it's about: a theme, a customer's question, the offer. */
  topic: string;
  /** A customer's words (stories, replies): quoted exactly, never reworded. */
  quote?: { text: string; author: string | null; rating: number | null } | null;
  /** The only link the copy may use. */
  link?: string | null;
  /** Longest body allowed. */
  maxLength: number;
};

export type Copy = { title: string; body: string; ai: boolean };

export type CopyOutcome = { ok: true; copy: Copy } | { ok: false; reason: string; credits?: boolean };

export interface CopyService {
  /** Writes one piece with AI (one credit, paid from the run's reservation). */
  write(input: CopyInput): Promise<CopyOutcome>;
}

// ---------------------------------------------------------------------------
// Planning lookups (the web implements them with the member's own session)
// ---------------------------------------------------------------------------

export interface InsightsPlanData {
  stats(): Promise<FeedbackStats>;
  feedback(q: FeedbackQuery): Promise<FeedbackItem[]>;
}

export interface AdsPlanData {
  overview(): Promise<AdsOverview>;
}

export interface ExperimentsPlanData {
  pages(): Promise<LandingPageSummary[]>;
}
