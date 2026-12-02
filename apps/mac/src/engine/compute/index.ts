import { setTeamBudget, teamCap } from "../../../../worker/src/team-budget";
import { setRunGate } from "../../../../worker/src/run-gate";
import type { Database } from "../../../../worker/src/db";
import type { ShellClient } from "../shell";
import type { Team } from "../sync/team-core";
import { computeApi, type ComputeApiDeps } from "./api";
import { RelayBudget } from "./budget";
import { LocalCompute } from "./capability";
import { controlsFor, type Query } from "./controls";

// Local compute, phase 1 (docs/local-compute-plan.md): one call from the engine starts
// this Mac's idle monitor and capability report, and gives the paid adapters the team
// budget client. Its endpoints are answered by `api`. Both runtimes (the Node engine
// now, the background window after stage 5) call this the same way.

export { computeApi } from "./api";
export { LocalCompute } from "./capability";
export { RelayBudget } from "./budget";

export type LocalComputeStart = {
  shell: ShellClient;
  query: Query;
  db: Database;
  team: () => Team | null;
  relayUrl: () => string;
  dataDir: string;
  models: () => Promise<string[]>;
  log: (message: string) => void;
  /**
   * Follow the idle monitor and publish the capability report (default). False when the Rust side does it
   * (src-tauri/src/compute_api.rs, `compute` in CLIMBOS_RUST_OWNS): the budget and run gate still start here.
   */
  monitor?: boolean;
};

export function startLocalCompute(o: LocalComputeStart) {
  const budget = new RelayBudget({ team: o.team, relayUrl: o.relayUrl, capOf: (p) => o.db.asService((q) => teamCap(q, p)), log: (m) => o.log(`[budget] ${m}`) });
  setTeamBudget(budget);
  // Manual runs (enrich_now, intent_check_now) wait while this Mac's background work is paused in Admin › Devices.
  setRunGate({
    paused: async () => {
      const id = o.team()?.deviceId;
      if (!id) return null;
      const c = await controlsFor(o.query, id).catch(() => null);
      if (!c?.paused) return null;
      return c.teamPaused ? "Background work is paused for the whole team in Admin › Devices." : "Background work is paused on this Mac in Admin › Devices.";
    },
  });
  const compute = new LocalCompute({ shell: o.shell, query: o.query, deviceId: () => o.team()?.deviceId ?? null, dataDir: o.dataDir, models: o.models, log: (m) => o.log(`[compute] ${m}`) });
  if (o.monitor !== false) void compute.start().catch((e: unknown) => o.log(`[compute] couldn't start: ${e instanceof Error ? e.message : String(e)}`));
  // Settles the relay didn't get are sent again every minute (and before each reservation).
  const retry = setInterval(() => void budget.retryUndelivered(), 60_000);
  retry.unref?.();
  return {
    budget,
    compute,
    api: (method: string, path: string, body: unknown, ctx: Pick<ComputeApiDeps, "isAdmin" | "email">) =>
      computeApi(method, path, body, { compute, budget, query: o.query, thisDevice: () => o.team()?.deviceId ?? null, ...ctx }),
    stop() {
      clearInterval(retry);
      compute.stop();
      setTeamBudget(null);
      setRunGate(null);
    },
  };
}
