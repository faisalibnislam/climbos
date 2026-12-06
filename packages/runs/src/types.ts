// "Make it happen": the shared types of the run engine.
//
// A playbook (packages/plan/src/advisor/playbooks.ts) maps to a recipe: an
// ordered list of typed actions from the action catalog (./actions). Recipes
// and actions are code written by the climbOS team; the model only fills a
// recipe's parameters (kinds of business, places, names, an email angle), and
// those are validated and clamped by the recipe's own zod schema.
//
// Everything a run does to the workspace goes through RunServices, so the
// worker implements it against the database and tests inject fakes.

import type { z } from "zod";
import type { Company } from "@climbos/leads";
import type { ScoreProfile } from "@climbos/leads/score";
import type { AdsPlanData, AdsService, ContentService, CopyService, ExperimentsPlanData, ExperimentsService, InsightsPlanData, InsightsService } from "./content-types";

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/**
 * draft: planned, waiting for the owner to check it and press Start.
 * queued / running: on the worker. needs_input: paused for the owner mid-run.
 * done / failed / cancelled: finished (credits settled). undone: "Undo this run".
 */
export type RunStatus = "draft" | "queued" | "running" | "needs_input" | "done" | "failed" | "cancelled" | "undone";

export const RUN_STATUSES: readonly RunStatus[] = ["draft", "queued", "running", "needs_input", "done", "failed", "cancelled", "undone"];

/** What the run screen and plan items show. */
export type RunDisplayState = "planning" | "needs_input" | "running" | "waiting_approval" | "done" | "failed" | "cancelled" | "undone";

// ---------------------------------------------------------------------------
// Inputs the owner gives (rendered generically by the run screen)
// ---------------------------------------------------------------------------

export type InputKind =
  /** One of `options` (radio). Value: string. */
  | "choice"
  /** Any of `options`, plus "+ add" when allowAdd. Value: string[]. */
  | "multi"
  /** Short text. Value: string. */
  | "text"
  /** Longer text. Value: string. */
  | "longtext"
  /** A whole number between min and max. Value: number. */
  | "number"
  /** Money the owner sets (ads, later playbooks). Value: whole minor units (cents). */
  | "budget"
  /** A CSV upload through the import flow. Value: FileInputValue. */
  | "file"
  /** A one-click connection (Gmail/Outlook, Shopify, Search Console…). Not stored in params. */
  | "connection"
  /** A date (YYYY-MM-DD). Value: string. */
  | "date"
  /** One decision per row (a deal, a client, a prospect). Value: Record<rowId, string>. */
  | "rows";

export type InputOption = { value: string; label: string; detail?: string };

export type ConnectionProvider =
  | "gmail"
  | "outlook"
  | "shopify"
  | "search_console"
  | "woocommerce"
  | "stripe"
  | "livoform"
  // Content, ads and insights playbooks: ad accounts and social accounts (connections.provider).
  | "meta_ads"
  | "google_ads"
  | "social_linkedin"
  | "social_x"
  | "social_facebook"
  | "social_instagram"
  | "social_threads"
  | "social_bluesky";

export type InputRow = { id: string; label: string; detail?: string };

export type InputSpec = {
  /** The top-level params key this input fills (connections use their own key). */
  key: string;
  kind: InputKind;
  label: string;
  help?: string;
  required?: boolean;
  /** The planner guessed this from the business profile or website: ask the owner to confirm. */
  guessed?: boolean;
  options?: InputOption[];
  /** multi: the owner may add their own values. */
  allowAdd?: boolean;
  /** number and budget bounds; multi: most values. */
  min?: number;
  max?: number;
  unit?: string;
  /** budget: ISO currency. */
  currency?: string;
  /** file: what to upload. */
  accept?: "csv";
  /** file: the rows are the business's own customers or clients (imported as consumers who are customers, unless the file says otherwise). */
  customers?: boolean;
  /** file: also read a date column (last visit, last order, sign-up) into params.dates ({ email: YYYY-MM-DD }) and params.dateColumn. */
  dates?: boolean;
  /** connection: any one of these satisfies it. */
  providers?: ConnectionProvider[];
  /** rows: one line per thing, each with a choice of rowOptions, or a date when rowKind is "date". */
  rows?: InputRow[];
  rowOptions?: InputOption[];
  rowKind?: "choice" | "date";
  /** "plan" (before Start, the default) or "run" (the run pauses and asks). */
  phase?: "plan" | "run";
  /** Run-phase questions: the preselected answer. */
  value?: unknown;
};

