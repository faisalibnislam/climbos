// What one person's email says: the step's variant, spintax, variables with
// fallbacks ({{ first_name | there }}, from @climbos/leads/outreach), the
// mailbox's signature, the footer, the legal notice and the unsubscribe line.

import { composeEmails, type OutreachFooter, type OutreachStep, type OutreachVars, type PersonalMessage } from "@climbos/leads/outreach";
import { fnv1a32 } from "./hash";

/** One version of a step. "A" is the step itself. */
export type Variant = { key: "B" | "C" | "D" | "E"; subject?: string | null; body: string; weight?: number | null };
/** A step with its other versions. */
export type CampaignStep = OutreachStep & { variants?: Variant[] | null; weight?: number | null };

export const VARIANT_KEYS = ["A", "B", "C", "D", "E"] as const;
export type VariantKey = (typeof VARIANT_KEYS)[number];

// {a|b|c}, not part of a {{ variable }}. Nested groups are resolved inside out.
const SPIN = /(?<!\{)\{([^{}]*\|[^{}]*)\}(?!\})/;

/**
 * Picks one option of every {a|b|c} group, the same way every time for the
 * same seed (a person and a step), so a retry or a preview says the same thing.
 */
export function spin(text: string, seed: string): string {
  let out = text;
  for (let i = 0; i < 200; i++) {
    const m = SPIN.exec(out);
    if (!m) break;
    const options = m[1]!.split("|");
    const pick = options[fnv1a32(`${seed}:${i}:${m[1]}`) % options.length] ?? "";
    out = out.slice(0, m.index) + pick + out.slice(m.index + m[0].length);
  }
  return out;
}

/** Spintax groups that would never resolve (an unclosed brace), for the editor. */
export function spintaxProblem(text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" && text[i + 1] !== "{" && text[i - 1] !== "{") depth += 1;
    if (c === "}" && text[i + 1] !== "}" && text[i - 1] !== "}") depth -= 1;
    if (depth < 0) return "A } has no matching {.";
  }
  return depth === 0 ? null : "A { has no matching }.";
}

export type VariantState = Record<string, { winner?: VariantKey | null; at?: string } | undefined>;

/** The versions of a step with their shares (weights default to an even split). */
export function variantsOf(step: CampaignStep): { key: VariantKey; weight: number; subject?: string | null; body: string }[] {
  const all = [{ key: "A" as VariantKey, weight: step.weight ?? null, subject: step.subject ?? null, body: step.body }, ...(step.variants ?? []).map((v) => ({ ...v, weight: v.weight ?? null }))];
  const set = all.filter((v) => v.weight !== null);
  if (!set.length) return all.map((v) => ({ ...v, weight: 100 / all.length }));
  const given = set.reduce((s, v) => s + (v.weight ?? 0), 0);
  const unset = all.length - set.length;
  const rest = unset ? Math.max(0, 100 - given) / unset : 0;
  return all.map((v) => ({ ...v, weight: v.weight === null ? rest : v.weight }));
}

/**
 * The version a person gets at a step: the winner once one is picked;
 * otherwise a stable weighted pick from their id (GrowthBook-style hashing).
 */
export function pickVariant(step: CampaignStep, seed: string, state?: { winner?: VariantKey | null }): VariantKey {
  const vs = variantsOf(step);
  if (vs.length === 1) return "A";
  if (state?.winner && vs.some((v) => v.key === state.winner)) return state.winner;
  const total = vs.reduce((s, v) => s + v.weight, 0);
  if (total <= 0) return "A";
  let x = ((fnv1a32(seed) % 10_000) / 10_000) * total;
  for (const v of vs) {
    if (x < v.weight) return v.key;
    x -= v.weight;
  }
  return vs[vs.length - 1]!.key;
}

export type RenderInput = {
  steps: CampaignStep[];
  /** The person's own first email (outreach_items.message), if they have one. */
  message?: PersonalMessage | null;
  step: number;
  variant: VariantKey;
  vars: OutreachVars;
  footer: OutreachFooter;
  signature?: string | null;
  /** Stable per person, for spintax. */
  seed: string;
  unsubscribeUrl?: string;
};

export type Rendered = { subject: string; body: string; threaded: boolean } | { missing: string[] };

/**
 * The exact email for one person and step: their own first email when they
 * have one (no variants or spintax then: a person wrote or approved it), else
 * the chosen version with spintax resolved; then variables, the signature,
 * the footer, the first email's legal notice and the unsubscribe line
 * (composeEmails from @climbos/leads/outreach, so it matches the preview).
 */
export function renderEmail(r: RenderInput): Rendered {
  const resolved: OutreachStep[] = r.steps.map((s, i) => {
    if (i === 0 && r.message && r.message.subject?.trim() && r.message.body?.trim()) return { ...s, subject: r.message.subject, body: r.message.body };
    if (s.type === "task") return { body: "", type: "task", task: s.task, delay_days: s.delay_days, business_days: s.business_days };
    const key = i === r.step ? r.variant : "A";
    const v = key === "A" ? null : (s.variants ?? []).find((x) => x.key === key);
    const subject = v ? (v.subject?.trim() ? v.subject : s.subject) : s.subject;
    const body = v ? v.body : s.body;
    const seed = `${r.seed}:${i}`;
    return { subject: subject ? spin(subject, `${seed}:s`) : subject, body: spin(body, `${seed}:b`), delay_days: s.delay_days, business_days: s.business_days };
  });
  const signature = r.signature?.trim();
  const withSignature = signature ? resolved.map((s) => ({ ...s, body: `${s.body.trim()}\n\n${signature}` })) : resolved;
  const out = composeEmails(withSignature, r.vars, r.footer, r.unsubscribeUrl ? { unsubscribeUrl: r.unsubscribeUrl } : {});
  if ("missing" in out) return { missing: out.missing };
  return { subject: out.subjects[r.step] ?? out.subject, body: out.bodies[r.step] ?? "", threaded: out.threaded[r.step] !== false };
}
