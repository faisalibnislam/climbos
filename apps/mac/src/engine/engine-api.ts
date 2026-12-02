import { join } from "node:path";
import type { Database } from "../../../worker/src/db";
import { aiApi } from "./desktop-api/ai";
import { desktopApi } from "./desktop-api";
import { engageApi, isEngagePath } from "./desktop-api/engage";
import { leadsApi } from "./desktop-api/leads";
import { outreachApi } from "./desktop-api/outreach";
import type { LocalPg } from "./local-supabase/pg-core";
import { LocalStorage } from "./local-supabase/storage";
import { modelsApi } from "./models/api";
import { aiAdminView, saveAiSettings } from "./models/ai-admin";
import type { ModelManager } from "./models/manager";
import type { LocalModelsService } from "./models/service";
import type { siteIntent } from "./site";
import type { startLocalCompute } from "./compute";
import { IS_TEAM_ADMIN_SQL } from "./team-roles";
import { startupReport } from "./startup-steps";
import type { LaunchProgress } from "./protocol";
import { sharedRankStore, SITE_METRIC_SETTINGS } from "@climbos/seo";

// The engine's /__climbos/ endpoints for the desktop bundle that need Node
// (secrets, provider OAuth on a loopback port, the worker's AI runner, the
// local models, the website relay), shared by both runtimes: main.ts (the
// Node engine owns the database) and window-main.ts (CLIMBOS_RUNTIME=window,
// the database is the background window's, reached through remote-pg.ts).
// Each answers its own paths; null means "not one of these" and the caller
// goes on to its own (team, sync, devices).

export type Caller = { role: string; claims: { sub?: string; email?: string; [k: string]: unknown } };
export type Answer = { status: number; body: unknown };

export type EngineApiDeps = {
  pg: LocalPg;
  /** The worker's database interface (the AI runner's accounting). */
  workerDb: () => Database;
  /** What the worker and the web app read from their environment on this computer (keys, provider clients). */
  env: () => Record<string, string | undefined>;
  dataDir: string;
  storageSecret: () => string;
  sites: () => ReturnType<typeof siteIntent> | null;
  models: () => LocalModelsService | null;
  /** The model manager (Admin › Local AI models: versions, update checks, gates, switches, rollbacks), with the models. */
  modelManager?: () => ModelManager | null;
  signOut: () => void;
  openUrl: (url: string) => void;
  /** Local compute (compute/): Admin › Devices › Background work, `/__climbos/devices/compute`. Null while starting. */
  compute?: () => ReturnType<typeof startLocalCompute> | null;
  /** Whether "Connect Gmail/Outlook" can run here (the engine's own loopback flow, connections.ts). */
  connectServed: () => boolean;
  /** The launch progress the shell's launch screen shows (main.ts and window-main.ts keep it). */
  launch?: () => LaunchProgress;
  log: (line: string) => void;
};

/** Owner or Admin (one team role, migration 20261201060000). */
export async function isTeamAdmin(pg: LocalPg, caller: Caller): Promise<boolean> {
  const r = await pg.as("authenticated", caller.claims as Record<string, unknown>, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL));
  return r.rows[0]?.ok === true;
}

export { workerModelDeps } from "./models/worker-deps";

/**
 * "Open in browser" from the window's link menu (apps/web/src/desktop/shell/link-menu.tsx): a web page opens in the
 * person's browser through the shell's opener, never inside the climbOS window. Web addresses only.
 */
