// What the Trash holds (supabase/migrations/20261226510000_trash.sql) and how it's named. Client-safe.

export type TrashKind =
  | "company"
  | "person"
  | "deal"
  | "list"
  | "journey"
  | "journey_step"
  | "page"
  | "form_response"
  | "content"
  | "note"
  | "ad_draft"
  | "experiment"
  | "feedback"
  | "offer"
  | "task"
  | "interaction"
  | "tag";

const NOUNS: Record<TrashKind, [string, string]> = {
  company: ["company", "companies"],
  person: ["person", "people"],
  deal: ["deal", "deals"],
  list: ["list", "lists"],
  journey: ["journey", "journeys"],
  journey_step: ["journey step", "journey steps"],
  page: ["page", "pages"],
  form_response: ["form response", "form responses"],
  content: ["post", "posts"],
  note: ["note", "notes"],
  ad_draft: ["ad campaign", "ad campaigns"],
  experiment: ["experiment", "experiments"],
  feedback: ["feedback", "feedback"],
  offer: ["offer", "offers"],
  task: ["task", "tasks"],
  interaction: ["call or meeting", "calls and meetings"],
  tag: ["tag", "tags"],
};

/** "1 company", "240 companies". */
export function trashNoun(kind: TrashKind, n: number): string {
  const [one, many] = NOUNS[kind] ?? ["item", "items"];
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/** The kind as the Trash page's column says it: "Company", "Form response". */
export function trashKindLabel(kind: TrashKind): string {
  const one = (NOUNS[kind] ?? ["item"])[0];
  return one.charAt(0).toUpperCase() + one.slice(1);
}

/** How long the Trash keeps things (trash_days() in the database). */
export const TRASH_DAYS = 30;

/** The search param a delete that redirects adds, so the next page shows the result with Undo (TrashedToast). */
export const TRASHED_PARAM = "trashed";

/** `path` with ?trashed=<item>: the page after a delete shows "Moved … to the Trash" with Undo. */
export function withTrashed(path: string, item: string | null | undefined): string {
  if (!item) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${TRASHED_PARAM}=${encodeURIComponent(item)}`;
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> };

/**
 * Moves one item to the Trash through the signed-in person's client (trash_put: the table's own delete rules).
 * Returns the Trash item for Undo, or null when nothing went (gone already, or not theirs to delete).
 */
export async function trashOne(supabase: RpcClient, ws: string, kind: Exclude<TrashKind, "company" | "person">, id: string | number): Promise<string | null> {
  const { data, error } = await supabase.rpc("trash_put", { ws, kind, ids: [String(id)] });
  if (error) return null;
  return ((data ?? []) as { item: string | null }[])[0]?.item ?? null;
}
