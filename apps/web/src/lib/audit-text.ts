// Audit entries in words, for the Admin audit log and Data › Privacy's log (UX audit 1.5): no raw keys, dotted action
// names, "null" or JSON in front of a person. The raw entry stays in the database and the export.

const words = (k: string) => k.replace(/[_.]+/g, " ").trim();

/** "admin.settings_update" → "Settings update". */
export function actionText(action: string): string {
  const w = words(action.replace(/^(admin|platform|workspace)\./, ""));
  return w ? w[0].toUpperCase() + w.slice(1) : action;
}

/** A detail's value in words: none, yes/no, lists and nested objects flattened. */
export function valueText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return v.toLocaleString("en-GB");
  if (Array.isArray(v)) return v.length ? v.map(valueText).join(", ") : "none";
  if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${words(k)} ${valueText(x)}`).join(", ");
  return String(v);
}

/** "keep: 7, nightly: none" from an entry's details (at most `max` of them). */
export function detailsText(details: Record<string, unknown> | null | undefined, max = 6): string {
  return Object.entries(details ?? {})
    .slice(0, max)
    .map(([k, v]) => `${words(k)}: ${valueText(v)}`)
    .join(", ");
}

/** The entry's target ("platform setting data backups") and details on one line. */
export function auditLine(r: { target_type: string | null; target_id: string | null; details: Record<string, unknown> | null }): string {
  const id = r.target_id ? (/^[0-9a-f-]{36}$/i.test(r.target_id) ? r.target_id.slice(0, 8) : words(r.target_id)) : "";
  const target = r.target_type ? `${words(r.target_type)}${id ? ` ${id}` : ""}` : "";
  return [target, detailsText(r.details)].filter(Boolean).join(" · ");
}
