import type { PGlite } from "@electric-sql/pglite";
import { readConfig } from "../../../worker/src/config";
import { makeRustOvertureQuery } from "../engine/directory/overture";
import { LocalModelsService } from "../engine/models/service";
import { workerModelDeps } from "../engine/models/worker-deps";
import { makeShellRenderer } from "../engine/page-reader";
import { askEngine } from "./engine-ask";
import { windowShellClient } from "./shell-services";
import type { ShellServices } from "./worker-tasks";

// The shell's services for this window's tasks (stage 5, step 4), built once: the page reader,
// the local models (their own LocalModelsService, the files seen through `models.sizes`) and
// Overture on the shell's DuckDB, as window-main.ts builds them for the engine.

export function windowShellServices(o: { db: PGlite; dataDir: string; env: () => Record<string, string | undefined>; log: (line: string) => void }): ShellServices {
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
  return {
    render: makeShellRenderer(shell, { onError: (error) => o.log(`[jobs] page reader unavailable: ${error}`) }),
    overtureQuery: config.overture.enabled
      ? makeRustOvertureQuery({ memoryLimit: `${config.overture.memoryLimitMb}MB`, threads: config.overture.threads, host: { request: (c, p, t) => shell.request(c, p, t ?? 2 ** 31 - 1), on: (t, h) => shell.on(t, h), pid: () => null, close: () => {} } })
      : null,
    ...workerModelDeps(models, true),
    // The Directory stays in the engine (step 4 of "Left"): enrichment asks it for a company's domain.
    directoryDomain: (name) => askEngine<string | null>("directory.companyDomain", { name }).catch(() => null),
  };
}
