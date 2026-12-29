// A key on its way through a whole test and through the page reader: it opens the team's own website, and stands in nothing that is saved, said or written down.
import { newRun, personas, type Brain, type Run, type Setup } from "@climbos/engine";
import type { AddressInfo } from "node:net";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Key } from "../src/badge.ts";
import { launch } from "../src/browser.ts";
import type { Cloud } from "../src/gateway.ts";
import { Looks } from "../src/look.ts";
import { Helper, type Play, type Says } from "../src/mac.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { newKey, Signer } from "../src/sign.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { secure, trusting, type Asked } from "./secure.ts";
import { server } from "./site.ts";

let proxy: Proxy, store: Awaited<ReturnType<typeof server>>;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); store = await server(() => ({ type: "application/json", body: '{"storageId":"picture"}' })); });
afterAll(async () => { store.close(); await proxy.close(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const SECRET = "b25seS1mb3ItY2xpbWJvcw", key = (host: string): Key => ({ host, headers: { "x-climbos-access": SECRET } });
const has = (r: Asked) => r.headers["x-climbos-access"] === SECRET, html = (title: string, body: string) => ({ body: `<!doctype html><html lang="en"><title>${title}</title><body>${body}</body></html>` });
const shop = () => secure((r) => (!has(r) ? { ...html("Just a moment...", "<p>Verify you are human</p>"), status: 403, headers: { "x-shopid": "7" } } : r.path === "/" ? html("Tea in tins", "<h1>Tea in tins</h1><p>Ceylon and Assam, packed by hand.</p>") : { status: 404, body: "No" }));
/** Everything that is written to the log during a test. */
const written = () => { const all: string[] = []; for (const how of ["log", "warn", "error", "info"] as const) vi.spyOn(console, how).mockImplementation((...a) => { all.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }); return all; };
const silent: Brain = { send: async () => { throw new Error("No Claude in this test"); } } as unknown as Brain;

function claimed(url: string, pass: Key | null, more: Partial<Setup> = {}) {
  const setup = { url, mode: "blind", task: "", devices: "mixed", personas: personas.slice(0, 1), signedIn: false, spendLimit: 5, visitorModel: "m", reportModel: "m", prepareModel: "m", parallelVisitors: 1, ...more } as Setup, run = newRun(crypto.randomUUID().toUpperCase(), setup);
  return { uuid: run.id, lease: "lease-of-this-test", host: new URL(url).hostname, body: JSON.stringify({ ...run, visits: [] }), visits: [], command: null, previous: null, signIn: null, pass, situations: null, ad: null, before: null, leanings: [] } as unknown as Claimed;
}
/** The cloud as far as a test that ends before its first visitor needs it. Keeps everything it is sent. */
function cloud(more: Record<string, (a: any) => unknown> = {}) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const sent: string[] = [], bodies: Run[] = [];
  const table: Record<string, (a: any) => unknown> = { "runs.beat": () => ({ command: null, limit: 1e9, charged: 0 }), "problems.known": () => [], "runs.uploadUrl": () => store.base, "runs.save": (a) => { if (a.body) bodies.push(JSON.parse(a.body) as Run); return { updatedAt: 0, deleted: false }; }, ...more }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return { sent, bodies, table, call: (async (fn: string, args: unknown) => { sent.push(JSON.stringify([fn, args])); return table[fn]?.(args) ?? null; }) as unknown as Cloud };
}

test("the runner opens the site with it, and a test it doesn't open ends with what whoever runs the site can do", async () => {
  const log = written(), play = async (c: Claimed, db: ReturnType<typeof cloud>, signer?: Signer) => await new Worker({ cloud: db.call, signer, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 1000, launch: async () => trusting(await launch(proxy)) }).play(c, silent);
  const web = await shop();
  try {
    const good = cloud(); await play(claimed(web.base, key(web.host)), good);
    // Past every check, it asks Claude to read the site, and there is none here.
    expect(good.bodies.at(-1)!.failure).toBe("No Claude in this test"); expect(good.bodies.at(-1)!.refused).toBeUndefined();
    expect(web.seen.length).toBeGreaterThan(3); expect(web.seen.every(has)).toBe(true);
    // With a key of climbOS's own the visits are signed too, except where the owner's key goes.
    web.seen.length = 0; await play(claimed(web.base, null), cloud(), new Signer(newKey()));
    expect(web.seen.length).toBeGreaterThan(0); expect(web.seen.every((r) => r.headers["signature-agent"]?.includes("https://climbos.app"))).toBe(true);
    web.seen.length = 0; await play(claimed(web.base, key(web.host)), cloud(), new Signer(newKey()));
    expect(web.seen.every(has)).toBe(true); expect(web.seen.some((r) => "signature" in r.headers)).toBe(false);
    const none = cloud(); await play(claimed(web.base, null), none);
    expect(none.bodies.at(-1)).toMatchObject({ status: "failed", refused: { host: web.host, shop: true } });
    const old = cloud(); await play(claimed(web.base, { host: web.host, headers: { "x-climbos-access": `${SECRET}-old` } }), old);
    expect(old.bodies.at(-1)).toMatchObject({ status: "failed", refused: { host: web.host, shop: true, key: web.host }, failure: expect.stringContaining("although climbOS sent the access set up for") });
    for (const said of [...good.sent, ...none.sent, ...old.sent, ...log]) expect(said).not.toContain(SECRET);
  } finally { web.close(); }
}, 120_000);

test("a Mac asks for it with the test's lease, so it never comes by way of the app's window, and an older website that knows no such thing changes nothing", async () => {
  // A Mac never signs as climbOS, whatever its environment holds.
  vi.stubEnv("WEB_BOT_AUTH_KEY", newKey());
  const web = await shop(), log = written();
  try {
    for (const known of [true, false]) {
      web.seen.length = 0;
      const db = cloud({ "passes.leased": () => key(web.host) }), said: Says[] = [];
      const site = await server((r) => { const { fn, args } = JSON.parse(r.body) as { fn: string; args: unknown }; if (fn === "passes.leased" && !known) return { status: 400, type: "application/json", body: '{"error":{"code":"invalid","message":"That request can’t be read."}}' }; db.sent.push(fn); return { type: "application/json", body: JSON.stringify({ value: db.table[fn]?.(args) ?? null }) }; });
      const gone = await server(() => ({ status: 500, body: "{}" }));
      await new Helper((s) => said.push(s), 20_000, 1000).tell({ do: "play", server: site.base, gateway: gone.base, test: claimed(web.base, null) as Play["test"] });
      await expect.poll(() => said.some((s) => s.event === "ended"), { timeout: 60_000 }).toBe(true);
      if (known) { expect(db.bodies.at(-1)!.failure).not.toMatch(/didn’t open/); expect(web.seen.length).toBeGreaterThan(3); expect(web.seen.every(has)).toBe(true); }
      else { expect(web.seen.some((r) => "signature" in r.headers)).toBe(false); expect(db.bodies.at(-1)!.failure).toMatch(/didn’t open/); expect(web.seen.some(has)).toBe(false); }
      expect(JSON.stringify([said, db.bodies, log])).not.toContain(SECRET);
      site.close(); gone.close();
    }
  } finally { web.close(); }
}, 120_000);

test("the page reader sends it for the team's own page, and never to a rival, whatever its address", async () => {
  const web = await shop(), real = await launch(proxy), engine = new Proxy(trusting(real), { get: (of, name) => (name === "close" ? async () => {} : (Reflect.get(of, name) as unknown)) }) as Browser, asked: string[][] = [];
  const looks = new Looks(proxy, { reach: { allowPrivate: true }, start: async () => engine, pass: async (team, host) => { asked.push([team, host]); return team === "ours" ? key(web.host) : null; } });
  const api = await serve({} as never, null, "render", 0, null, null, looks), log = written();
  const post = async (body: unknown) => (await (await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify(body) })).json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    expect((await post({ url: web.base, team: "ours" })).title).toBe("Tea in tins");
    expect((await post({ url: web.base, team: "ours", pages: 1 })).pages[0].text).toContain("Ceylon");
    expect(await post({ url: web.base, team: "ours", enters: true })).toEqual({ got: true });
    expect(web.seen.every(has)).toBe(true); expect(new Set(asked.map((a) => a.join()))).toEqual(new Set([`ours,${web.host}`]));
    web.seen.length = 0;
    const no = await post({ url: web.base, team: "theirs", enters: true });
    expect(no).toEqual({ got: false, why: expect.stringMatching(/^It showed a check for robots instead of the page\./) });
    expect((await post({ url: web.base, team: "theirs" })).error).toEqual({ code: "refused", message: expect.stringContaining("can give climbOS access in the website’s project") });
    const rival = await post({ team: "ours", also: [{ url: web.base, rival: true }] });
    expect(rival.also[0].error).toBeTruthy(); expect(web.seen.length).toBeGreaterThan(0); expect(web.seen.some(has)).toBe(false);
    expect(log.join("\n")).not.toContain(SECRET);
  } finally { api.close(); await real.close(); web.close(); }
}, 120_000);
