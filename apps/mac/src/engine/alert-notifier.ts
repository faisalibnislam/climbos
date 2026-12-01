// macOS notifications for alerts (docs/intelligence-plan.md, step 4), on every Mac
// for the person signed in there: the worker's intel_alerts task writes alerts on
// whichever Mac holds the sending lease, sync brings them to every Mac, and each
// engine shows its own person's High and Very High ones through the shell's
// notification plugin (the "notify" shell command). Many arriving together become
// one summary. Clicking one opens its page in the window (lib.rs).
//
// The person's choices (user_settings.alert_prefs: the Mac channel, mute) are
// checked with public.alert_channel_on(), and the alert types they keep on for the
// Mac (user_settings.alert_types_off) with public.alert_type_on(). What has been shown is remembered on
// this Mac only (climbos_local.settings "alerts_notified_through"), never synced,
// so each Mac shows each alert once. The first run starts from now: alerts from
// before the app started are in the bell, not thrown at the person at launch.
//
// A small indexed query once a minute; nothing runs without the shell.

import { macNotificationsFor, type MacAlert } from "@climbos/leads/intel";
import type { ShellClient } from "./shell";

export const CURSOR_KEY = "alerts_notified_through";
export const NOTIFY_EVERY_MS = 60_000;

type Query = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export type AlertNotifierDeps = {
  query: Query;
  shell: Pick<ShellClient, "available" | "request">;
  /** The person signed in on this Mac (null: nobody, nothing is shown). */
  userId: () => string | null;
  log?: (message: string) => void;
};

/** One pass: shows what arrived since the last pass. Returns how many notifications were shown. */
export async function notifyNewAlerts(deps: AlertNotifierDeps): Promise<number> {
  const uid = deps.userId();
  if (!deps.shell.available || !uid) return 0;
  const now = String((await deps.query("select now()::text as now")).rows[0]?.now);
  const saved = (await deps.query("select value from climbos_local.settings where key = $1", [CURSOR_KEY])).rows[0]?.value as string | undefined;
  const save = (at: string) => deps.query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [CURSOR_KEY, at]);
  if (!saved) {
    await save(now);
    return 0;
  }
  const rows = (
    await deps.query(
      `select a.id::text, w.slug, a.type, a.level, a.title, a.body, public.workspace_path(a.workspace_id, a.page) as link, a.created_at::text as created_at
       from public.intel_alerts a
       join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = $1
       join public.workspaces w on w.id = a.workspace_id
       where a.created_at > $2::timestamptz and a.created_at <= $3::timestamptz
         and public.alert_type_on($1, 'mac', a.type)
       order by a.created_at
       limit 200`,
      [uid, saved, now],
    )
  ).rows;
  // Move on before showing, so a failed notification is never repeated every minute.
  await save(now);
  if (!rows.length) return 0;
  const on = Boolean((await deps.query("select public.alert_channel_on($1, 'mac') as on", [uid])).rows[0]?.on);
  if (!on) return 0;
  const alerts: MacAlert[] = rows.map((r) => ({
    id: String(r.id),
    workspaceSlug: String(r.slug),
    type: String(r.type),
    level: String(r.level),
    title: String(r.title),
    body: (r.body as string | null) ?? null,
    link: typeof r.link === "string" ? r.link : "/app",
  }));
  let shown = 0;
  for (const n of macNotificationsFor(alerts)) {
    try {
      await deps.shell.request("notify", { title: n.title, body: n.body, link: n.link }, 10_000);
      shown += 1;
    } catch (e) {
      deps.log?.(`notification not shown: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return shown;
}

/** Checks once a minute until stopped. */
export function startAlertNotifier(deps: AlertNotifierDeps, everyMs = NOTIFY_EVERY_MS): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await notifyNewAlerts(deps);
    } catch (e) {
      deps.log?.(`alert check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
