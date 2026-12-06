// Adding people to a list (docs/audit-basics-2026-12.md item 5), shared by the server action and its desktop
// twin (addSelectedToList with contact_ids). A list holds companies or people
// (20261226400000_lists_and_tables.sql): a new name makes a list of people and the people themselves go on it,
// with or without a company. Picking an older list of companies (Find's person sheet still offers them) puts
// their companies on it, as before.

import { peopleFilter } from "@/lib/leads-filters";
import type { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;

const n = (x: number) => x.toLocaleString("en-GB");

export async function addContactsToList(db: Db, workspaceId: string, people: string[], name: string): Promise<{ ok?: string; error?: string }> {
  const { data: list } = await db.from("lead_lists").select("id, kind, entity").eq("workspace_id", workspaceId).eq("name", name).maybeSingle();
  const existing = list as { id: string; kind: string; entity?: string } | null;
  if (existing && existing.entity !== "people") {
    if (existing.kind !== "static") return { error: "That name belongs to a saved filter. Pick another name." };
    const { data: rows } = await db.from("contacts").select("company_id").eq("workspace_id", workspaceId).in("id", people);
    const ids = [...new Set(((rows ?? []) as { company_id: string | null }[]).map((x) => x.company_id).filter((x): x is string => !!x))];
    if (!ids.length) return { error: `"${name}" is a list of companies, and none of them has a company yet. Pick a list of people.` };
    const { data, error } = await db.rpc("add_companies_to_list", { ws: workspaceId, list_name: name, ids, f: null });
    if (error) return { error: "We couldn't add them to the list. Try again." };
    const row = ((data ?? []) as { added: number; total: number }[])[0];
    return { ok: `Added ${n(Number(row?.added ?? 0))} ${Number(row?.added) === 1 ? "company" : "companies"} to "${name}" (a list of companies).` };
  }
  const { data, error } = await db.rpc("add_people_to_list", { ws: workspaceId, list_name: name, ids: people });
  if (error) {
    if (error.code === "23505") return { error: "That name belongs to another list. Pick another name." };
    return { error: "We couldn't add them to the list. Try again." };
  }
  const row = ((data ?? []) as { added: number | string; total: number | string }[])[0];
  const added = Number(row?.added ?? 0);
  const total = Number(row?.total ?? 0);
  if (!total) return { error: "None of those people are in this workspace any more." };
  const already = total - added;
  return { ok: `Added ${n(added)} to "${name}"${already ? `. ${n(already)} ${already === 1 ? "was" : "were"} in it already` : ""}.` };
}

/**
 * "Select all N matching" on Leads › People: everyone the page's search, filters and list match (its search params,
 * `query`) goes on the list, worked out on the server (add_matching_people_to_list, up to 20,000).
 */
export async function addMatchingPeopleToList(db: Db, workspaceId: string, query: string, name: string): Promise<{ ok?: string; error?: string }> {
  const sp = new URLSearchParams(String(query ?? "").slice(0, 6000));
  const { data, error } = await db.rpc("add_matching_people_to_list", { ws: workspaceId, list_name: name, q: sp.get("q")?.slice(0, 200) || null, f: peopleFilter(sp).f });
  if (error) {
    if (error.code === "23505") return { error: "That name belongs to a list of companies. Pick another name." };
    if (error.code === "22023" && /matches/.test(error.message ?? "")) return { error: "Nobody matches these filters any more." };
    return { error: "We couldn't add them to the list. Try again." };
  }
  const row = ((data ?? []) as { added: number | string; total: number | string }[])[0];
  const added = Number(row?.added ?? 0);
  const total = Number(row?.total ?? 0);
  const already = total - added;
  return { ok: `Added ${n(added)} to "${name}"${already ? `. ${n(already)} ${already === 1 ? "was" : "were"} in it already` : ""}.` };
}