/** A CSV the owner uploaded for a run: held as a lead_import_batches row until the run imports it. */
export type FileInputValue = {
  batchId: string;
  filename: string;
  rows: number;
  /** Header names, for picking a column. */
  columns: string[];
};

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

export type PlanFacts = {
  workspace: { id: string; name: string; slug: string };
  profile: {
    website: string | null;
    businessModel: string | null;
    offerings: string | null;
    customers: string | null;
    locations: string[];
    goal: string | null;
    /** The business's name for customers (sender name in Business profile). Optional: older callers leave it out. */
    name?: string | null;
    /** The postal address in Business profile. */
    address?: string | null;
  };
  /** The latest finished website audit, in numbers (null when there is none). Optional: older callers leave it out. */
  audit?: PlanAudit | null;
  /** Lead targets from Leads settings. */
  leadTargets: { categories: string[]; locations: string[] };
  /** Connected providers. */
  connections: Partial<Record<ConnectionProvider, "connected" | "error">>;
  /** The workspace uses its own AI key, so AI costs no credits. */
  ownAiKey: boolean;
  /** The recommendation the run comes from, when there is one. */
  recommendation: { title: string; why: string; steps: string[]; question: string | null } | null;
  /** The latest website audit's top fixes. */
  auditItems: { title: string; why: string }[];
  /** The growth plan item the run comes from (Make it happen on a website-check item; plan-items.ts). */
  planItem?: PlanItemFacts | null;
  counts: {
    companies: number;
    contactsWithEmail: number;
    openDeals: number;
    /** Feedback in Customer insights (content and insights playbooks). */
    feedback?: number;
    /** climbOS landing pages (experiments playbook). */
    landingPages?: number;
  };
};

/** A growth plan item as the planner sees it: what it is and what the website check found for it. */
export type PlanItemFacts = {
  id: string;
  /** plan_items.key, e.g. "seo-headings" or "issue-noindex". */
  key: string;
  title: string;
  /** The check's problem codes behind it (from its evidence), in order. */
  codes: string[];
  /** The pages its evidence names (empty: every page with those problems). */
  pages: string[];
  /** Its own steps, for items without problem codes. */
  steps: string[];
};

/** The latest site audit as the planner sees it: counts only. */
export type PlanAudit = {
  url: string;
  /** ISO time it finished. */
  finishedAt: string;
  pagesCrawled: number;
  /** Issue codes with how often each was found and on how many pages. */
  issues: { code: string; count: number; pages: number }[];
  /** The home page's PageSpeed on phones, when it was measured. */
  mobile: { performance: number | null; lcpMs: number | null } | null;
};

export type DealSummary = {
  id: string;
  title: string;
  stage: "lead" | "qualified" | "booked" | "won" | "lost";
  companyId: string | null;
  companyName: string | null;
  contactId: string | null;
  contactName: string | null;
  email: string | null;
  idleDays: number;
  /** expected_close_on, YYYY-MM-DD. */
  closeOn: string | null;
};

export type ProspectSummary = {
  companyId: string;
  name: string;
  website: string | null;
  fitScore: number | null;
  stage: DealSummary["stage"] | null;
  enriched: boolean;
  /** People with a usable work email. */
  contactsWithEmail: number;
  /** Buying intent, 0..100 (null: no signals). Optional so older stored runs still read. */
  intentScore?: number | null;
  /** Why, in one line: "Raised $5M 12 days ago · Hiring 3 sales roles". */
  intentReasons?: string | null;
};

/** Read-only lookups a recipe may make while planning (the web implements them with the member's own session). */
export interface PlanData {
  /** Open deals with no change for at least idleDays, oldest first. */
  stalledDeals(idleDays: number, limit: number): Promise<DealSummary[]>;
  /** Companies by fit score, with their pipeline stage. */
  prospects(limit: number): Promise<ProspectSummary[]>;
  /** Won deals: current clients. */
  clients(limit: number): Promise<DealSummary[]>;
  /** Who a journey with this audience could reach (journey_audience_count). */
  journeyAudience(spec: AudienceSpec): Promise<AudienceCount>;
  /** Landing pages, the website audit and feedback quotes (pages recipes). Optional: absent means none. */
  pages?: PagesPlanData;
  /** The connected store's synced numbers (money recipes). */
  money?: MoneyPlanData;
  /** Customer insights, ads and landing pages (content, ads, experiments and insights playbooks). */
  insights?: InsightsPlanData;
  ads?: AdsPlanData;
  experiments?: ExperimentsPlanData;
}

