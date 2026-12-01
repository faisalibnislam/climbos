import type { PGlite } from "@electric-sql/pglite";

// Leads in the desktop bundle (docs/stage4-conversion.md, "Engine endpoints"):
// /__climbos/leads/… on the engine's local server, for what the window can't
// read itself. localApi answers 401 before this runs unless someone is signed in.
//
//   GET /__climbos/leads/paid-lookups → { available }   whether the platform has an
//       active BetterContact key (Leads › Settings shows the paid options). Only
//       whether, never the key: the same answer the web app's platform cache gives
//       every visitor.

export type LeadsApiDeps = { db: Pick<PGlite, "query"> };

/** The answer for a /__climbos/leads/… path, or null when the path isn't one of these. */
export async function leadsApi(method: string, path: string, _body: unknown, deps: LeadsApiDeps): Promise<{ status: number; body: unknown } | null> {
  if (!path.startsWith("/__climbos/leads/")) return null;
  if (method === "GET" && path === "/__climbos/leads/paid-lookups") {
    const r = await deps.db.query<{ available: boolean }>("select exists (select 1 from public.platform_secrets where provider = 'bettercontact' and active) as available");
    return { status: 200, body: { available: r.rows[0]?.available === true } };
  }
  return { status: 404, body: { message: "Not found." } };
}
