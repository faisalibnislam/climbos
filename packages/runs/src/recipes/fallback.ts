// The fallback for playbooks without a recipe yet: the playbook's own steps
// as a guided checklist, each with a link to where in climbOS it's done. The
// owner ticks them off on the run screen; no worker run, no credits.

import { z } from "zod";
import { MODULE_PATHS, type AdvisorModule, type Playbook } from "@climbos/plan/advisor";
import type { ChecklistStep } from "../actions/common";
import { cleanText } from "../schemas";
import { defineRecipe } from "./define";
import type { Recipe } from "../types";

const LABELS = Object.entries(MODULE_PATHS).map(([key, v]) => ({ key: key as AdvisorModule, label: v.label.toLowerCase(), path: v.path }));

/** The climbOS page a step names ("Open Measure and …"), else the playbook's module. */
export function stepLink(step: string, module: AdvisorModule): string {
  const s = step.toLowerCase();
  const named = LABELS.filter((l) => s.includes(`open ${l.label}`)).sort((a, b) => b.label.length - a.label.length)[0];
  if (named) return named.path;
  // Steps about the owner's own tools (Gmail, their site) still get the playbook's area.
  return MODULE_PATHS[module]?.path ?? "plan";
}

const checklistParams = z.object({
  steps: z.unknown().optional().transform((v): ChecklistStep[] =>
    (Array.isArray(v) ? v : []).slice(0, 8).map((x) => {
      const s = (x ?? {}) as Record<string, unknown>;
      return { text: cleanText(s.text, 300), href: typeof s.href === "string" && /^[a-z0-9][a-z0-9/_?=&.-]*$/i.test(s.href) ? s.href : null };
    }).filter((s) => s.text),
  ),
});
export type ChecklistParams = z.output<typeof checklistParams>;

export function checklistRecipe(playbook: Pick<Playbook, "key" | "title" | "steps" | "module">): Recipe<ChecklistParams> {
  return defineRecipe<ChecklistParams>({
    key: playbook.key,
    title: playbook.title,
    params: checklistParams,
    async defaults({ facts }) {
      // The owner's own recommendation (steps written for them) wins over the playbook's generic ones.
      const steps = facts.recommendation?.steps.length ? facts.recommendation.steps : playbook.steps;
      return checklistParams.parse({ steps: steps.map((text) => ({ text, href: stepLink(text, playbook.module) })) });
    },
    inputs: () => [],
    steps: (p) => [{ id: "guide", action: "guide.checklist", params: { steps: p.steps } }],
    checklist: true,
  });
}
