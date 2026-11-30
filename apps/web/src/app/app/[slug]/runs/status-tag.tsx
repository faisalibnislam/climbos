import type { ReactNode } from "react";
import type { Tone } from "@climbos/runs/display";

const TONES: Record<Tone, string> = {
  neutral: "bg-hover text-fg-2",
  good: "bg-lime-soft text-sage",
  warn: "bg-amber-soft text-amber",
  bad: "bg-red-soft text-red",
  info: "bg-blue-soft text-blue",
};

/** A small status label on the radius scale (6 px), not a pill. */
export function StatusTag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex h-5 w-fit shrink-0 items-center gap-1 rounded-chip px-1.5 text-meta font-medium ${TONES[tone]}`}>{children}</span>;
}
