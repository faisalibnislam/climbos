import type { VerdictStatus } from "@climbos/experiments";

export type Variation = { key: string; name: string; weight: number };
export type ExperimentStatus = "draft" | "running" | "stopped";

export const statusTone = { draft: "neutral", running: "info", stopped: "good" } as const;
export const statusLabel = { draft: "Draft", running: "Running", stopped: "Stopped" } as const;

export const decisionLabel: Record<string, string> = {
  ship: "Shipped the change",
  keep_control: "Kept the current version",
  iterate: "Trying another version",
  inconclusive: "Inconclusive",
};

export const verdictTone: Record<VerdictStatus, "neutral" | "good" | "warn" | "bad" | "info"> = {
  no_data: "neutral",
  srm: "bad",
  too_early: "warn",
  not_enough_data: "warn",
  keep_going: "info",
  winner: "good",
  loser: "bad",
  no_difference: "neutral",
};

export const channelLabel: Record<string, string> = {
  website: "Website",
  email: "Email",
  ad: "Ad",
  social: "Social",
  offline: "In person",
  other: "Other",
};

export const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;
export const signedPct = (x: number, digits = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(digits)}%`;
export const count = (n: number) => n.toLocaleString("en-GB");
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Whole days elapsed from start to end (or now). */
export function daysBetween(startIso: string, endIso: string | null, now: number): number {
  const end = endIso ? new Date(endIso).getTime() : now;
  return Math.max(0, Math.floor((end - new Date(startIso).getTime()) / 86_400_000));
}

/** The request's clock. Server components call it after reading request data, so each request gets its own time. */
export const requestTime = () => Date.now();