export type PlanContext = { facts: PlanFacts; data: PlanData; now: Date };

/** What the planner's model may fill for a recipe; the recipe merges and clamps it. */
export type PlannerSpec<P> = {
  schema: z.ZodType;
  /** What to fill, in plain words, for the model. */
  instructions: string;
  /** Merges the model's (already checked) answer into the defaults. Returns the params and the keys it guessed. */
  apply(answer: unknown, defaults: P): { params: P; guessed: string[] };
};

// ---------------------------------------------------------------------------
// Steps and actions
// ---------------------------------------------------------------------------

export type StepSpec = {
  /** Unique within the recipe; later steps read this step's output by it. */
  id: string;
  /** An action key from the catalog, e.g. "leads.find". */
  action: string;
  params: unknown;
};

export type Estimate = {
  /** All credits the step may use. */
  credits: number;
  /** The part of `credits` that is AI (free on the workspace's own key). */
  aiCredits: number;
  seconds: number;
  /** One plain line for the preview: what this step will do, with real numbers. */
  text: string;
  /** True when the step prepares messages or spending that wait in Approvals. */
  approval?: boolean;
  counts?: Record<string, number>;
};

/** now: the plan's clock (age checks such as "audit under 7 days old"); the real clock when left out. */
export type EstimateContext = { facts: PlanFacts; now?: Date };

/** Kinds of things a run makes, recorded as they are made so the run can be undone. */
export type ItemKind =
  | "list"
  | "list_member"
  | "company"
  | "contact"
  | "deal"
  | "deal_stage"
  | "outreach_batch"
  | "partner"
  | "referral_link"
  | "merge"
  | "fix_brief"
  | "note"
  /** A journey (draft until approved); ref is the journey id. */
  | "journey"
  /** The people a run added to a journey; ref is the journey id. */
  | "journey_enrollments"
  /** A new draft of a climbOS landing page (ref: the playbook_page_drafts id that keeps the old draft). */
  | "page_draft"
  /** A climbOS landing page the run changed (links, title): undo puts the old values back while the page is unchanged since. */
  | "page_edit"
  // Content, ads, experiments and insights playbooks.
  | "content_item"
  | "landing_page"
  | "experiment"
  | "ad_spend_cap"
  | "notification_pref";

export type NewItem = {
  kind: ItemKind;
  /** The row id (or "list:company" for list_member). */
  ref: string;
  label: string;
  /** Path under /app/<slug>, e.g. "leads/lists". */
  link?: string;
  /** What undo needs (e.g. the stage a deal was in). */
  undo?: Record<string, unknown>;
  /** False for things that can't be undone (merges, sent emails). Default true. */
  reversible?: boolean;
};

/**
 * A "fix brief": exact instructions for a change on a site the owner controls
 * but climbOS can't edit (what, where, why, code), ready to email to their web
 * person in one click. Later playbooks (pages, speed, search) produce these.
 */
export type FixBrief = {
  /** fix (the default): changes for the web person. copy: ready-to-copy text, a Copy button per item. report: what climbOS found, to read and share. */
  kind?: "fix" | "copy" | "report";
  title: string;
  /** One sentence: why this matters. */
  summary: string;
  items: { what: string; where: string; why: string; snippet?: string; language?: string; /** A path under /app/<slug>. */ href?: string }[];
};

export type ActionResult<O> = {
  output: O;
  /** One plain line for the result: what was done, with real numbers. */
  summary: string;
  briefs?: FixBrief[];
};

/** Thrown by ctx.ask(): the run pauses for the owner, then this step runs again with the answer. */
export class NeedInput extends Error {
  override name = "NeedInput";
  constructor(readonly spec: InputSpec) {
    super(`Waiting for the owner: ${spec.label}`);
  }
}

export type RunInfo = {
  id: string;
  workspaceId: string;
  slug: string;
  startedBy: string;
  recommendationId: string | null;
  /** A weekly repeat of an earlier run. */
  scheduled: boolean;
};

