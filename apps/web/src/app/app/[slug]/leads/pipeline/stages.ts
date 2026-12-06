// Deal stages and money formatting, shared by the pipeline board and the deal page.

export const STAGES = [
  { key: "lead", label: "Lead" },
  { key: "qualified", label: "Qualified" },
  { key: "booked", label: "Booked or quoted" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];

export const stageLabel = (key: string) => STAGES.find((s) => s.key === key)?.label ?? key;

export const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(cents / 100);

/** A workspace's stage (pipeline_stages, migration 20261227200600, gap G13): its key, the team's name for it and its win probability. */
export type PipelineStage = { key: string; name: string; probability: number };

/** The stages before they load, and for a workspace from before stages were editable. */
export const DEFAULT_STAGES: PipelineStage[] = [
  { key: "lead", name: "Lead", probability: 10 },
  { key: "qualified", name: "Qualified", probability: 30 },
  { key: "booked", name: "Booked or quoted", probability: 60 },
  { key: "won", name: "Won", probability: 100 },
  { key: "lost", name: "Lost", probability: 0 },
];

/** Lead, Won and Lost always stay; they can be renamed. */
export const FIXED_STAGES = new Set(["lead", "won", "lost"]);

export const stageName = (stages: PipelineStage[], key: string) => stages.find((s) => s.key === key)?.name ?? stageLabel(key);

/** Why a deal was lost (deals.lost_reason). */
export const LOST_REASONS = [
  { key: "price", label: "Price" },
  { key: "timing", label: "Timing, not now" },
  { key: "competitor", label: "Went with someone else" },
  { key: "no_budget", label: "No budget" },
  { key: "no_response", label: "Stopped replying" },
  { key: "not_a_fit", label: "Not a fit" },
  { key: "other", label: "Other" },
] as const;
export type LostReason = (typeof LOST_REASONS)[number]["key"];
export const lostReasonLabel = (key: string | null | undefined) => LOST_REASONS.find((r) => r.key === key)?.label ?? (key === "unknown" || !key ? "No reason given" : key);
