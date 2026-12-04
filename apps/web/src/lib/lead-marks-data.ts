// What the owner, status and tag controls need from the database: the team (who can own things), the workspace's
// tags and who is signed in. Pages load it once and pass it down (lib/lead-marks.ts has the client-safe parts).

import { createClient, currentUser } from "@/lib/supabase/server";
import { isTagColor, memberName, type Member, type Tag } from "@/lib/lead-marks";

export type MarksData = { me: string | null; members: Member[]; tags: Tag[] };

type Client = Awaited<ReturnType<typeof createClient>>;

export async function loadMarks(supabase: Client, ws: string): Promise<MarksData> {
  const [membersRes, tagsRes, user] = await Promise.all([
    supabase.rpc("workspace_member_profiles", { ws }),
    supabase.from("tags").select("id, name, color").eq("workspace_id", ws).order("name").limit(500),
    currentUser(),
  ]);
  const members = ((membersRes.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((m) => ({ id: m.id, name: memberName(m) }));
  const tags = ((tagsRes.data ?? []) as { id: string; name: string; color: string }[]).map((t) => ({ id: t.id, name: t.name, color: isTagColor(t.color) ? t.color : "neutral" }));
  return { me: user?.id ?? null, members, tags };
}

/** Each record's tag ids, for a page of companies or people. */
export async function tagsOf(supabase: Client, kind: "company" | "person", ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const { data } =
    kind === "company"
      ? await supabase.from("company_tags").select("record:company_id, tag_id").in("company_id", ids)
      : await supabase.from("contact_tags").select("record:contact_id, tag_id").in("contact_id", ids);
  for (const r of (data ?? []) as { record: string; tag_id: string }[]) out.set(r.record, [...(out.get(r.record) ?? []), r.tag_id]);
  return out;
}

/** One record's owner, lead status (and whether climbOS suggested it) and tags, for its page's header. */
export async function marksOfRecord(
  supabase: Client,
  kind: "company" | "person" | "deal",
  id: string,
): Promise<{ owner: string | null; status: string | null; auto: boolean; tagIds: string[] }> {
  if (kind === "deal") {
    const { data } = await supabase.from("deals").select("assignee").eq("id", id).maybeSingle();
    return { owner: (data as { assignee?: string | null } | null)?.assignee ?? null, status: null, auto: false, tagIds: [] };
  }
  const [row, tags] = await Promise.all([
    supabase.from(kind === "company" ? "companies" : "contacts").select("assignee, lead_status, lead_status_manual").eq("id", id).maybeSingle(),
    tagsOf(supabase, kind, [id]),
  ]);
  const r = row.data as { assignee: string | null; lead_status: string; lead_status_manual: boolean } | null;
  return { owner: r?.assignee ?? null, status: r?.lead_status ?? "new", auto: !r?.lead_status_manual, tagIds: tags.get(id) ?? [] };
}
