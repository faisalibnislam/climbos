// GET /healthz for Fly.io checks and Uptime Kuma: 200 when the job runner is
// up and the database answers, 503 otherwise. No details that could leak.

import { createServer, type Server } from "node:http";

export type HealthState = "starting" | "running" | "stopping";

export type HealthDeps = {
  state: () => HealthState;
  /** Resolves if the database answers. */
  ping: () => Promise<void>;
  /** How long a ping result is reused (ms). */
  cacheMs?: number;
  timeoutMs?: number;
  now?: () => number;
};

export function makeHealthCheck(deps: HealthDeps) {
  let last: { at: number; ok: boolean } | null = null;
  const now = deps.now ?? Date.now;
  return async (): Promise<{ ok: boolean; state: HealthState; database: "ok" | "down" }> => {
    const state = deps.state();
    if (!last || now() - last.at > (deps.cacheMs ?? 5_000)) {
      let timer: NodeJS.Timeout | undefined;
      const ok = await Promise.race([
        deps.ping().then(() => true, () => false),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), deps.timeoutMs ?? 2_000);
        }),
      ]);
      clearTimeout(timer);
      last = { at: now(), ok };
    }
    const database = last.ok ? "ok" : "down";
    return { ok: state === "running" && last.ok, state, database };
  };
}

export function createHealthServer(check: ReturnType<typeof makeHealthCheck>): Server {
  return createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if ((req.method === "GET" || req.method === "HEAD") && path === "/healthz") {
      check().then(
        (h) => {
          res.writeHead(h.ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(req.method === "HEAD" ? undefined : JSON.stringify(h));
        },
        () => {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(req.method === "HEAD" ? undefined : JSON.stringify({ ok: false }));
        },
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
}
