type Tone = "neutral" | "good" | "warn" | "bad" | "info";

/** A campaign's status in words, with pause on top of the approval state. */
export function campaignStatus(status: string, pausedAt: string | null): { label: string; tone: Tone } {
  if (pausedAt && (status === "approved" || status === "sending")) return { label: "Paused", tone: "neutral" };
  switch (status) {
    case "pending":
      return { label: "Waiting for approval", tone: "info" };
    case "approved":
      return { label: "Approved", tone: "info" };
    case "sending":
      return { label: "Sending", tone: "good" };
    case "done":
      return { label: "Done", tone: "good" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    default:
      return { label: "Draft", tone: "neutral" };
  }
}

export const ITEM_STATUS_TONE: Record<string, Tone> = {
  queued: "neutral",
  pushed: "neutral",
  emailed: "info",
  replied: "good",
  opted_out: "warn",
  bounced: "bad",
  finished: "neutral",
  stopped: "neutral",
  skipped: "neutral",
};

export const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : n.toLocaleString("en-GB"));
export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "–");
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "–");
