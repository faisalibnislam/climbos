// Each read of a website in a process of its own: what it gives back, what is left when it breaks, hangs or is ended, and whose turn it is. The websites are stand-ins, and the processes and their browsers are real.
import { fork, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { browserEnv } from "../src/browser.ts";
import { doors } from "../src/doors.ts";
import { newKey } from "../src/sign.ts";
import { certificateIn, secure, type Asked } from "./secure.ts";
import { server, type Answer } from "./site.ts";

const errors = vi.hoisted(() => ({ reportError: vi.fn(), startErrors: () => false }));
vi.mock("@climbos/errors/node", () => errors);
const { start } = await import("../src/crew.ts"), { Looks } = await import("../src/look.ts"), { Reads, readerEnv } = await import("../src/reads.ts"), { serve } = await import("../src/server.ts");

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let web: Awaited<ReturnType<typeof server>>, api: Server, folder = "", most = 0;
const reach = { allowPrivate: true }, children: ChildProcess[] = [], keep = (c: ChildProcess) => { children.push(c); return c; };
const html = (body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>Rings</title></head><body>${body}</body></html>` });
const reads = (o: Any = {}) => new Reads({ reach, start: (mark: string) => keep(start(mark, ["--import", "tsx"], readerEnv())), ...o });
const until = async (ok: () => boolean, seconds = 30) => { for (const end = Date.now() + seconds * 1000; !ok();) { if (Date.now() > end) throw new Error("Waited too long"); await new Promise((go) => setTimeout(go, 20)); } };
const post = async (path: string, body: unknown) => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}${path}`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as Any }; };
/** A process that does what these lines say in place of reading. */
const other = (code: string) => () => { const file = join(folder, `${children.length}.mjs`); writeFileSync(file, code); return keep(fork(file, { execArgv: [] })); };
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "climbos-reads-"));
  const heavy = gzipSync(Buffer.alloc(19_500_000, " "));
  web = await server((r) => {
    const path = r.path.split("?")[0]!;
    if (path === "/robots.txt") return { body: "User-agent: *\nDisallow: /closed", headers: { "content-type": "text/plain" } };
    if (path === "/heavy") return { body: heavy, headers: { "content-type": "text/html", "content-encoding": "gzip" } } as unknown as Answer;
    if (path === "/sixty") return html(`<h1>Sixty parts</h1>${Array.from({ length: 60 }, (_, n) => `<iframe src="/heavy?${n}"></iframe>`).join("")}`);
    if (path === "/slow") return { ...html("Late"), wait: 9000 };
    if (path === "/gone") return { status: 410, body: "Gone" };
    if (path === "/closed") return html("Closed");
    return html(`<h1>At ${path}</h1><p>Every ring is cast by hand.</p>`);
  });
  api = await serve({} as never, null, "render", 0, null, null, reads());
});
afterAll(() => { api.close(); web.close(); rmSync(folder, { recursive: true }); });
beforeEach(() => { errors.reportError.mockClear(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGKILL"); vi.restoreAllMocks(); });

test("a page, a brief, a rival and a check come back as they do from this process, each from one of its own that ends", async () => {
  const at = `${web.base}/ring`, [page, brief, others, check] = [await post("/look", { url: at }), await post("/look", { url: at, pages: 1 }), await post("/look", { also: [{ url: at, rival: true }, { url: `${web.base}/closed`, rival: true }] }), await post("/site", { url: at })];
  expect(page).toMatchObject({ status: 200, body: { url: at, title: "Rings", shots: [{ id: "S1", device: "desktop" }, { id: "S2", device: "phone" }] } });
  expect(brief.body.pages).toMatchObject([{ url: at, title: "Rings" }]);
  expect(others.body.also).toMatchObject([{ url: at, text: expect.stringContaining("cast by hand") }, { error: expect.stringContaining("asks automated visitors to stay away") }]);
  expect(check.body).toMatchObject({ start: at, closed: null, pages: [{ status: 200, title: "Rings" }] });
  await until(() => children.every((c) => c.exitCode !== null));
  expect([children.length, children.map((c) => c.exitCode), doors.inside]).toEqual([4, [0, 0, 0, 0], 0]);
}, 120_000);
test("a page that doesn’t open is told in the same words, and none of that counts as broken", async () => {
  expect(await post("/look", { url: `${web.base}/gone` })).toMatchObject({ status: 400, body: { error: { code: "closed", message: "The page didn’t open. The server answered with error 410." } } });
  expect(await post("/look", { url: "nothing at all" })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect([children.length, errors.reportError.mock.calls.length]).toEqual([1, 0]);
}, 60_000);
test("the page of sixty large parts costs this process next to nothing, and is read", async () => {
  const before = process.memoryUsage().rss, timer = setInterval(() => { most = Math.max(most, process.memoryUsage().rss); }, 5); most = before;
  try { expect((await reads().pages(null, [{ url: `${web.base}/sixty`, rival: true }])).also[0]).toMatchObject({ text: expect.stringContaining("Sixty parts") }); } finally { clearInterval(timer); }
  // The website itself is in this process too, and its sockets hold what it sends.
  expect(most - before).toBeLessThan(150_000_000);
}, 60_000);
test("one that is killed ends its own read alone: told once, with its place free, while another goes on", async () => {
  const r = reads(), first = r.page(`${web.base}/slow`, { team: "a" }).catch((e: unknown) => e), second = r.page(`${web.base}/ring`, { team: "b" });
  await until(() => doors.inside === 2);
  children[0]!.kill("SIGKILL");
  expect(await first).toBeInstanceOf(Error); expect(doors.inside).toBeLessThan(2);
  expect((await second).shots).toHaveLength(2);
  expect([r.count, doors.inside]).toEqual([0, 0]);
  expect(errors.reportError.mock.calls.map(([e]) => (e as Error).message)).toEqual(["A read’s process ended before it was done: SIGKILL."]);
}, 60_000);
test("one that hangs is ended soon after its time, and says that it took too long", async () => {
  const r = reads({ longest: 300, lingers: 200, start: other('process.on("message", () => { for (;;); }); process.send({ ready: true }); setInterval(() => {}, 1000);') }), at = Date.now();
  await expect(r.page(`${web.base}/ring`)).rejects.toMatchObject({ code: "late" });
  expect([Date.now() - at < 5000, r.count, children[0]!.signalCode]).toEqual([true, 0, "SIGKILL"]);
}, 30_000);
test("a slow page ends in its own time and not in this one’s", async () => {
  await expect(reads({ longest: 4000 }).page(`${web.base}/slow`)).rejects.toMatchObject({ code: "late" });
  expect([errors.reportError.mock.calls.length, doors.inside]).toEqual([0, 0]);
}, 30_000);
test("when the machine is switched off reads are ended, nothing counts as broken, and none begins", async () => {
  const r = reads(), one = r.page(`${web.base}/slow`).catch((e: unknown) => e);
  await until(() => doors.inside === 1);
  r.stop(); expect(await one).toBeInstanceOf(Error);
  await expect(r.page(`${web.base}/ring`)).rejects.toMatchObject({ code: "busy" });
  expect([children.length, errors.reportError.mock.calls.length, r.count, doors.inside]).toEqual([1, 0, 0, 0]);
}, 30_000);
test("a reader knows none of the runner’s secrets, and one that loses its runner ends", async () => {
  Object.assign(process.env, { RUNNER_SECRET: "s1", RENDER_SECRET: "s2", ANTHROPIC_API_KEY: "s3", CLOUD_URL: "s4", WEB_BOT_AUTH_KEY: "s5" });
  try {
    const env = await new Promise<Any>((go) => { const c = new Reads({ start: (mark) => { const c = fork(join(folder, "env.mjs"), { execArgv: [], env: { ...readerEnv(), MARK: mark } }); c.once("message", go); return keep(c); } }); writeFileSync(join(folder, "env.mjs"), "process.send(process.env)"); void c.page("https://shop.example").catch(() => {}); });
    // Only what it signs its visits with, which its browser isn’t given.
    expect(Object.keys(env).filter((k) => /SECRET|KEY|CLOUD_URL/.test(k))).toEqual(["WEB_BOT_AUTH_KEY"]); expect(browserEnv()).not.toHaveProperty("WEB_BOT_AUTH_KEY");
  } finally { for (const k of ["RUNNER_SECRET", "RENDER_SECRET", "ANTHROPIC_API_KEY", "CLOUD_URL", "WEB_BOT_AUTH_KEY"]) delete process.env[k]; }
  const r = reads(); void r.page(`${web.base}/slow`).catch(() => {});
  await until(() => doors.inside === 1);
  const c = children.at(-1)!; c.disconnect(); await until(() => c.exitCode !== null, 10); expect(c.exitCode).toBe(0);
}, 60_000);

test("a read is signed there and carries the team’s key to its own pages, and never to a rival", async () => {
  const signs = newKey(), shop = await secure((r) => (r.path === "/robots.txt" ? { status: 404, body: "" } : html("<h1>Tea in tins</h1>"))), has = (r: Asked) => r.headers["x-climbos-access"] === "k1", signed = (r: Asked) => "signature" in r.headers, asked: string[] = [];
  Object.assign(process.env, { NODE_EXTRA_CA_CERTS: certificateIn(folder), WEB_BOT_AUTH_KEY: signs });
  try {
    const r = reads({ pass: async (team: string, host: string) => { asked.push(`${team} ${host}`); if (team === "broken") throw new Error("No cloud"); return team === "ours" ? { host, headers: { "x-climbos-access": "k1" } } : null; } }), all = async (team: string, go: () => Promise<unknown>) => { shop.seen.length = 0; const got = await go(); expect(shop.seen.length, team).toBeGreaterThan(0); return got; };
    expect(await all("ours", () => r.enters(shop.base, { team: "ours" }))).toEqual({ got: true }); expect(shop.seen.every((x) => has(x) && !signed(x))).toBe(true);
    await all("ours", () => r.pages(shop.base, [{ url: `${shop.base}/more` }], { team: "ours" })); expect(shop.to("/more").every(has)).toBe(true); expect(shop.seen.every(has)).toBe(true);
    for (const team of ["theirs", "broken"]) { await all(team, () => r.page(shop.base, { team })); expect(shop.seen.every((x) => signed(x) && !has(x))).toBe(true); }
    asked.length = 0; await all("rival", () => r.pages(null, [{ url: shop.base, rival: true }], { team: "ours" })); expect(shop.seen.some(has)).toBe(false); expect(shop.seen.every(signed)).toBe(true); expect(asked).toEqual([]);
  } finally { shop.close(); delete process.env.NODE_EXTRA_CA_CERTS; delete process.env.WEB_BOT_AUTH_KEY; }
}, 120_000);

const quick = (o: Any = {}) => ({ reach, longest: 1500, ...o });
test("a team reads one website at a time, so slow addresses asked for again and again leave a place for the others", async () => {
  const { startProxy } = await import("../src/net.ts"), proxy = await startProxy(reach);
  try {
    for (const r of [reads(quick()), new Looks(proxy, quick())]) {
      const slow = r.page(`${web.base}/slow`, { team: "team-a" }).catch((e: Any) => e.code);
      for (let n = 0; n < 3; n++) await expect(r.check(`${web.base}/slow`, { team: "team-a" })).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("for your team") });
      const second = r.page(`${web.base}/slow`, { team: "team-b" }).catch((e: Any) => e.code);
      await expect(r.page(`${web.base}/ring`, { team: "team-c" })).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("reading other pages") });
      expect([await slow, await second, r.count]).toEqual(["late", "late", 0]);
      // Its place is free at once, for the try after a failure.
      const again = r.page(`${web.base}/slow`, { team: "team-a" }).catch((e: Any) => e.code); expect(r.count).toBe(1); await again;
    }
  } finally { await proxy.close(); }
}, 60_000);
test("a web server that doesn’t say whose read it is can still have two at once", async () => {
  const r = reads(quick()), both = [r.page(`${web.base}/slow`), r.page(`${web.base}/slow`)].map((p) => p.catch((e: Any) => e.code));
  await expect(r.page(`${web.base}/ring`)).rejects.toMatchObject({ code: "busy" });
  expect(await Promise.all(both)).toEqual(["late", "late"]);
}, 30_000);
test("the team in the request is the one whose turn it is, on both addresses", async () => {
  const seen: unknown[] = [], fake = { page: async (...a: unknown[]) => { seen.push(a); return {}; }, site: async (...a: unknown[]) => { seen.push(a); return []; }, check: async (...a: unknown[]) => { seen.push(a); return {}; }, pages: async (...a: unknown[]) => { seen.push(a); return { also: [] }; }, enters: async (...a: unknown[]) => { seen.push(a); return { got: true }; } };
  const own = await serve({} as never, null, "render", 0, null, null, fake as never), ask = (path: string, body: unknown) => fetch(`http://127.0.0.1:${(own.address() as AddressInfo).port}${path}`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    await ask("/look", { url: "a", team: "t" }); await ask("/look", { url: "a", pages: 2, team: "t" }); await ask("/look", { also: [{ url: "b" }], team: "t" }); await ask("/site", { url: "a", team: "t" }); await ask("/look", { url: "a", team: "t", enters: true }); await ask("/look", { url: "a" }); await ask("/look", { url: "a", team: 7 });
    expect(seen).toEqual([["a", { team: "t" }], ["a", 2, { team: "t" }], [null, [{ url: "b", rival: false }], { team: "t" }], ["a", { team: "t" }], ["a", { team: "t" }], ["a", {}], ["a", {}]]);
  } finally { own.close(); }
});