export type ActionContext = {
  run: RunInfo;
  services: RunServices;
  /** Earlier steps' outputs, by step id. */
  outputs: Record<string, unknown>;
  /** Answers the owner gave to mid-run questions, by input key. */
  answers: Record<string, unknown>;
  /** Records something the run made, at once (for undo and the result page). */
  record(item: NewItem): Promise<void>;
  /** Reports progress within this step (percent is of the step). */
  progress(detail: string, percent?: number): void;
  /** Pauses the run for the owner (throws NeedInput) unless `spec.key` was already answered; returns the answer. */
  ask<T = unknown>(spec: InputSpec): T;
  now(): Date;
  signal?: AbortSignal;
};

export type ActionDef<P = unknown, O = unknown> = {
  key: string;
  /** What the action does, for the catalog docs. */
  title: string;
  /** Validates and clamps the step's params. */
  params: z.ZodType<P>;
  estimate(params: P, ctx: EstimateContext): Estimate;
  run(params: P, ctx: ActionContext): Promise<ActionResult<O>>;
};

export type Recipe<P = Record<string, unknown>> = {
  /** The playbook key, e.g. "build-nearby-business-list". */
  key: string;
  title: string;
  /** Validates and clamps everything (owner edits, model answers, stored params). */
  params: z.ZodType<P>;
  /** Parameters without AI: from the profile, lead targets and the workspace's data. */
  defaults(ctx: PlanContext): Promise<P>;
  /** Re-reads the workspace after the owner changed something (e.g. a new idle threshold), keeping their choices. */
  refresh?(params: P, ctx: PlanContext): Promise<P>;
  planner?: PlannerSpec<P>;
  /** What the run screen asks for and lets the owner change. */
  inputs(params: P, facts: PlanFacts, guessed: readonly string[]): InputSpec[];
  steps(params: P): StepSpec[];
  /** Offer "Do this every week" on the result. */
  repeatable?: boolean;
  /** The params a weekly repeat runs with (e.g. only companies not already in leads). */
  weekly?(params: P): P;
  /** One line under "Do this every week": what each repeat does. */
  weeklyNote?: string;
  /** A guided checklist the owner ticks (no worker run): the fallback for playbooks without a recipe yet. */
  checklist?: boolean;
};

// ---------------------------------------------------------------------------
// Services: everything a run does to the workspace
// ---------------------------------------------------------------------------

export type CompanySummary = {
  id: string;
  name: string;
  website: string | null;
  domain: string | null;
  category: string | null;
  city: string | null;
  fitScore: number | null;
  /** Buying intent, 0..100 (null: no signals). */
  intentScore?: number | null;
  enriched: boolean;
  /** Has a phone, an email or a website (enrichment adds the rest). */
  hasDetails: boolean;
  contactsWithEmail: number;
};

export type BatchItem = { itemId: string; contactId: string; companyId: string | null; email: string; name: string | null; firstName: string | null; role: string | null };

export type CompanyFacts = {
  companyId: string;
  name: string;
  website: string | null;
  category: string | null;
  city: string | null;
  /** Short, factual things climbOS knows: site title, tools they use, open roles, recent changes. */
  facts: string[];
};

export type DraftInput = {
  kind: "prospect" | "follow_up" | "check_in" | "partner_intro";
  /** Who writes: the business. */
  sender: { business: string; offerings: string | null; customers: string | null; website: string | null };
  recipient: { firstName: string | null; role: string | null; company: CompanyFacts };
  /** The owner's angle, in their words. */
  angle: string;
  /** Extra context: the deal's title, the renewal date, the referral link. */
  extra?: Record<string, string>;
};

export type Draft = { subject: string; body: string; ai: boolean };

export type DraftOutcome = { ok: true; draft: Draft } | { ok: false; reason: string; credits?: boolean };

