// The merge log (docs/ux-audit.md decision 7): merges in a workspace (public.merge_log,
// migration 20261220120000) and in the Directory (the engine's climbos_directory_merge_log),
// each with Undo for 30 days. Shared by Leads › Duplicates, Admin › Directory, the server
// action and the assistant, so the words are the same everywhere.

export const UNDO_DAYS = 30;

/** Said on every merge confirmation. */
export const UNDO_NOTE = `You can undo this for ${UNDO_DAYS} days in the merge log.`;

export type WorkspaceMerge = {
  id: string;
  kind: "companies" | "people";
  keep_id: string;
  keep_name: string | null;
  merged_ids: string[];
  merged_names: string[];
  moved: Record<string, number>;
  merged_by: string | null;
  merged_at: string;
  undo_until: string;
  undone_at: string | null;
  undone_by: string | null;
  undo_result: UndoResult | null;
};

export const MERGE_LOG_COLUMNS = "id, kind, keep_id, keep_name, merged_ids, merged_names, moved, merged_by, merged_at, undo_until, undone_at, undone_by, undo_result";

/** What public.undo_merge() returns. */
export type UndoResult = {
  restored: number;
  links_back: Record<string, number>;
  rows_back: Record<string, number>;
  kept_newer: string[];
  not_back: Record<string, number>;
  notes: string[];
};

export const canUndo = (m: Pick<WorkspaceMerge, "undone_at" | "undo_until">, now = Date.now()) => !m.undone_at && Date.parse(m.undo_until) > now;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** Fields of a company or person, in words (the ones a merge fills in). */
const FIELD: Record<string, string> = {
  domain: "website",
  website: "website",
  phone: "phone",
  email: "email",
  address: "address",
  city: "town",
  postcode: "postcode",
  country: "country",
  category: "category",
  lat: "location",
  lon: "location",
  fit_score: "fit score",
  score_reasons: "fit score",
  notes: "notes",
  socials: "social profiles",
  tech: "technology",
  email_pattern: "email pattern",
  company_id: "company",
  full_name: "name",
  first_name: "name",
  last_name: "name",
  email_status: "email check",
  role: "job title",
  seniority: "seniority",
  linkedin_url: "LinkedIn",
  lead_score: "lead score",
  outreach_status: "outreach status",
};

/** Tables whose rows are links, in words. */
const LINKS: Record<string, [string, string]> = {
  "public.contacts": ["person", "people"],
  "public.deals": ["deal", "deals"],
  "public.activities": ["note or activity", "notes and activities"],
  "public.lead_list_members": ["list entry", "list entries"],
  "public.company_signals": ["signal", "signals"],
  "public.intel_alerts": ["alert", "alerts"],
  "public.outreach_items": ["campaign item", "campaign items"],
  "public.journey_enrollments": ["journey", "journeys"],
  "public.contact_consents": ["consent record", "consent records"],
  "public.outreach_threads": ["conversation", "conversations"],
  "public.outreach_messages": ["message", "messages"],
  "public.opportunities": ["opportunity", "opportunities"],
  "public.enrichment_runs": ["enrichment run", "enrichment runs"],
  "public.enrichment_log": ["enrichment record", "enrichment records"],
};

export const linkWords = (table: string, n: number) => {
  const w = LINKS[table];
  return w ? plural(n, w[0], w[1]) : plural(n, "linked row");
};

/** "3 people, 2 deals and 12 notes and activities" from per-table counts (only the tables people know). */
export function linksSummary(counts: Record<string, number> | null | undefined, max = 4): string {
  const known = Object.entries(counts ?? {}).filter(([t, n]) => n > 0 && LINKS[t]);
  if (!known.length) return "";
  const parts = known.sort((a, b) => b[1] - a[1]).slice(0, max).map(([t, n]) => linkWords(t, n));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
}

const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/** The newer values kept on the kept record, in words, without repeats. */
export const keptFields = (fields: readonly string[]) => [...new Set(fields.map((f) => FIELD[f]).filter((x): x is string => !!x))];

/** What comes back, for the confirmation (before the undo). */
export function undoPreview(m: Pick<WorkspaceMerge, "kind" | "keep_name" | "merged_names" | "moved">): { title: string; body: string } {
  const noun = m.kind === "companies" ? (m.merged_names.length === 1 ? "company" : "companies") : m.merged_names.length === 1 ? "person" : "people";
  const names = join(m.merged_names.map((n) => n || "Unnamed"));
  const links = linksSummary(m.moved);
  const one = m.merged_names.length === 1;
  return {
    title: `Undo the merge into ${m.keep_name ?? "this record"}?`,
    body:
      (one ? `${names} comes back as a separate ${noun}, as it was` : `${names} come back as separate ${noun}, as they were`) +
      (links ? `, with ${one ? (m.kind === "people" ? "their" : "its") : "their"} ${links}` : "") +
      `. ${m.keep_name ?? "The kept record"} loses what the merge filled in. Anything changed since the merge stays as it is now, and permission to email is never raised.`,
  };
}

/** What the undo did, in a sentence or two (after it). */
export function undoSummary(kind: "companies" | "people", r: UndoResult, keepName: string | null): string {
  const noun = kind === "companies" ? (r.restored === 1 ? "company" : "companies") : r.restored === 1 ? "person" : "people";
  const back = { ...r.links_back };
  for (const [t, n] of Object.entries(r.rows_back ?? {})) back[t] = (back[t] ?? 0) + n;
  const links = linksSummary(back);
  let out = `${r.restored.toLocaleString("en-GB")} ${noun} back${links ? `, with ${links}` : ""}.`;
  const kept = keptFields(r.kept_newer ?? []);
  if (kept.length) out += ` ${keepName ?? "The kept record"} keeps its newer ${join(kept)}: ${kept.length === 1 ? "it" : "they"} changed after the merge.`;
  const missing = Object.entries(r.not_back ?? {}).filter(([, n]) => n > 0);
  if (missing.length) out += ` ${join(missing.map(([t, n]) => linkWords(t, n)))} stayed where ${missing.reduce((s, [, n]) => s + n, 0) === 1 ? "it is" : "they are"}: changed or removed since the merge.`;
  for (const n of r.notes ?? []) out += ` ${n}`;
  return out;
}
