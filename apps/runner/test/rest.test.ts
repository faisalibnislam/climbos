import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { Rest, sleepAfter } from "../src/rest.ts";
import { serve } from "../src/server.ts";

const MIN = 60_000;
const clock = (after = 5 * MIN) => { let t = 0; const rest = new Rest(after, () => t); return { rest, go: (ms: number) => { t += ms; } }; };

test("sleeps after five quiet minutes, never before", () => {
  const { rest, go } = clock();
  go(5 * MIN - 1); expect(rest.due(false)).toBe(false);
  go(1); expect(rest.due(false)).toBe(true);
});
test("a long test keeps it awake, and the wait starts when the test ends", () => {
  const { rest, go } = clock();
  for (let i = 0; i < 1200; i++) { go(3000); expect(rest.due(true)).toBe(false); } // an hour
  go(4 * MIN); expect(rest.due(false)).toBe(false);
  go(MIN); expect(rest.due(false)).toBe(true);
});
test("never sleeps in the middle of an answer, and one that ends twice counts once", () => {
  const { rest, go } = clock(), end = rest.begin(), other = rest.begin();
  go(20 * MIN); expect(rest.due(false)).toBe(false);
  end(true); end(true);
  go(20 * MIN); expect(rest.due(false)).toBe(false);
  other(false); go(5 * MIN); expect(rest.due(false)).toBe(true);
});
test.each([[undefined, 0], ["", 0], ["0", 0], ["-3", 0], ["off", 0], ["5", 5 * MIN]])("SLEEP_AFTER %s", (v, ms) => {
  expect(sleepAfter(v)).toBe(ms);
  if (!ms) { const { rest, go } = clock(0); go(1e12); expect(rest.due(false)).toBe(false); }
});
test("only a signed wake-up call resets the wait; health checks and strangers don't", async () => {
  const { rest, go } = clock(), server = await serve({ cloud: (async () => null) as never }, null, "render", 0, null, { rest, secret: "runner" });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const wake = (secret: string) => fetch(`${at}/wake`, { method: "POST", headers: { authorization: `Bearer ${secret}`, connection: "close" } }).then(async (r) => { await r.text(); await new Promise((d) => setTimeout(d, 30)); return r.status; });
  try {
    go(4 * MIN);
    expect((await fetch(`${at}/health`)).status).toBe(200);
    expect(await wake("render")).toBe(401);
    expect(await wake("wrong")).toBe(401);
    go(MIN); expect(rest.due(false)).toBe(true);
    expect(await wake("runner")).toBe(200);
    expect(rest.due(false)).toBe(false);
  } finally { server.closeAllConnections(); server.close(); }
});
test("the live server may sleep, starts for a request, and stays off after a clean exit", () => {
  const live = readFileSync(new URL("../fly.toml", import.meta.url), "utf8");
  for (const line of ['SLEEP_AFTER = "5"', 'auto_stop_machines = "off"', "auto_start_machines = true", 'policy = "on-failure"']) expect(live).toContain(line);
});