export interface LeadsService {
  scoreProfile(): Promise<ScoreProfile>;
  /** One map/web search (cached by the worker for 7 days). */
  search(q: { category: string; place: string; limit: number }, onProgress?: (detail: string) => void): Promise<{ companies: Company[]; notice?: string }>;
  /** Whether each candidate is already in the workspace's leads (same domain, or same name). */
  existing(candidates: { domain: string | null; name: string }[]): Promise<boolean[]>;
  /** Saves companies (skipping ones already there): per row, its company id and whether it was new, or null when it couldn't be saved. */
  addCompanies(rows: Company[]): Promise<({ id: string; created: boolean } | null)[]>;
  /** A static list with that name (reused when it exists). */
  list(name: string): Promise<{ id: string; created: boolean }>;
  /** Adds companies to a list; returns the ones newly added. */
  addToList(listId: string, companyIds: string[]): Promise<string[]>;
  enrich(companyIds: string[], onProgress?: (done: number, total: number) => void): Promise<{ done: number; failed: number; skipped: number }>;
  /** Re-scores companies from what is stored. */
  rescore(companyIds: string[]): Promise<void>;
  companies(ids: string[]): Promise<CompanySummary[]>;
  /** Imports an uploaded CSV (lead_import_batches) as the run's owner. */
  importBatch(batchId: string): Promise<{ importId: string; added: number; skipped: number; companyIds: string[]; contacts: { id: string; email: string | null; companyId: string | null }[] }>;
  /** Merges sure duplicates (same domain, same email) that involve the given companies or contacts into the older row. */
  mergeDuplicates(scope: { companyIds: string[]; contactIds: string[] }): Promise<{ keep: string; merged: string[]; kind: "company" | "contact"; label: string }[]>;
}

export interface PipelineService {
  /** Companies (of those given) with an open deal (not won or lost). */
  openDeals(companyIds: string[]): Promise<Set<string>>;
  createDeals(rows: { companyId: string; contactId?: string | null; title: string }[]): Promise<{ id: string; companyId: string; title: string }[]>;
  deals(ids: string[]): Promise<DealSummary[]>;
  /** Moves a deal; returns the stage it was in, or null when it's gone. */
  setStage(dealId: string, stage: DealSummary["stage"]): Promise<{ previous: DealSummary["stage"] } | null>;
}

export interface OutreachService {
  /** Why outreach can't be prepared right now (no connected Gmail or Outlook, no postal address), or null. Checked before anything is made. */
  sendingProblem(): Promise<string | null>;
  /**
   * A draft batch for these companies (one person each: the given contact, or
   * the best one there), through create_outreach_batch so every safeguard
   * applies. Null when nobody can be emailed.
   */
  createBatch(input: { name: string; companies: { companyId: string; contactId?: string | null }[] }): Promise<{ batchId: string; listId: string; items: BatchItem[] } | null>;
  setSteps(batchId: string, steps: { subject: string; body: string }[]): Promise<void>;
  /** A person's own first email; sendAfter holds it until then. */
  setMessage(itemId: string, message: { subject: string; body: string }, sendAfter?: string | null): Promise<void>;
  /** One approval for the whole batch. */
  requestApproval(batchId: string): Promise<{ approvalId: string }>;
  companyFacts(companyIds: string[]): Promise<CompanyFacts[]>;
}

export interface PartnersService {
  createPartner(input: { name: string; email: string | null; website: string | null; niche: string | null; location: string | null }): Promise<{ id: string }>;
  /** A tracked referral link for a partner; returns its code and public URL. */
  createReferralLink(input: { partnerId: string; destination: string; label: string; prefix: string }): Promise<{ id: string; code: string; url: string }>;
}

export interface DraftService {
  /** Writes one personal email with AI (paid from the run's reserved credits). */
  draft(input: DraftInput): Promise<DraftOutcome>;
  /** Writes one journey email with AI (paid from the run's reserved credits). Missing: templates only. */
  journeyEmail?(input: JourneyDraftInput): Promise<DraftOutcome>;
}

// ---------------------------------------------------------------------------
// Journeys
// ---------------------------------------------------------------------------

export type JourneyKind = "welcome" | "abandoned_cart" | "replenishment" | "win_back" | "review_request" | "custom";

/** Who a journey is for (journey_audience_rows in 20261130230000_pb_journeys.sql). */
export type AudienceSpec = {
  /** customers: consent "customer" or a won deal. enquiries: Livoform or landing page forms, or an open deal at Lead or Qualified. lapsed: the store segments' lapsed customers. all: everyone. */
  sources: ("customers" | "enquiries" | "lapsed" | "all")[];
  /** Only people added (or whose deal was won or made) in the last N days. */
  withinDays?: number | null;
  /** These addresses too (an uploaded list). */
  emails?: string[];
  /** Leave out people with a low rating or negative feedback in the last year. */
  excludeComplaints?: boolean;
  /** Leave out people with a deal at Booked. */
  excludeBooked?: boolean;
};

