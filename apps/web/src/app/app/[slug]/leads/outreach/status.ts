export const BATCH_STATUS = {
  draft: { label: "Draft", tone: "neutral" },
  pending: { label: "Waiting for approval", tone: "warn" },
  approved: { label: "Approved, starting", tone: "info" },
  sending: { label: "Sending", tone: "info" },
  done: { label: "Done", tone: "good" },
  cancelled: { label: "Cancelled", tone: "neutral" },
} as const;

export const ITEM_TONE = {
  queued: "neutral",
  pushed: "neutral",
  emailed: "info",
  replied: "good",
  opted_out: "warn",
  bounced: "bad",
  finished: "neutral",
  stopped: "neutral",
  skipped: "neutral",
} as const;
