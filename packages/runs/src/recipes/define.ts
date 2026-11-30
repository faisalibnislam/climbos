import { z } from "zod";
import { cleanText } from "../schemas";
import type { InputSpec, PlanFacts, Recipe } from "../types";

/** Declares a recipe (keeps its params type). */
export const defineRecipe = <P,>(r: Recipe<P>): Recipe<P> => r;

/** The kinds of business the workspace serves: lead targets first, else the profile's "customers". */
export function kindsFrom(facts: PlanFacts, max = 3): string[] {
  if (facts.leadTargets.categories.length) return facts.leadTargets.categories.slice(0, max);
  return splitPhrases(facts.profile.customers, max);
}

/** Where it sells: lead targets first, else the profile's locations. */
export function placesFrom(facts: PlanFacts, max = 3): string[] {
  const from = facts.leadTargets.locations.length ? facts.leadTargets.locations : facts.profile.locations;
  return from.map((p) => cleanText(p, 120)).filter(Boolean).slice(0, max);
}

/** "dental clinics, law firms and accountants" -> ["dental clinics", "law firms", "accountants"]. */
export function splitPhrases(text: string | null | undefined, max = 3): string[] {
  return (text ?? "")
    .split(/,|;|\band\b|\bor\b|\//i)
    .map((s) => cleanText(s, 60).replace(/^(small|local|independent)\s+/i, ""))
    .filter((s) => s.length >= 3 && s.split(" ").length <= 5)
    .slice(0, max);
}

/** The connection input for anything that sends email. */
export const MAILBOX_INPUT: InputSpec = {
  key: "mailbox",
  kind: "connection",
  label: "Send from your own Gmail or Outlook",
  help: "Emails go out from your mailbox, only after you approve them. The workspace owner connects it in one click.",
  providers: ["gmail", "outlook"],
  required: true,
};

/** Options for a multi input: the current values first, then suggestions, without repeats. */
export function optionsOf(values: readonly string[], suggestions: readonly string[] = []) {
  const seen = new Set<string>();
  return [...values, ...suggestions]
    .filter((v) => {
      const k = v.toLowerCase();
      if (!v || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 12)
    .map((v) => ({ value: v, label: v }));
}

/** Reads the model's answer for string and string-list keys, and says which it filled. */
export function applyStrings<P extends Record<string, unknown>>(answer: unknown, defaults: P, keys: readonly (keyof P & string)[]): { params: P; guessed: string[] } {
  const a = (answer ?? {}) as Record<string, unknown>;
  const params = { ...defaults };
  const guessed: string[] = [];
  for (const k of keys) {
    const v = a[k];
    if (Array.isArray(v)) {
      const list = v.map((x) => cleanText(x, 120)).filter(Boolean);
      if (list.length) {
        (params as Record<string, unknown>)[k] = list;
        guessed.push(k);
      }
    } else if (typeof v === "string" && cleanText(v, 300)) {
      (params as Record<string, unknown>)[k] = cleanText(v, 300);
      guessed.push(k);
    }
  }
  return { params, guessed };
}

/** The model's answer schema pieces. */
export const aiPhrases = (max: number, what: string) => z.array(z.string()).max(max).describe(what);
export const aiText = (what: string) => z.string().describe(what);
