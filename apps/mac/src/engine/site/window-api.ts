// Admin › Websites' endpoints in the experimental window runtime (CLIMBOS_RUNTIME=window,
// window-main.ts). There the background window answers /__climbos/ endpoints (window/runtime.ts),
// but the website tasks and the relay client live in this Node engine (serveJobs), so the
// engine answers /__climbos/sites/ itself, as main.ts does, and hands everything else to the
// window. Whether this Mac pulls ("Check now" pulls only on the sending Mac) is the window's
// sending lease, read fresh for each call.

import type { ApiResult, siteIntent } from "./index";

type Caller = { role: string; claims: Record<string, unknown> & { sub?: string } };
type LocalApi = (method: string, path: string, body: unknown, caller: Caller) => Promise<ApiResult>;

export type WindowSitesDeps = {
  /** The engine's website tasks and endpoints, once background jobs have started (null before). */
  sites: () => Pick<ReturnType<typeof siteIntent>, "api"> | null;
  /** Owner or Admin, checked as the caller (IS_TEAM_ADMIN_SQL). */
  isAdmin: (caller: Caller) => Promise<boolean>;
  /** Re-reads the window's status (the sending lease) before a sites call. */
  refresh?: () => Promise<void>;
  /** Every other endpoint: the background window. */
  forward: LocalApi;
};

export function windowLocalApi(deps: WindowSitesDeps): LocalApi {
  return async (method, path, body, caller) => {
    if (!path.startsWith("/__climbos/sites/")) return deps.forward(method, path, body, caller);
    if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
    const sites = deps.sites();
    if (!sites) return { status: 503, body: { message: "climbOS is still starting. Try again in a moment." } };
    await deps.refresh?.().catch(() => undefined);
    return (await sites.api(method, path, body, () => deps.isAdmin(caller))) ?? { status: 404, body: { message: "Not found." } };
  };
}