export type AudienceCount = {
  /** People the audience matches. */
  matched: number;
  /** Of those, people who can get emails and aren't in the journey yet. */
  eligible: number;
  already: number;
  complaints: number;
  booked: number;
  /** Why the rest can't get emails, most common first. */
  blocked: { reason: string; count: number }[];
  /** The store's customer segments, when there are any: lapsed customers in all, and when they were built. */
  store: { at: string; lapsed: number } | null;
};

export type JourneyStepDraft = { waitHours: number; subject: string; body: string; condition: "always" | "not_opened" };

export type JourneyDraftInput = {
  /** The playbook's purpose, in plain words: what this journey is for. */
  purpose: string;
  /** What this one email does, and its place in the series. */
  step: { index: number; total: number; aim: string };
  sender: DraftInput["sender"];
  /** The starting email (a template), with {{firstName}}, {{business}} and {{link}}. */
  template: { subject: string; body: string };
  /** What {{link}} goes to, e.g. "your Google review page". */
  linkLabel: string;
  /** The owner's own words to use: an offer, the one action, an answer to a common question. */
  facts: Record<string, string>;
  /** The journey kind (review requests get the no-gating check). */
  kind: JourneyKind;
};

export interface JourneysService {
  /** The sender details journeys use: the business name, its postal address and time zone (business profile). */
  sender(): Promise<{ business: string; postalAddress: string | null; timezone: string | null }>;
  /** A draft journey with its steps, as the run's owner (like Journeys > New journey). */
  create(input: { name: string; kind: JourneyKind; linkUrl: string | null; postalAddress: string | null; stopWhenBooked: boolean; steps: JourneyStepDraft[] }): Promise<{ id: string }>;
  /** The newest journey an earlier run of this playbook made and that still exists (weekly repeats add to it). */
  madeBefore(playbookKey: string): Promise<{ id: string; name: string; status: "draft" | "active" | "paused"; waiting: boolean } | null>;
  /** Who the audience reaches now, for this journey. */
  audience(spec: AudienceSpec, journeyId?: string | null): Promise<AudienceCount>;
  /** Adds everyone the audience reaches who can get emails (enroll_journey_audience), held until `starts[email]` when given. */
  enroll(journeyId: string, spec: AudienceSpec, starts?: Record<string, string> | null): Promise<{ matched: number; added: number; already: number; excluded: number; blocked: number; reasons: { reason: string; count: number }[] }>;
  /** One approval for the journey (request_journey_activation): nothing sends until it's approved. */
  requestActivation(journeyId: string): Promise<{ approvalId: string }>;
  /** The email addresses in an uploaded CSV that hasn't been imported yet. */
  fileEmails(batchId: string): Promise<string[]>;
}

export type RunServices = {
  leads: LeadsService;
  pipeline: PipelineService;
  outreach: OutreachService;
  partners: PartnersService;
  journeys: JourneysService;
  drafts: DraftService;
  /** climbOS landing pages and the owner's own website (pages recipes). */
  pages: PagesService;
  /** The connected store, read-only (money recipes). */
  commerce: CommerceService;
  /** Content, ads, experiments and insights playbooks. */
  content: ContentService;
  insights: InsightsService;
  ads: AdsService;
  experiments: ExperimentsService;
  copy: CopyService;
  /** Who the business is (for emails). */
  sender(): Promise<DraftInput["sender"]>;
  /** The owner's website: audits, PageSpeed, link checks, climbOS landing pages, AI page titles. */
  site: SiteService;
  /** Google Search Console, read-only, through the workspace's Google connection. */
  searchConsole: SearchConsoleService;
};

// ---------------------------------------------------------------------------
// Pages and Money (src/actions/pages.ts, src/actions/money.ts)
// ---------------------------------------------------------------------------

/** One Puck block: { type, props } with props.id unique in the page. */
export type PuckBlock = { type: string; props: Record<string, unknown> };
/** A Puck document as landing_pages.data stores it. */
export type PuckData = { root: { props?: Record<string, unknown> } & Record<string, unknown>; content: PuckBlock[]; zones?: Record<string, PuckBlock[]> };

/**
 * A climbOS landing page, as the pages and site playbooks read it (plan time on
 * the web, run time on the worker). Every loader fills the required fields;
 * views30 is optional because only the pages playbooks rank by visits.
 */
