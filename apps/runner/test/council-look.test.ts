// One look at a page for the Design council: the menu, the size of each picture and what stands on it, measured in the real WebKit.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Seen } from "@climbos/engine";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Looks } from "../src/look.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { server, type Answer } from "./site.ts";

type Shot = Seen & { jpeg: string };
const html = (body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>Jackets</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:16px/1.5 sans-serif;color:#111;background:#fff}</style></head><body>${body}</body></html>` });
/** A menu button in a header, and what a press on it does. */
const menu = (does: string, more = "") => `<header style="height:60px"><button id=m type=button aria-expanded=false aria-label="Open menu" style="width:60px;height:44px" onclick="${does}">☰</button><nav id=n hidden><a href="/women">Women</a> <a href="/men">Men</a> <a href="/sale">Sale</a></nav></header>${more}`;
const OPENS = "document.getElementById('n').hidden=false;this.setAttribute('aria-expanded','true')";
let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, api: Server;
const post = async (body: unknown) => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
const look = async (path: string) => { const { status, body } = await post({ url: web.base + path, council: true }); expect(body.error).toBeUndefined(); expect(status).toBe(200); return body.shots as Shot[]; };
const named = (s: Shot, text: string) => s.things!.find((t) => t.text === text)!;
beforeAll(async () => {
  web = await server((r) => {
    switch (r.path.split("?")[0]) {
      case "/page": return html(menu(OPENS, `<h1 style="margin:0;padding:20px;font-size:40px">Warm jackets</h1><p style="margin:0 20px;font-size:14px;color:#999">Delivery takes nine weeks</p>
        <a href="/shop" style="position:absolute;left:20px;top:300px;width:200px;height:50px;background:#0a5;color:#fff;font-size:18px">Shop now</a>
        <label style="position:absolute;left:20px;top:400px">Your email <input name=email style="width:200px;height:30px"></label>
        <img alt="A coat on a hook" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100'%3E%3Crect width='100' height='100' fill='red'/%3E%3C/svg%3E" style="position:absolute;left:20px;top:460px;width:100px;height:100px">
        <p style="position:absolute;left:0;top:580px;margin:0;width:300px;height:40px;background:linear-gradient(90deg,#000,#fff);color:#777">Over a picture</p>
        <p style="position:absolute;left:20px;top:640px;margin:0;width:330px">${"A very long sentence about wool. ".repeat(8)}</p>
        <p style="display:none">Nobody sees this</p><p style="position:absolute;top:3000px">Far below</p>`));
      case "/covered": return html(`<p>Under the notice</p><div style="position:fixed;inset:0;background:#fff"><h2>Take our survey</h2></div>`);
      case "/leaves": return html(menu("location.href='/elsewhere'"));
      case "/dead": return html(menu(""));
      case "/plain": return html(`<h1>One line</h1><button aria-expanded=false style="margin-top:300px">Open the size table</button>`);
      case "/many": return html(`<div style="font-size:9px;line-height:11px">${Array.from({ length: 400 }, (_, n) => `<a href="/${n}">L${n}</a>`).join(" ")}</div>`);
      case "/robots.txt": return { type: "text/plain", body: "" };
      default: return html(`<h1>At ${r.path}</h1>`);
    }
  });
  proxy = await startProxy({ allowPrivate: true });
  api = await serve({} as never, null, "render", 0, null, null, new Looks(proxy, { reach: { allowPrivate: true } }));
});
afterAll(async () => { api.close(); await proxy.close(); web.close(); });

test("the council gets the menu open, on a computer and a phone, and the size of every picture", async () => {
  const shots = await look("/page");
  expect(shots.map((s) => [s.id, s.device, s.at])).toEqual([["S1", "desktop", "top"], ["S2", "desktop", "down"], ["S3", "desktop", "down"], ["S4", "desktop", "menu"], ["S5", "phone", "top"], ["S6", "phone", "down"], ["S7", "phone", "menu"]]);
  for (const s of shots) { const real = await sharp(Buffer.from(s.jpeg, "base64")).metadata(); expect([s.width, s.height]).toEqual(s.device === "phone" ? [390, 844] : [1280, 800]); expect(real.width! / s.width).toBe(s.device === "phone" ? 1.5 : 1); }
  for (const n of [3, 6]) expect(shots[n]!.things!.filter((t) => t.kind === "link").map((t) => t.text)).toEqual(expect.arrayContaining(["Women", "Men", "Sale"]));
  expect(shots[0]!.things!.some((t) => t.text === "Women")).toBe(false);
}, 90_000);
test("what stands on a picture is there with its place in it, its letters and its contrast", async () => {
  const [wide, , , , tall] = await look("/page"), shop = named(wide!, "Shop now"), said = named(wide!, "Delivery takes nine weeks");
  expect(shop).toMatchObject({ kind: "link", size: 18 }); expect(shop.box.x).toBeCloseTo(20 / 1280, 3); expect(shop.box.y).toBeCloseTo(300 / 800, 3); expect(shop.box.w).toBeCloseTo(200 / 1280, 3); expect(shop.box.h).toBeCloseTo(50 / 800, 3);
  expect(named(tall!, "Shop now").box.w).toBeCloseTo(200 / 390, 3);
  // #999 on white is 2.849 to 1, and white on #00aa55 is 3.03. Never rounded up.
  expect(said).toMatchObject({ kind: "text", size: 14, contrast: 2.8 }); expect(shop.contrast).toBe(3); expect(named(wide!, "Warm jackets")).toMatchObject({ kind: "text", size: 40, contrast: 18.8 });
  expect(named(wide!, "Open menu")).toMatchObject({ kind: "button" }); expect(wide!.things!.filter((t) => t.text === "Your email").map((t) => t.kind)).toEqual(["text", "field"]); expect(named(wide!, "A coat on a hook")).toMatchObject({ kind: "image" }); expect(named(wide!, "A coat on a hook")).not.toHaveProperty("size");
}, 90_000);
test("what couldn’t be measured for sure is left out, and so is what nobody sees", async () => {
  const [wide] = await look("/page"), over = named(wide!, "Over a picture");
  expect(over).toMatchObject({ kind: "text", size: 16 }); expect(over).not.toHaveProperty("contrast");
  const all = wide!.things!; expect(all.some((t) => /Nobody sees|Far below/.test(t.text))).toBe(false);
  expect(Math.max(...all.map((t) => t.text.length))).toBe(80);
  for (const { box: b } of all) { for (const n of [b.x, b.y, b.w, b.h]) { expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThanOrEqual(1); } expect(b.x + b.w).toBeLessThanOrEqual(1.0001); expect(b.y + b.h).toBeLessThanOrEqual(1.0001); }
  const [covered] = await look("/covered"); expect(covered!.things!.map((t) => t.text)).toEqual(["Take our survey"]);
}, 90_000);
test("a menu button that leaves the page, or does nothing, is no menu, and other buttons are left alone", async () => {
  for (const path of ["/leaves", "/dead", "/plain"]) expect((await look(path)).map((s) => s.at)).toEqual(["top", "top"]);
  expect(web.to("/elsewhere")).toHaveLength(0);
}, 120_000);
test("no picture has more than 120 things", async () => {
  const shots = await look("/many"); for (const s of shots) expect(s.things!.length).toBeLessThanOrEqual(120); expect(shots[0]!.things).toHaveLength(120);
}, 90_000);
test("the pages beside it have their size and things too", async () => {
  const { body } = await post({ url: `${web.base}/plain`, also: [{ url: `${web.base}/page`, rival: true }], council: true }), rival = body.also[0] as Shot;
  expect([rival.width, rival.height]).toEqual([1280, 800]); expect(named(rival, "Shop now")).toMatchObject({ kind: "link", contrast: 3 });
}, 90_000);
test("without the council nothing is pressed and the answer is what it was", async () => {
  const { body } = await post({ url: `${web.base}/page`, also: [{ url: `${web.base}/plain` }] });
  expect(Object.keys(body).sort()).toEqual(["also", "shots", "text", "title", "url"]); expect(body.shots.map((s: Shot) => s.at)).toEqual(["top", "down", "down", "top", "down"]);
  for (const s of body.shots) expect(Object.keys(s)).toEqual(["id", "device", "at", "jpeg"]); expect(Object.keys(body.also[0])).toEqual(["asked", "url", "title", "text", "jpeg"]);
}, 90_000);
