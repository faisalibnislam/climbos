// /api/search (route.ts) in the desktop app: the command palette's workspace
// search, answered in the window through the signed-in person's client.
// search_workspace() checks that they are a member and returns nothing otherwise.
//
// Wiring (shared file, not done from the Leads branch): in the bundle,
// command-palette-dialog.tsx calls searchWorkspace(workspaceId, term) instead of
// fetching /api/search, which only the Next.js server answers.

import { db } from "@/desktop/data/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same answer as GET /api/search?ws=…&q=…: `{ results }`, or `{ results: [], error }` when the search failed. */
export async function searchWorkspace(ws: string, query: string): Promise<{ results: unknown[]; error?: string }> {
  const q = query.trim().slice(0, 100);
  if (!UUID.test(ws) || q.length < 1) return { results: [] };
  const { data, error } = await db().rpc("search_workspace", { ws, q, per_kind: 5 });
  if (error) return { results: [], error: "Search failed." };
  return { results: (data ?? []) as unknown[] };
}
