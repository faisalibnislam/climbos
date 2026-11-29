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
