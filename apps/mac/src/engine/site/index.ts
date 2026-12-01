import type { Database } from "../../../../worker/src/db";
import type { Log } from "../../../../worker/src/log";
import { pruneSiteData, runSitePull, type SiteRelay, type SitePullSummary } from "../../../../worker/src/tasks/site-intent";

// First-party website intent on the Mac (docs/site-intent.md): two cron tasks
// on the worker's runner, which only runs cron on the Mac holding the team's
// sending lease (so one Mac pulls; the rows sync to the others), and the
// endpoints Admin › Websites calls.
//
//   site_events_pull  every 5 minutes: register changed sites, pull each
//                     site's queue in batches of 500, fold them in, ack.
//   site_prune        daily: raw rows past each site's retention.

export const SITE_CRONTAB = [
  "*/5 * * * * site_events_pull ?max=1&queue=intent&jobKey=cron_site_events_pull&jobKeyMode=preserve_run_at",
  "31 3 * * * site_prune ?max=1&queue=maintenance&jobKey=cron_site_prune&jobKeyMode=preserve_run_at",
];

export type SiteDeps = {
  db: Database;
  relay: SiteRelay;
  log: Log;
  /** Whether this Mac pulls (holds the sending lease); others only register and read status. */
  pulls: () => boolean;
};

export type ApiResult = { status: number; body: unknown };

export function siteIntent(deps: SiteDeps) {
  let running: Promise<SitePullSummary> | null = null;
  /** One round at a time, whoever asks (cron or Admin's "Check now"). */
  const round = (only?: string) => {
    running ??= runSitePull(deps.db, deps.relay, deps.log, only ? { only } : {}).finally(() => (running = null));
    return running;
  };

  const tasks = {
    site_events_pull: async () => {
      await round();
    },
    site_prune: async () => {
      const r = await pruneSiteData(deps.db);
      deps.log.info("website events: pruned", r);
    },
  };

  /**
   * /__climbos/sites/status { siteId } → the relay's view of a site (queued
   * events, the last one received, refusals) and this Mac's.
   * /__climbos/sites/check { siteId } → registers it now and, on the Mac that
   * pulls, pulls it now. Owner and Admins.
   */
  async function api(method: string, path: string, body: unknown, isAdmin: () => Promise<boolean>): Promise<ApiResult | null> {
    if (!path.startsWith("/__climbos/sites/")) return null;
    if (method !== "POST") return { status: 405, body: { message: "POST only." } };
    if (!(await isAdmin())) return { status: 403, body: { message: "Only the Owner and Admins can set up websites." } };
    const siteId = (body as { siteId?: unknown } | null)?.siteId;
    if (typeof siteId !== "string" || !/^[0-9a-f-]{36}$/i.test(siteId)) return { status: 400, body: { message: "Which website?" } };
    const site = await deps.db.asService(
      async (q) =>
        (await q.query<{ site_key: string; relay_synced_at: string | null; relay_error: string | null; last_pulled_at: string | null }>(
          "select site_key, relay_synced_at, relay_error, last_pulled_at from public.workspace_sites where id = $1 and removed_at is null",
          [siteId],
        )).rows[0],
    );
    if (!site) return { status: 404, body: { message: "Website not found." } };
    if (path === "/__climbos/sites/check") {
      const pulls = deps.pulls();
      const r = pulls ? await round(siteId) : null;
      if (!pulls) {
        // Register only: the sending Mac pulls (two Macs pulling one queue would race).
        await runSitePull(deps.db, { ...deps.relay, pull: async () => ({ events: [], more: false }) }, deps.log, { only: siteId });
      }
      return { status: 200, body: { pulled: r?.events ?? 0, pulls, errors: r?.errors ?? [] } };
    }
    if (path === "/__climbos/sites/status") {
      try {
        const relay = await deps.relay.status(site.site_key);
        return { status: 200, body: { relay, synced: site.relay_synced_at, error: site.relay_error, pulledAt: site.last_pulled_at, pulls: deps.pulls() } };
      } catch (e) {
        return { status: 200, body: { relay: null, relayError: e instanceof Error ? e.message : String(e), synced: site.relay_synced_at, error: site.relay_error, pulledAt: site.last_pulled_at, pulls: deps.pulls() } };
      }
    }
    return { status: 404, body: { message: "Not found." } };
  }

  return { tasks, crontab: SITE_CRONTAB, api };
}
