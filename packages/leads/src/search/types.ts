// Smart search: a plain-language query read as editable filter chips
// (docs/intelligence-reference.md "Search"). Browser-safe: the rules run in
// the window as you type; the Mac's engine adds meaning (e5) and the small
// Qwen for what the rules can't place.

/** Every filter a chip can set. Each page supports some of them (pages.ts). */
export const FIELDS = [
  "title",
  "title_like",
  "seniority",
  "department",
  "industry",
  "country",
  "state",
  "city",
  "company",
  "technology",
  "technology_not",
  "employees",
  "revenue",
  "founded",
  "has_email",
  "email_verified",
  "has_phone",
  "has_linkedin",
  "signal_category",
  "signal_kind",
  "topic",
  "since_days",
  "intent",
  "trend",
  "min_score",
  "status",
  "open_only",
  "enriched",
  "source",
  // Only from the business profile's exclusions (profileSearchChips), on Find: never read from typed words.
  "industry_not",
  "company_not",
  // Time in role: a preset ("3m", "12m", "3y+") or a range of start days ("2026-01-01.."), directory-fields/job-start.ts.
  "time_in_role",
  // Within a distance of a place: "lat,lng,km|unit,label" (directory-fields/geo.ts nearToParam).
  "near",
] as const;
export type Field = (typeof FIELDS)[number];

export const FIELD_LABEL: Record<Field, string> = {
  title: "Title",
  title_like: "Title like",
  seniority: "Seniority",
  department: "Department",
  industry: "Industry",
  country: "Country",
  state: "State",
  city: "City",
  company: "Company",
  technology: "Uses",
  technology_not: "Doesn't use",
  employees: "Employees",
  revenue: "Revenue",
  founded: "Founded",
  has_email: "Email",
  email_verified: "Email",
  has_phone: "Phone",
  has_linkedin: "LinkedIn",
  signal_category: "Signal",
  signal_kind: "Signal",
  topic: "Topic",
  since_days: "When",
  intent: "Intent",
  trend: "Trend",
  min_score: "Score",
  status: "Status",
  open_only: "Open",
  enriched: "Enriched",
  source: "Source",
  industry_not: "Not industry",
  company_not: "Not company",
  time_in_role: "Time in role",
  near: "Near",
};

/** Where a chip came from: the rules, the local language model, or meaning (e5 nearest values). */
export type ChipSource = "rule" | "model" | "meaning";

export type Range = { min?: number; max?: number };

export type Chip = {
  /** Stable for the same field and values: what edits and removals are keyed by. */
  id: string;
  field: Field;
  /** The values (codes, standard names, ids). Ranges use `range` instead. */
  values: string[];
  range?: Range;
  /** What the person sees for each value ("VP", "Germany"). */
  labels: string[];
  /** The words of the query it was read from, [start, end) in the original text. */
  span: [number, number];
  /** 0-1. Applied at APPLY_AT and above; asked between ASK_AT and APPLY_AT. */
  confidence: number;
  source: ChipSource;
  /** A meaning chip's summary ("IT leadership"), shown instead of the values when there are many. */
  summary?: string;
};

/** One answer to "Did you mean…": the chips it applies (none: keep the words as keywords). */
export type Choice = { id: string; label: string; chips: Chip[]; keywords?: string };

export type Ambiguity = {
  id: string;
  span: [number, number];
  /** The words in question, as typed. */
  text: string;
  question: string;
  /** Best guess first. */
  choices: Choice[];
};

export type ParseResult = {
  text: string;
  page: PageId;
  /** Applied chips (confident enough). */
  chips: Chip[];
  /** Words left for the keyword search. */
  keywords: string;
  /** Questions to ask, each with a best guess first; their words stay in the keywords until answered. */
  ambiguities: Ambiguity[];
  /** Words recognised but not a filter on this page ("Signals aren't a filter in Find"). */
  notes: string[];
  /** What read the query: rules only, or with meaning and the model. */
  by: ChipSource[];
  /** Phrases for the engine to read by meaning (e5 nearest values); empty when the rules placed everything. */
  meaning: MeaningRequest[];
  ms: number;
};

/** A phrase to place by meaning: a role described in words ("people who run IT"), or words the rules didn't know. */
export type MeaningRequest = {
  kind: "role" | "unknown";
  text: string;
  span: [number, number];
  /** The summary a role chip shows ("IT leadership"). */
  summary: string;
  /** The rule chips a meaning chip replaces when one is found. */
  replaces: string[];
};

export const PAGES = ["find", "companies", "people", "lists", "signals", "intent", "opportunities", "tenders"] as const;
export type PageId = (typeof PAGES)[number];
export const isPageId = (v: unknown): v is PageId => typeof v === "string" && (PAGES as readonly string[]).includes(v);

/** Applied at this confidence and above. */
export const APPLY_AT = 0.8;
/** Asked between this and APPLY_AT; below it the words stay keywords. */
export const ASK_AT = 0.5;

/** Values that differ per workspace: its topics, technologies seen on its companies, lists. */
export type DynamicVocab = {
  topics?: { id: string; name: string }[];
  technologies?: string[];
  /** Company categories in this workspace (Companies page), lowercased. */
  categories?: string[];
};

export const chipId = (field: Field, values: readonly string[], range?: Range) =>
  `${field}:${range ? `${range.min ?? ""}-${range.max ?? ""}` : [...values].sort().join("|").toLowerCase()}`;