export type LandingPage = {
  id: string;
  title: string;
  slug: string;
  status: "draft" | "published";
  /** The draft being edited (what a run changes), as landing_pages.data stores it. */
  data: PuckData;
  /** Search title and description; null means the page title is used. */
  seoTitle: string | null;
  seoDescription: string | null;
  /** ISO; an edit made by the run is undone only while this is unchanged. */
  updatedAt: string;
  /** Where visitors see it (APP_URL/p/<workspace>/<slug>). */
  publicUrl: string;
  /** Visits in the last 30 days. Loaded by the pages playbooks; the site service leaves it out. */
  views30?: number;
};

/**
 * A page of the owner's own website from the latest audit, trimmed for plan-time
 * choices in the pages playbooks. The site playbooks read the full audit at run
 * time instead (SiteAudit and SitePage below).
 */
export type AuditPageSummary = { url: string; title: string | null; h1: string | null; words: number };
/** The latest finished audit, trimmed for planning: only pages that answered and can be indexed. */
export type SiteAuditSummary = { url: string; at: string; pages: AuditPageSummary[] };

/** A customer's words from Customer insights (feedback). */
export type FeedbackQuote = { id: string; text: string; author: string | null; rating: number | null; source: string; at: string };

/** What climbOS read on one page of the owner's site (read-only fetch). */
export type SitePageElements = {
  url: string;
  ok: boolean;
  /** Why it couldn't be read, when !ok. */
  problem?: string;
  title: string | null;
  h1: string | null;
  forms: { fields: { name: string; label: string; type: string; required: boolean }[]; submit: string | null }[];
  /** Buttons and links that ask the visitor to act ("Book now"), in page order. */
  actions: { text: string; href: string | null }[];
  /** Prices written on the page ("$250", "from £40"). */
  prices: string[];
  /** Quotes or reviews shown on the page. */
  quotes: number;
};

export interface PagesPlanData {
  /** climbOS landing pages, most visited first, with their draft content. */
  landing(limit: number): Promise<LandingPage[]>;
  /** The latest finished website audit, or null. */
  audit(): Promise<SiteAuditSummary | null>;
  /** Good feedback (4 stars or more, or unrated) short enough to quote, newest first. */
  quotes(limit: number): Promise<FeedbackQuote[]>;
}

export interface PagesService {
  landing(ids: string[]): Promise<LandingPage[]>;
  /** Saves a new draft of the page; the live page doesn't change. The old draft is kept for undo (the returned id). */
  saveDraft(pageId: string, data: PuckData): Promise<{ draftId: string }>;
  /** request_page_publish: one approval per page. */
  requestPublish(pageId: string): Promise<{ ok: true; approvalId: string } | { ok: false; reason: string }>;
  /** Reads pages of the owner's website (read-only, public addresses only). */
  inspect(urls: string[]): Promise<SitePageElements[]>;
  quotes(ids: string[]): Promise<FeedbackQuote[]>;
}

export type StoreProvider = "shopify" | "woocommerce" | "stripe";

/** The connected store's synced numbers (connection settings and daily facts). */
export type StoreSummary = {
  provider: StoreProvider;
  label: string;
  currency: string | null;
  syncedAt: string | null;
  /** Last 90 days of daily facts. */
  orders90: number;
  revenue90: number;
  discounts90: number;
  shipping90: number;
  /** Average order value from the last sync (gross, before tax). */
  aov: number | null;
  pairs: { a: string; b: string; titleA: string; titleB: string; orders: number; lift: number }[];
};

export interface MoneyPlanData {
  store(): Promise<StoreSummary | null>;
}

/** One sale, without personal data (customer is an opaque key). */
export type OrderLite = {
  createdAt: string;
  currency: string;
  subtotal: number;
  discounts: number;
  shipping: number;
  tax: number;
  total: number;
  customer: string | null;
  lines: { productId: string; title: string; quantity: number; unitPrice: number }[];
};

export interface CommerceService {
  store(): Promise<StoreSummary | null>;
  /** The store's sales of the last `days` days, read live and read-only. */
  orders(days: number): Promise<{ ok: true; orders: OrderLite[]; partial: boolean } | { ok: false; reason: string }>;
}

// ---------------------------------------------------------------------------
// Site and Search Console (growth plan and Measure playbooks)
// ---------------------------------------------------------------------------

