import type { PGlite } from "@electric-sql/pglite";
import { readConfig } from "../../../worker/src/config";
import { makeRustOvertureQuery } from "../engine/directory/overture";
import { LocalModelsService } from "../engine/models/service";
import { workerModelDeps } from "../engine/models/worker-deps";
import { makeShellRenderer } from "../engine/page-reader";
import { askEngine } from "./engine-ask";
import { startAiRouter } from "../engine/models/router-start";
import type { RelayBudget } from "../engine/compute/budget";
import { setProfileModels } from "../../../worker/src/profiles";
import { WindowModelCatalog } from "./model-catalog";
import { controlsFor } from "../engine/compute/controls";
import { windowShellClient } from "./shell-services";
import type { ShellServices } from "./worker-tasks";

// The shell's services for this window's tasks (stage 5, step 4), built once: the page reader,
// the local models (their own LocalModelsService, the files seen through `models.sizes`) and
// Overture on the shell's DuckDB, as window-main.ts builds them for the engine.

export async function windowShellServices(o: { db: PGlite; dataDir: string; env: () => Record<string, string | undefined>; log: (line: string) => void; relay?: () => RelayBudget | null; notify?: (n: { title: string; body: string; link: string }) => Promise<void>; deviceId?: () => string | null }): Promise<ShellServices> {
  const shell = windowShellClient();
  const config = readConfig({ DATABASE_URL: "postgres://localhost/climbos-window", ...o.env() } as NodeJS.ProcessEnv);
  const models = new LocalModelsService({
    shell,
    dataDir: o.dataDir,
    query: (text, params) => o.db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>,
    env: o.env() as NodeJS.ProcessEnv,
    files: { sizes: async (paths) => (await shell.request<{ sizes: (number | null)[] }>("models.sizes", { paths }, 10_000)).sizes },
    log: (m) => o.log(`[models] ${m}`),
  });
  // The model manager's catalogue (pinned versions, this Mac's gate), read from what the engine saves.
  const catalog = new WindowModelCatalog(o.db, models);
  await catalog.start().catch((e: unknown) => o.log(`[models] catalogue not read: ${e instanceof Error ? e.message : String(e)}`));
  models.catalog = catalog;
  // The AI router's local side in this window (main's local AI): the worker's AI calls made by this window's tasks use
  // the Mac's models first, cloud AI within the team's limits (the window's own relay budget). Company profiles and
  // job-post needs use the models through the same provider as in the engine.
  startAiRouter({ shell, models, dataDir: o.dataDir, db: { query: (sql, params) => o.db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }> }, relay: o.relay ?? (() => null), notify: o.notify, log: (m) => o.log(`[ai] ${m}`) });
  setProfileModels({ profile: models.profileModels, needs: models.needsModels, slot: models.runInSlot });
  return {
    render: makeShellRenderer(shell, { onError: (error) => o.log(`[jobs] page reader unavailable: ${error}`) }),
    overtureQuery: config.overture.enabled
      ? makeRustOvertureQuery({ memoryLimit: `${config.overture.memoryLimitMb}MB`, threads: config.overture.threads, host: { request: (c, p, t) => shell.request(c, p, t ?? 2 ** 31 - 1), on: (t, h) => shell.on(t, h), pid: () => null, close: () => {} } })
      : null,
    ...workerModelDeps(models, true),
    computePaused: async () => {
      const id = o.deviceId?.();
      return id ? (await controlsFor((sql, params) => o.db.query(sql, params) as never, id)).paused : false;
    },
    // The Directory stays in the engine (step 4 of "Left"): enrichment asks it for a company's domain.
    directoryDomain: (name) => askEngine<string | null>("directory.companyDomain", { name }).catch(() => null),
  };
}
