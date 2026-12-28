// One look at a page for the marketing critics, in the real WebKit and through the real proxy.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Doors } from "../src/doors.ts";
import { Looks } from "../src/look.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { server, type Answer } from "./site.ts";

const html = (body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>Jackets</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${body}</body></html>` });
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, api: Server;
const post = async (body: unknown, by = "render") => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: `Bearer ${by}` }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeAll(async () => {
  web = await server((r) => {
    const path = r.path.split("?")[0]!;
    if (path === "/long") return html(`<h1>Warm jackets for walkers</h1><div style="height:4000px;background:#cde"></div><p>From $89</p><form action="/buy" method="post"><button>Buy</button></form>`);
    if (path === "/short") return html("<h1>One line</h1>");
    if (path === "/moved") return { status: 302, body: "", headers: { location: "/short" } };
    if (path === "/gone") return { status: 410, body: "Gone" };
    if (path === "/slow") return { ...html("Late"), wait: 5000 };
    return { status: 404, body: "No" };
  });
  proxy = await startProxy({ allowPrivate: true });
  api = await serve({} as never, null, "render", 0, null, null, new Looks(proxy));
});
afterAll(async () => { api.close(); await proxy.close(); web.close(); });

test("a page is read on a computer and a phone, with its words and up to five screens, and nothing is pressed", async () => {
  const { status, body } = await post({ url: `${web.base}/long` });
  expect(status).toBe(200); expect(body).toMatchObject({ url: `${web.base}/long`, title: "Jackets" });
  expect(body.text).toContain("Warm jackets for walkers"); expect(body.text).toContain("From $89");
  expect(body.shots.map((s: { id: string; device: string; at: string }) => [s.id, s.device, s.at])).toEqual([["S1", "desktop", "top"], ["S2", "desktop", "down"], ["S3", "desktop", "down"], ["S4", "phone", "top"], ["S5", "phone", "down"]]);
  const [wide, tall] = await Promise.all([0, 3].map((n) => sharp(Buffer.from(body.shots[n].jpeg, "base64")).metadata()));
  expect(wide!.width! > wide!.height!).toBe(true); expect(tall!.width! < tall!.height!).toBe(true);
  expect(web.to("/buy")).toHaveLength(0);
}, 90_000);
test("a short page has one screen on each, and a page that moves is read where it went", async () => {
  const { body } = await post({ url: `${web.base}/moved` });
  expect(body.url).toBe(`${web.base}/short`); expect(body.shots.map((s: { device: string }) => s.device)).toEqual(["desktop", "phone"]);
}, 90_000);
test("only the web server may ask, and what isn't a page is refused in plain words", async () => {
  expect((await post({ url: `${web.base}/short` }, "wrong")).status).toBe(401);
  expect(await post({ url: "nothing at all" })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect((await post({ url: `${web.base}/gone` })).body.error).toEqual({ code: "closed", message: "The page didn’t open. The server answered with error 410." });
}, 60_000);
test("an address on a private network is never opened", async () => {
  const shut = await startProxy();
  try { const before = web.requests.length; await expect(new Looks(shut).page(`${web.base}/short`)).rejects.toThrow(/private network/); expect(web.requests.length).toBe(before); } finally { await shut.close(); }
}, 60_000);
test("a third look at once is turned away, and one that takes too long ends and gives its place back", async () => {
  const doors = new Doors({ free: () => null }), looks = new Looks(proxy, { most: 1, longest: 2500, doors }), first = looks.page(`${web.base}/slow`);
  await expect(looks.page(`${web.base}/short`)).rejects.toThrow("reading other pages"); await expect(first).rejects.toThrow("took too long");
  expect([looks.count, doors.inside]).toEqual([0, 0]);
}, 60_000);
