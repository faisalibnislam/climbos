import type { LocalPg } from "../local-supabase/pg";

// Engage and Understand's engine endpoints (/__climbos/engage/…), for the
// desktop window's action twins (apps/web/src/app/*-actions.desktop.ts):
// the few writes that need the service role, which never reaches the
// window. Each one checks the caller first, as the server action did.
//
//   POST /__climbos/engage/landing-form    submitLandingForm: a lead form on a published landing page
//   POST /__climbos/engage/forget-google   disconnectGoogle "delete synced numbers": daily_facts from Google
//
// AI runs (Insights themes, the weekly brief, Ask climbOS) go through the
// shared /__climbos/ai/run instead; store syncs and segments go to the job
// queue (commerce_sync), which the engine's worker runs.

export type EngageCaller = { role: string; claims: { sub?: string; [k: string]: unknown } };
export type EngageAnswer = { status: number; body: unknown };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Is the path one of these endpoints? (localApi hands them here.) */
export const isEngagePath = (path: string) => path.startsWith("/__climbos/engage/");

export async function engageApi(method: string, path: string, body: unknown, caller: EngageCaller, pg: LocalPg): Promise<EngageAnswer> {
  if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
  if (method !== "POST") return { status: 405, body: { message: "Use POST." } };
  const b = (body ?? {}) as Record<string, unknown>;

  if (path === "/__climbos/engage/landing-form") {
    // The database reads the form's settings and consent wording from the approved page itself.
    const fields = b.fields && typeof b.fields === "object" && !Array.isArray(b.fields) ? (b.fields as Record<string, unknown>) : null;
    if (!fields) return { status: 400, body: { message: "Enter your email address." } };
    const clean = Object.fromEntries(
      Object.entries(fields)
        .filter(([k, v]) => ["email", "name", "phone", "message"].includes(k) && typeof v === "string")
        .map(([k, v]) => [k, str(v, k === "message" ? 5000 : 254)]),
    );
    try {
      const r = await pg.as("service_role", { role: "service_role" }, (tx) =>
        tx.query<{ id: string | null }>("select public.submit_landing_form($1, $2, $3, $4::jsonb, $5, $6, $7) as id", [
          str(b.wsSlug, 60),
          str(b.page, 70),
          str(b.block, 80),
          JSON.stringify(clean),
          b.enquiryConsent === true,
          b.marketingConsent === true,
          /^[0-9a-f]{64}$/.test(str(b.uaHash, 64)) ? str(b.uaHash, 64) : null,
        ]),
      );
      return { status: 200, body: { id: r.rows[0]?.id ?? null } };
    } catch (e) {
      // The function's own messages are written for people; the twin decides which to show.
      return { status: 400, body: { message: e instanceof Error ? e.message.slice(0, 300) : "We couldn't send that." } };
    }
  }

  if (path === "/__climbos/engage/forget-google") {
    const ws = str(b.workspaceId, 60);
    if (!UUID.test(ws)) return { status: 400, body: { message: "Workspace not found." } };
    const can = await pg.as("authenticated", caller.claims, (tx) => tx.query<{ ok: boolean }>("select public.can_edit_workspace($1) as ok", [ws]));
    if (can.rows[0]?.ok !== true) return { status: 403, body: { message: "Only owners and editors can disconnect Google." } };
    const r = await pg.as("service_role", { role: "service_role" }, (tx) => tx.query("delete from public.daily_facts where workspace_id = $1 and source = 'google'", [ws]));
    return { status: 200, body: { deleted: r.affectedRows ?? 0 } };
  }

  return { status: 404, body: { message: "Not found." } };
}
