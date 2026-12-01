// Starts the AI router for the engine process: the local model port and the
// cloud spending limits (docs/mac-architecture-plan.md stage 2b). Shared by
// whichever runtime owns the models service, so main.ts calls one function.

import { setCloudBudget, setLocalAi } from "../../../../../packages/plan/src/ai";
import type { RelayBudget } from "../compute/budget";
import type { ShellClient } from "../shell";
import { createLocalAiPort } from "./ai-local";
import { relayCloudBudget, type SpendAlert } from "./cloud-budget";
import type { LocalModelsService } from "./service";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

const SENT_KEY = "ai_spend_alerts";

export function startAiRouter(o: {
  shell: ShellClient;
  models: LocalModelsService;
  dataDir: string;
  db: Db;
  relay: () => RelayBudget | null;
  notify?: (n: { title: string; body: string; link: string }) => Promise<void>;
  log?: (m: string) => void;
}) {
  const query = (sql: string, params?: unknown[]) => o.db.query(sql, params);
  const log = o.log ?? ((m: string) => process.stderr.write(`[ai] ${m}\n`));
  setLocalAi(createLocalAiPort({ shell: o.shell, models: o.models, dataDir: o.dataDir, query, log }));

  // Alerts sent this month, kept across restarts in climbos_local.settings.
  const sent = new Set<string>();
  void query("select value from climbos_local.settings where key = $1", [SENT_KEY])
    .then((r) => {
      for (const k of JSON.parse(String(r.rows[0]?.value ?? "[]")) as string[]) sent.add(k);
    })
    .catch(() => undefined);
  const alert = async (a: SpendAlert) => {
    const month = new Date().toISOString().slice(0, 7);
    await query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [
      SENT_KEY,
      JSON.stringify([...sent].filter((k) => k.startsWith(month))),
    ]).catch(() => undefined);
    // The bell for Owners and Admins in every workspace, and one Mac notification.
    const ws = (await query("select id, slug from public.workspaces order by created_at").catch(() => ({ rows: [] }))).rows;
    for (const w of ws) {
      await query("select public.notify($1, 'ai.spend_limit', $2, $3, $4, 'owners')", [w.id, a.title, a.body, `/app/${String(w.slug)}/settings`]).catch((e: unknown) =>
        log(`spend alert not written: ${e instanceof Error ? e.message : String(e)}`),
      );
    }
    await o.notify?.({ title: a.title, body: a.body, link: "/admin/settings#local-ai" }).catch(() => undefined);
  };
  setCloudBudget(relayCloudBudget({ relay: o.relay, query, alert, sent, log }));
}