/** Contact details one page shows (from the crawl). */
export type SiteContact = { phones: string[]; emails: string[]; addresses: string[]; names: string[]; schemaTypes: string[] };

export type SitePage = {
  url: string;
  /** Final HTTP status; 0 when the request failed. */
  status: number;
  finalUrl: string;
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  wordCount: number;
  noindex: boolean;
  responseMs: number;
  inSitemap?: boolean;
  contact?: SiteContact;
};

export type BrokenLink = { from: string; to: string; text: string | null; status: number };

export type SiteIssue = { code: string; severity: string; title: string; pages: string[]; count: number; links?: BrokenLink[] };

/** A finished site audit, as stored. */
export type SiteAudit = {
  id: string;
  url: string;
  finishedAt: string;
  pages: SitePage[];
  issues: SiteIssue[];
  /** The home page on phones. */
  mobile: { performance: number | null; lcpMs: number | null } | null;
  stoppedBecause: string | null;
};

export type SpeedCategory = "images" | "render-blocking" | "fonts" | "third-party" | "javascript" | "css" | "server" | "caching" | "compression" | "layout-shift";

export type SpeedReport = {
  url: string;
  performance: number | null;
  lcpMs: number | null;
  fcpMs: number | null;
  cls: number | null;
  totalBytes: number | null;
  serverMs: number | null;
  lcpElement: string | null;
  findings: { id: string; category: SpeedCategory; savingsMs: number | null; savingsBytes: number | null; items: { url: string; totalBytes: number | null; wastedBytes: number | null; wastedMs: number | null }[] }[];
};

/** Who the business is, for structured data and contact checks. */
export type BusinessDetails = {
  name: string;
  website: string | null;
  address: string | null;
  locations: string[];
  offerings: string | null;
  customers: string | null;
  businessModel: string | null;
};

export type LandingPageChange = { data?: PuckData; seoTitle?: string | null; seoDescription?: string | null };

export type TitleInput = {
  url: string;
  current: { title: string | null; description: string | null; h1: string | null };
  /** Real searches that showed this page (Search Console), most impressions first. */
  queries: { query: string; clicks: number; impressions: number; position: number }[];
  business: BusinessDetails;
};

export type TitleOutcome = { ok: true; title: string; description: string } | { ok: false; reason: string; credits?: boolean };

export type RunHistory = { runId: string; finishedAt: string; outputs: Record<string, unknown> };

export interface SiteService {
  business(): Promise<BusinessDetails>;
  /** The newest finished audit, or null. */
  latestAudit(): Promise<SiteAudit | null>;
  /** Runs a fresh audit through the site_audit job (as the run's owner) and waits for it. */
  runAudit(onProgress?: (detail: string, percent?: number) => void): Promise<SiteAudit>;
  /** PageSpeed Insights on phones for one page, with the files behind the score. */
  pageSpeed(url: string): Promise<SpeedReport>;
  /** HTTP status of each public URL (0 when it didn't answer or isn't public). */
  checkLinks(urls: string[]): Promise<Record<string, number>>;
  landingPages(): Promise<LandingPage[]>;
  /** Changes a landing page's draft. Fails when it changed since `expectUpdatedAt`. Returns the new updatedAt. */
  updateLandingPage(id: string, change: LandingPageChange, expectUpdatedAt: string): Promise<{ updatedAt: string }>;
  /** Asks to publish the draft (request_page_publish): it goes live only once approved. */
  requestPublish(pageId: string): Promise<{ approvalId: string }>;
  /** Writes a title and description with AI (one credit, paid from the run's reservation). */
  writeTitles(input: TitleInput): Promise<TitleOutcome>;
  /** The newest earlier finished run of this playbook in the workspace (for weekly comparisons). */
  lastRun(playbookKey: string): Promise<RunHistory | null>;
}

export type SearchRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };

export type SearchQuery = {
  /** YYYY-MM-DD, inclusive. */
  start: string;
  end: string;
  dimensions: ("page" | "query")[];
  /** Only rows for this page (exact URL). */
  page?: string;
  /** Most rows to read (pages through the API, 25,000 at a time). */
  max?: number;
};

export interface SearchConsoleService {
  /** The Search Console property the run reads, or why it can't. */
  status(): Promise<{ ok: true; site: string } | { ok: false; reason: string }>;
  query(q: SearchQuery): Promise<SearchRow[]>;
}
