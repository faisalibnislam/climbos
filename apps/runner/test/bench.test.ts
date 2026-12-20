import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Budget, LIMIT } from "../bench/budget.ts";
import { practice, serve } from "../bench/sites.ts";

test("The practice money stops at its limit, and remembers across restarts", async () => {
  const folder = `${mkdtempSync(join(tmpdir(), "bench-"))}/`;
  expect(LIMIT).toBe(100);
  const b = new Budget(1, folder), g = b.gateway("secret-key"), ask = (ref: string, dollars: number) => g.cloud("credits.reserve" as never, { ref, model: "claude-opus-5-5", estimate: dollars * 1e6 } as never) as Promise<{ ok: boolean }>;
  expect(await ask("a", 0.6)).toMatchObject({ ok: true });
  expect(await ask("b", 0.6)).toMatchObject({ ok: false, reason: "limit" }); // 60 cents are already spoken for
  await g.cloud("credits.settle" as never, { ref: "a", model: "claude-opus-5-5", usage: { input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0 } } as never);
  expect(b.spent).toBeCloseTo(0.6);
  // A call that ended without a count costs its whole estimate.
  expect(await ask("c", 0.3)).toMatchObject({ ok: true });
  await g.cloud("credits.settle" as never, { ref: "c", model: "claude-opus-5-5", usage: null } as never);
  expect(() => new Budget(1, folder)).toThrow("going on");
  b.close();
  const later = new Budget(1, folder);
  expect(later.spent).toBeCloseTo(0.9);
  expect(await later.gateway("secret-key").cloud("credits.reserve" as never, { ref: "d", model: "claude-opus-5-5", estimate: 0.2e6 } as never)).toMatchObject({ ok: false });
  expect(readFileSync(`${folder}spending.jsonl`, "utf8")).not.toContain("secret-key");
  later.close();
});

test("Every practice site works: each link on it leads somewhere, and nothing says it is for practice", () => {
  expect(practice.filter((p) => p.secret)).toHaveLength(2);
  for (const p of practice) for (const broken of [false, true]) {
    const get = serve(p, broken), seen = new Set<string>(), todo = ["/"];
    for (let at = todo.pop(); at; at = todo.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      const r = get(at);
      expect(r.status, `${p.id} ${at}`).toBe(200);
      expect(r.body).not.toMatch(/\bfault|broken version|practice site|planted on/i);
      for (const m of r.body.matchAll(/(?:href|action)=["'](\/[^"']*)["']/g)) todo.push(m[1]!);
    }
    expect(seen.size).toBeGreaterThan(4);
  }
});