export function openUrlAnswer(method: string, body: unknown, openUrl: (url: string) => void): Answer {
  if (method !== "POST") return { status: 405, body: { message: "Use POST." } };
  const raw = (body as { url?: unknown } | null)?.url;
  let url: URL | null = null;
  try {
    url = typeof raw === "string" && raw.length <= 4096 ? new URL(raw) : null;
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return { status: 400, body: { message: "Only web addresses open in the browser." } };
  openUrl(url.href);
  return { status: 200, body: { ok: "Opened" } };
}

export async function engineEndpoints(method: string, path: string, body: unknown, caller: Caller, deps: EngineApiDeps): Promise<Answer | null> {
  if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
  const { pg } = deps;
  // Errors in the window (apps/web/src/desktop/runtime/report.ts), into this log: nobody sees the window's console.
  if (path === "/__climbos/client-log") {
    if (method !== "POST") return { status: 405, body: { message: "Use POST." } };
    const b = (body ?? {}) as { level?: unknown; message?: unknown; path?: unknown };
    const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\r\n]+/g, " ").slice(0, n);
    deps.log(`[window] ${clean(b.level, 8)} ${clean(b.path, 200)}: ${clean(b.message, 1000)}`);
    return { status: 204, body: undefined };
  }
  if (path === "/__climbos/open-url") return openUrlAnswer(method, body, deps.openUrl);
  // The desktop bundle's startup view (src/desktop/startup.ts): which start-up steps run now, and the launch step.
  if (path === "/__climbos/startup") {
    const launch = deps.launch?.();
    return { status: 200, body: { launch: launch ? { step: launch.step, detail: launch.detail ?? null } : null, ...startupReport() } };
  }
  // Admin › Settings › Free data sources: Common Crawl's link rank file on this Mac (the web app's
  // app/admin/rank-file-actions.ts). Owners and Admins; the switch is saved as the person.
  if (path === "/__climbos/admin/rank-file" || path.startsWith("/__climbos/admin/rank-file/")) {
    const admin = await isTeamAdmin(pg, caller);
    const store = sharedRankStore(deps.env());
    if (method === "GET") return { status: 200, body: admin ? { available: store.enabled, status: await store.status() } : { available: false, status: { state: "missing" } } };
    if (!admin) return { status: 403, body: { message: "Only an Owner or Admin can change the rank file." } };
    const setSwitch = (on: boolean) => pg.as("authenticated", caller.claims as Record<string, unknown>, (tx) => tx.query("select public.admin_set_setting($1, to_jsonb($2::boolean))", [SITE_METRIC_SETTINGS.ranks, on]));
    if (path === "/__climbos/admin/rank-file/download") {
      if (!store.enabled) return { status: 409, body: { message: "Link ranks need the data folder." } };
      await setSwitch(true);
      // Progress and failures go to the status file the control reads.
      void store.download().catch(() => undefined);
      return { status: 200, body: { ok: "Downloading" } };
    }
    if (path === "/__climbos/admin/rank-file/remove") {
      await store.remove();
      await setSwitch(false);
      return { status: 200, body: { ok: "Removed" } };
    }
    return { status: 404, body: { message: "Not found." } };
  }
  // Leads (desktop-api/leads.ts).
  const leads = await leadsApi(method, path, body, { db: pg.db });
  if (leads) return leads;
  // Admin › Websites: relay status and "Check now" (site/index.ts), Owner and Admins.
  const sites = deps.sites();
  if (sites && path.startsWith("/__climbos/sites/")) {
    const r = await sites.api(method, path, body, () => isTeamAdmin(pg, caller));
    if (r) return r;
  }
  // Engage and Understand's service-role writes (desktop-api/engage.ts).
  if (isEngagePath(path)) return engageApi(method, path, body, caller, pg);
  // Settings and Admin: admin secrets, account deletion, one-click connections (desktop-api/).
  const storage = () => new LocalStorage(join(deps.dataDir, "storage"), deps.storageSecret());
  const desktop = await desktopApi(method, path, body, caller, {
    pg,
    removeFiles: (bucket, paths) => void storage().remove(bucket, paths),
    listFiles: (bucket, prefix) => storage().list(bucket, prefix),
    env: deps.env,
    signOut: deps.signOut,
    openUrl: deps.openUrl,
  });
  if (desktop) return desktop;
  // Outreach (desktop-api/outreach.ts).
  const outreach = await outreachApi(method, path, { env: deps.env(), connectServed: deps.connectServed });
  if (outreach) return outreach;
  // AI for the window (desktop-api/ai.ts): runs a feature with the workspace's key; keys never reach the window.
  if (path.startsWith("/__climbos/ai/")) {
    const out = await aiApi(method, path, body, caller, { pg, db: deps.workerDb(), env: deps.env, log: (m, d) => deps.log(`[ai] ${m} ${d ?? ""}`) });
    if (out) return out;
  }
  // Local compute (compute/api.ts): each Mac's pause and caps, capabilities, the team budget.
  if (path === "/__climbos/devices/compute") {
    const compute = deps.compute?.();
    if (!compute) return { status: 503, body: { message: "Still starting." } };
    return compute.api(method, path, body, { isAdmin: () => isTeamAdmin(pg, caller), email: () => (typeof caller.claims.email === "string" ? caller.claims.email : null) });
  }
  // Admin › Settings › Local AI models: what's installed, downloads, removal and the step switches.
  if (path === "/__climbos/models" || path.startsWith("/__climbos/models/")) {
    const models = deps.models();
    if (!models) return { status: 503, body: { message: "Still starting." } };
    // Admin › Settings › AI (local AI router, main 1.1.03): the view and its settings, as main.ts had them.
    const query = (sql: string, params?: unknown[]) => pg.db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>;
    return modelsApi(models, method, path, body, {
      canManage: () => isTeamAdmin(pg, caller),
      actor: () => (typeof caller.claims.sub === "string" ? caller.claims.sub : null),
      actorName: () => {
        const meta = caller.claims.user_metadata as { name?: unknown; full_name?: unknown } | undefined;
        const n = typeof meta?.name === "string" ? meta.name : typeof meta?.full_name === "string" ? meta.full_name : null;
        return n || (typeof caller.claims.email === "string" ? caller.claims.email : null);
      },
      manager: deps.modelManager?.() ?? null,
      ai: { view: () => aiAdminView({ query, models, relay: () => deps.compute?.()?.budget ?? null }), save: (b) => saveAiSettings(query, b, typeof caller.claims.sub === "string" ? caller.claims.sub : null) },
    });
  }
  return null;
}
