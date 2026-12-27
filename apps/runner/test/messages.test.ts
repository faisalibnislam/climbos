// The runner's /v1/messages: what it promises is what Convex's address promises (apps/cloud/test/messages-cases.ts), with a stand-in for Claude and for the books.
import type { AddressInfo } from "node:net";
import type { Usage } from "@climbos/engine";
import { CloudError } from "@climbos/cloud/client";
import { MOST_ASKED } from "@climbos/cloud/sizes";
import { afterEach, describe, expect, test, vi } from "vitest";
import { answer, cases, request, type Answer, type Place } from "../../cloud/test/messages-cases.ts";
import type { Cloud } from "../src/gateway.ts";
import { paid } from "../src/mac.ts";
import { serve } from "../src/server.ts";
import { server } from "./site.ts";

const open: { close(): unknown }[] = [];
afterEach(() => { for (const s of open.splice(0)) s.close(); vi.restoreAllMocks(); });

async function place(): Promise<Place & { base: string; acts: unknown[] }> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let next: Answer = answer, credit = true;
  const asked: Record<string, unknown>[] = [], held: number[] = [], used: (Usage | null)[] = [], acts: unknown[] = [];
  const claude = await server((r) => { asked.push(JSON.parse(r.body) as Record<string, unknown>); return next; });
  const cloud = (async (fn: string, a: { by: { lease?: string; act?: unknown }; estimate: number; usage: Usage | null }) => {
    if (fn === "credits.settle") { used.push(a.usage); return a.usage && { charged: 6000, total: 6000 }; }
    if (a.by.lease && a.by.lease !== "lease1") throw new CloudError("lost_lease", "Another runner has this test.");
    if (!credit) return { ok: false, reason: "credit" };
    acts.push(a.by.act);
    held.push(a.estimate);
    return { ok: true, key: null, own: false };
  }) as unknown as Cloud;
  const s = await serve({ cloud, key: "good-key", baseURL: claude.base }, null, "print", 0), base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  open.push(s);
  return {
    base, acts, person: { authorization: "Bearer t", "x-climbos-team": "team" }, test: { authorization: "Bearer lease1", "x-climbos-run": "run1" },
    post: (headers, body) => fetch(`${base}/v1/messages`, { method: "POST", headers, body }),
    claude: (a) => { next = a; }, asked: () => asked, held: async () => held, used: async () => used, poor: async () => { credit = false; },
  };
}

describe("the runner's address for requests to Claude", () => {
  test.each(cases)("%s", async (_, check) => { await check(await place()); });
  test("groups the calls of one thing a person did", async () => {
    const p = await place(), act = { id: "a1", label: "Asked a visitor a question", kind: "questions" };
    for (const h of [encodeURIComponent(JSON.stringify(act)), "%", encodeURIComponent('{"id":7}')]) await (await p.post({ ...p.person, "x-climbos-act": h }, JSON.stringify(request))).text();
    expect(p.acts).toEqual([act, undefined, undefined]);
  });
  test("takes 32 MB and no more", async () => {
    const p = await place(), of = (n: number) => JSON.stringify({ ...request, messages: [{ role: "user", content: "a".repeat(n) }] });
    expect((await p.post(p.person, of(20_000_000))).status).toBe(200);
    expect((await p.post(p.person, of(32_000_000)).catch(() => ({ status: 413 }))).status).toBe(413);
  });
});

describe("a test on a Mac asks", () => {
  test("the cloud when it was given its address, and the runner for what is too large there", async () => {
    const cloud = await place(), runner = await place(), signal = new AbortController().signal, test = { uuid: "run1", lease: "lease1" };
    const of = (n: number) => ({ ...request, messages: [{ role: "user" as const, content: "a".repeat(n) }] });
    const at = () => [cloud.asked().length, runner.asked().length];
    expect(await paid(runner.base, { ...test, claude: cloud.base }).send(request, signal)).toMatchObject({ content: [{ text: "It’s a shop" }], cost: 0.006 });
    expect(at()).toEqual([1, 0]);
    await paid(runner.base, { ...test, claude: cloud.base }).send(of(MOST_ASKED), signal);
    expect(at()).toEqual([1, 1]);
    // A website that says nothing of the cloud's address sent all of it to the runner.
    await paid(runner.base, test).send(request, signal);
    expect(at()).toEqual([1, 2]);
  });
});
