// Owners, tags and lead status (supabase/migrations/20261226600000_owners_tags_status.sql): the words, colours and
// address filters the pages, menus and bulk bars share. Client-safe.

// (Self-contained: lib/leads-filters.ts reads these filters too, through marksFilter.)
type SearchParams = Record<string, string | string[] | undefined>;
const param = (sp: SearchParams | URLSearchParams, k: string, max = 100): string => {
  const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
  return ((Array.isArray(v) ? v[0] : v) ?? "").trim().slice(0, max);
};
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export const LEAD_STATUSES = ["new", "contacted", "replied", "meeting", "customer", "not_a_fit"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export const isLeadStatus = (v: unknown): v is LeadStatus => typeof v === "string" && (LEAD_STATUSES as readonly string[]).includes(v);

export const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New",
  contacted: "Contacted",
  replied: "Replied",
  meeting: "Meeting booked",
  customer: "Customer",
  not_a_fit: "Not a fit",
};

/** Pill tones: the app's green, orange, red and neutral only. */
export type MarkTone = "neutral" | "good" | "warn" | "bad";
export const LEAD_STATUS_TONE: Record<LeadStatus, MarkTone> = {
  new: "neutral",
  contacted: "warn",
  replied: "good",
  meeting: "good",
  customer: "good",
  not_a_fit: "bad",
};

export const TAG_COLORS = ["neutral", "green", "orange", "red"] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export const isTagColor = (v: unknown): v is TagColor => typeof v === "string" && (TAG_COLORS as readonly string[]).includes(v);
export const TAG_TONE: Record<TagColor, MarkTone> = { neutral: "neutral", green: "good", orange: "warn", red: "bad" };
export const TAG_COLOR_LABEL: Record<TagColor, string> = { neutral: "Grey", green: "Green", orange: "Orange", red: "Red" };

export type Tag = { id: string; name: string; color: TagColor };
export type Member = { id: string; name: string };

/** What an action runs on: companies, people, deals or Unibox conversations. */
export type MarkKind = "company" | "person" | "deal" | "thread";
/** The ticked rows, or (companies and people) every row the page's filters match (`query`: the address's params). */
export type MarkTarget = { kind: MarkKind; ids?: string[]; query?: string };

/** `?owner=`: me, none (no owner) or a teammate's id. */
export function readOwner(sp: SearchParams | URLSearchParams): string | null {
  const v = param(sp, "owner", 40);
  return v === "me" || v === "none" || isUuid(v) ? v : null;
}

/** `?status=`: one or more lead statuses, comma-separated. */
export function readStatuses(sp: SearchParams | URLSearchParams): LeadStatus[] {
  return [...new Set(param(sp, "status", 120).split(",").filter(isLeadStatus))];
}

/** `?tags=` (tag ids, comma-separated, at most 20) and `?tag_mode=all` (every tag; any by default). */
export function readTags(sp: SearchParams | URLSearchParams): { ids: string[]; all: boolean } {
  const ids = [...new Set(param(sp, "tags", 800).split(",").filter(isUuid))].slice(0, 20);
  return { ids, all: param(sp, "tag_mode") === "all" };
}

/** The filter as companies_matching(), contact_search() and the pipeline take it (keys left out when not set). */
export function marksFilter(sp: SearchParams | URLSearchParams): Record<string, string> {
  const f: Record<string, string> = {};
  const owner = readOwner(sp);
  if (owner) f.owner = owner;
  const statuses = readStatuses(sp);
  if (statuses.length) f.status = statuses.join(",");
  const tags = readTags(sp);
  if (tags.ids.length) {
    f.tags = tags.ids.join(",");
    if (tags.all) f.tag_mode = "all";
  }
  return f;
}

/** The filter chips' words. */
export function ownerText(v: string, members: ReadonlyMap<string, string>): string {
  return v === "me" ? "Owner: me" : v === "none" ? "No owner" : `Owner: ${members.get(v) ?? "someone who left"}`;
}
export function statusText(v: string): string {
  return `Status: ${v.split(",").filter(isLeadStatus).map((s) => LEAD_STATUS_LABEL[s]).join(" or ")}`;
}
export function tagsText(ids: string[], all: boolean, tags: ReadonlyMap<string, string>): string {
  const names = ids.map((id) => tags.get(id) ?? "a deleted tag");
  return `Tagged ${names.join(all ? " and " : " or ")}`;
}

/** A teammate's name as the app shows it. */
export function memberName(m: { full_name?: string | null; email?: string | null }): string {
  return m.full_name?.trim() || m.email || "Someone on the team";
}

/** An owner's name as a cell shows it: "You" for the signed-in person, null for no owner. */
export function ownerName(ctx: { me: string | null; members: Member[] }, id: string | null | undefined): string | null {
  if (!id) return null;
  if (id === ctx.me) return "You";
  return ctx.members.find((m) => m.id === id)?.name ?? "Someone who left";
}
