// Actions any module can use: a guided checklist (the fallback for playbooks
// without a recipe yet) and a fix brief (exact instructions for a change on a
// site the owner controls, to email to their web person).

import { z } from "zod";
import { cleanText } from "../schemas";
import type { FixBrief } from "../types";
import { defineAction, plural } from "./define";

export type ChecklistStep = { text: string; href: string | null };

const checklistSteps = z.unknown().optional().transform((v): ChecklistStep[] =>
  (Array.isArray(v) ? v : []).slice(0, 8).map((s) => {
    const x = (s ?? {}) as Record<string, unknown>;
    const href = typeof x.href === "string" && /^[a-z0-9][a-z0-9/_?=&.-]*$/i.test(x.href) ? x.href : null;
    return { text: cleanText(x.text, 300), href };
  }).filter((s) => s.text),
);

export const checklist = defineAction({
  key: "guide.checklist",
  title: "A guided checklist the owner works through, with a link per step",
  params: z.object({ steps: checklistSteps }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 0, text: `Work through ${plural(p.steps.length, "step", "steps")}, with a link to where each one is done` }),
  // Checklist runs are ticked off on the run screen, not run by the worker.
  run: async (p) => ({ output: { steps: p.steps.length }, summary: `${plural(p.steps.length, "step", "steps")} to work through.` }),
});

const brief = z.unknown().optional().transform((v): FixBrief | null => {
  const b = (v ?? {}) as Partial<FixBrief>;
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 12).map((i) => ({
    what: cleanText(i?.what, 300),
    where: cleanText(i?.where, 300),
    why: cleanText(i?.why, 400),
    ...(typeof i?.snippet === "string" && i.snippet.trim() ? { snippet: i.snippet.slice(0, 4000) } : {}),
    ...(typeof i?.language === "string" && /^[a-z0-9+-]{1,20}$/i.test(i.language) ? { language: i.language } : {}),
  })).filter((i) => i.what && i.where);
  const title = cleanText(b.title, 120);
  return title && items.length ? { title, summary: cleanText(b.summary, 400), items } : null;
});

export const fixBrief = defineAction({
  key: "site.fix_brief",
  title: "Write a fix brief for the owner's web person (what, where, why, code)",
  params: z.object({ brief }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 1, text: p.brief ? `Write a fix brief with ${plural(p.brief.items.length, "change", "changes")} for your web person` : "Write a fix brief for your web person" }),
  async run(p, ctx) {
    if (!p.brief) return { output: { briefs: 0 }, summary: "Nothing to put in a fix brief." };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: p.brief.title });
    return { output: { briefs: 1 }, summary: `Wrote a fix brief: ${p.brief.title}.`, briefs: [p.brief] };
  },
});

/** The brief as plain text, for email and copying. */
export function fixBriefText(b: FixBrief): string {
  const lines = [b.title, "", b.summary, ""];
  b.items.forEach((i, n) => {
    lines.push(`${n + 1}. ${i.what}`, `   Where: ${i.where}`, `   Why: ${i.why}`);
    if (i.snippet) lines.push("", ...i.snippet.split("\n").map((l) => `   ${l}`));
    lines.push("");
  });
  return lines.join("\n").trim();
}

/** A mailto: link that opens the owner's own email with the brief filled in. */
export function fixBriefMailto(b: FixBrief, to = ""): string {
  const body = fixBriefText(b).slice(0, 1800);
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent((b.kind ?? "fix") === "fix" ? `Website change: ${b.title}` : b.title)}&body=${encodeURIComponent(body)}`;
}

export const commonActions = [checklist, fixBrief];
