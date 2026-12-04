// Adding a company that was removed from Companies brings it back instead of failing as a duplicate
// (supabase/migrations/20261226100000_company_remove.sql). For "Type one in": a direct insert, which the
// database refuses outright when the website is already saved, so the restore can't happen inside it.

type Db = {
  from: (t: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

/** The removed company with this website, restored; null when there isn't one (or it couldn't be restored). */
export async function restoreRemovedByDomain(db: Db, workspaceId: string, domain: string | null): Promise<{ id: string; name: string } | null> {
  if (!domain) return null;
  const { data } = await db.from("companies").select("id, name").eq("workspace_id", workspaceId).eq("domain", domain).not("removed_at", "is", null).maybeSingle();
  const found = data as { id: string; name: string } | null;
  if (!found) return null;
  const { error } = await db.rpc("restore_companies", { ws: workspaceId, ids: [found.id] });
  return error ? null : found;
}
