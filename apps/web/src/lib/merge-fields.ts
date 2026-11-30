// Merge fields in previews. Journey emails write {{firstName}}, outreach
// emails {{ first_name | there }}, and older text the friendly [First name].
// An approval shows what one real recipient will get: each field becomes a
// part with its label and that person's value, so the card can render the
// value as a tag (or the label, when the value is missing) instead of the raw
// code or "[First name]".

export type MergePart = { kind: "text"; text: string } | { kind: "field"; name: string; label: string; value: string | null };

/** Plain names for every merge field climbOS knows, by its code. */
export const MERGE_LABELS: Record<string, string> = {
  firstName: "First name",
  business: "Business name",
  link: "Your link",
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  company: "Company",
  title: "Job title",
  website: "Website",
  city: "City",
  first_line: "Opening line",
};

// "First name" is both {{firstName}} (journeys) and {{first_name}} (outreach).
const BY_LABEL = new Map<string, string[]>();
for (const [code, label] of Object.entries(MERGE_LABELS)) BY_LABEL.set(label.toLowerCase(), [...(BY_LABEL.get(label.toLowerCase()) ?? []), code]);

// {{ name }} or {{ name | fallback }}, or a friendly [Label] for a known field.
const TOKEN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\s*([^{}]*?)\s*)?\}\}|\[([A-Za-z][A-Za-z ]{1,30})\]/g;

const labelOf = (name: string) => MERGE_LABELS[name] ?? name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/**
 * Splits a template into text and merge fields, filled from `values` (by
 * code). A missing value uses the template's own fallback ("there"); with no
 * fallback the field keeps a null value so it shows as its label. Unknown
 * [bracketed words] stay text.
 */
export function mergeParts(template: string | null | undefined, values: Record<string, string | null | undefined> = {}): MergePart[] {
  const text = template ?? "";
  const out: MergePart[] = [];
  let last = 0;
  const push = (t: string) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev?.kind === "text") prev.text += t;
    else out.push({ kind: "text", text: t });
  };
  for (const m of text.matchAll(TOKEN)) {
    const [whole, code, fallback, bracket] = m;
    let name: string | undefined = code;
    if (bracket !== undefined) {
      const codes = BY_LABEL.get(bracket.trim().toLowerCase());
      if (!codes) continue; // "[note]" is just text
      name = codes.find((c) => values[c]?.trim()) ?? codes[0];
    }
    push(text.slice(last, m.index));
    last = m.index! + whole.length;
    const own = values[name!]?.trim();
    const value = own || (fallback?.trim() ? fallback.trim() : null);
    out.push({ kind: "field", name: name!, label: labelOf(name!), value });
  }
  push(text.slice(last));
  return out;
}

/** The parts as plain text: values filled in, missing ones as their label. */
export function mergeText(parts: MergePart[]): string {
  return parts.map((p) => (p.kind === "text" ? p.text : (p.value ?? p.label))).join("");
}

/** True when the template names a field the sample recipient has no value for. */
export function hasMissing(parts: MergePart[]): boolean {
  return parts.some((p) => p.kind === "field" && p.value === null);
}

/** Merge values for a journey's sample contact: {{firstName}}, {{business}}, {{link}}. */
export function journeyValues(sample: { name?: string | null } | null, business: string, link: string | null): Record<string, string | null> {
  return { firstName: sample?.name?.trim().split(/\s+/)[0] || null, business, link };
}
