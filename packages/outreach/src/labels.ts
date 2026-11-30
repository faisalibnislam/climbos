// Unibox labels: the built-in ones and what each means for the lead.

export type LabelTone = "good" | "info" | "neutral" | "warn" | "bad";

export type LabelDef = {
  key: string;
  name: string;
  tone: LabelTone;
  /** Counts as a positive reply (analytics, the A/B "interested" metric, the pipeline). */
  positive: boolean;
  /** One line for the AI prompt. */
  meaning: string;
};

export const BUILT_IN_LABELS: readonly LabelDef[] = [
  { key: "interested", name: "Interested", tone: "good", positive: true, meaning: "wants to talk, learn more, see pricing or a demo" },
  { key: "meeting_booked", name: "Meeting booked", tone: "good", positive: true, meaning: "agreed a time or booked a call" },
  { key: "question", name: "Question", tone: "info", positive: false, meaning: "asks something before deciding" },
  { key: "not_now", name: "Not now", tone: "neutral", positive: false, meaning: "maybe later, bad timing, come back next quarter" },
  { key: "out_of_office", name: "Out of office", tone: "neutral", positive: false, meaning: "an automatic away or out-of-office reply" },
  { key: "wrong_person", name: "Wrong person", tone: "warn", positive: false, meaning: "not the right contact, or points to someone else" },
  { key: "not_interested", name: "Not interested", tone: "neutral", positive: false, meaning: "declines politely without asking to be removed" },
  { key: "unsubscribe", name: "Unsubscribe", tone: "bad", positive: false, meaning: "asks to stop emailing, be removed, or not be contacted" },
];

export const LABEL_KEYS = BUILT_IN_LABELS.map((l) => l.key);

/** Labels that get an answer drafted by climbOS (Sellbird drafts for these intents only). */
export const DRAFT_FOR = new Set(["interested", "meeting_booked", "question", "wrong_person", "not_now"]);

export function labelDef(key: string | null | undefined, custom: readonly { key: string; name: string; tone: LabelTone }[] = []): LabelDef | null {
  if (!key) return null;
  return BUILT_IN_LABELS.find((l) => l.key === key) ?? (custom.find((c) => c.key === key) ? { ...custom.find((c) => c.key === key)!, positive: false, meaning: "" } : null);
}

export const isPositive = (key: string | null | undefined) => BUILT_IN_LABELS.some((l) => l.key === key && l.positive);
