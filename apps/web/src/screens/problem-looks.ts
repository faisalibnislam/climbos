// How a problem looks and what its line says, for every list that shows one.
import type { Severity } from "@climbos/engine";
import type { Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import type { IconName } from "@/ui/kit";

type Problem = Answer<"problems.list">[number];

export const severity: Record<Severity, { icon: IconName; tone: "red" | "amber" | "gray" }> = { critical: { icon: "octagon-exclamation", tone: "red" }, high: { icon: "triangle-exclamation", tone: "red" }, medium: { icon: "circle-exclamation", tone: "amber" }, low: { icon: "circle-info", tone: "gray" } };

/** Where a problem stands across tests, in one line: first seen, how often, whether it came back, who owns it. */
export function statusLine(p: Problem) {
  const parts = [`First seen ${day(p.first)}`, p.times > 1 ? `in ${plural(p.times, "test")}` : "in this test only"];
  if (p.back) parts.push("came back after it was marked fixed");
  if (p.missed) parts.push(`not seen in the last ${p.missed === 1 ? "test" : plural(p.missed, "test")}`);
  return parts.join(" · ");
}
