import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { EngineEvent, EngineRequest, EngineResponse } from "./protocol";

// Line-delimited JSON over stdin/stdout (docs/Plan.md 10.4b: no local port).

export type Handler = (params: unknown) => unknown | Promise<unknown>;

export function serveRpc(input: Readable, output: Writable, handlers: Record<string, Handler>, onClose: () => void) {
  const write = (msg: EngineEvent | EngineResponse) => output.write(`${JSON.stringify(msg)}\n`);
  const lines = createInterface({ input });

  lines.on("line", async (line) => {
    if (!line.trim()) return;
    let req: EngineRequest;
    try {
      req = JSON.parse(line) as EngineRequest;
    } catch {
      write({ event: "error", message: "The engine received a message it couldn't read." });
      return;
    }
    const handler = handlers[req.method];
    if (!handler) {
      write({ id: req.id, error: `Unknown method: ${req.method}` });
      return;
    }
    try {
      write({ id: req.id, result: (await handler(req.params)) ?? null });
    } catch (e) {
      write({ id: req.id, error: e instanceof Error ? e.message : String(e) });
    }
  });
  // The app closed our stdin (it quit or crashed): stop too.
  lines.on("close", onClose);

  return { emit: (event: EngineEvent) => write(event) };
}
