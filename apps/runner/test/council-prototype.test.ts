// A prototype's link for the Design council, against a pretend design tool on this computer: its first screen and up to four more, on the one device it is drawn for.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { Doors } from "../src/doors.ts";
import { NEEDS_ACCESS, SIGN_IN_WALL } from "../src/live.ts";
import { Looks, type PageSeen } from "../src/look.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { serve } from "../src/server.ts";
import { server, type Answer } from "./site.ts";

const html = (title: string, body: string, o: Partial<Answer> = {}): Answer => ({ ...o, body: `<!doctype html><title>${title}</title><meta name=viewport content="width=device-width"><style>body{margin:0;font:16px sans-serif}.b{position:absolute;left:20px;width:200px;height:40px}canvas{display:block;width:100vw;height:100vh}</style>${body}` });
/** Screens drawn on a canvas, each another color. `more` says how one gets on. */
const drawn = (screens: number, more: string) => html("Booking", `<canvas></canvas><script>const c=document.querySelector('canvas');c.width=innerWidth;c.height=innerHeight;const p=c.getContext('2d');let n=0;const draw=()=>{p.fillStyle='#fff';p.fillRect(0,0,c.width,c.height);p.fillStyle=['#07c','#c30','#090','#808','#a80','#088','#444','#f0f'][n];p.fillRect(40,60+n*40,c.width/2,c.height/3)};const next=()=>{if(n<${screens - 1}){n++;draw()}};draw();${more}</script>`);
const screen = (n: number, more: string) => html(`Booking ${n}`, `<h1>Step ${n} of booking a repair</h1><p>Pick the day that suits you.</p><div style="height:${n * 60}px;width:300px;background:#${n}${n}${n}"></div>${more}`);
let web: Awaited<ReturnType<typeof server>>, other: Awaited<ReturnType<typeof server>>, proxy: Proxy, api: Server;
const doors = new Doors({ free: () => null }), looks = (tools: string[] = []) => new Looks(proxy, { reach: { allowPrivate: true }, doors, live: { tools, draw: 12 } });
const TOOL = ["127.0.0.1"], see = async (path: string, device: "desktop" | "phone" = "desktop", tools?: string[]): Promise<PageSeen> => { const l = looks(tools), got = await l.prototype(web.base + path, device, {}); expect([l.count, doors.inside]).toEqual([0, 0]); return got; };
const different = async (got: PageSeen) => { const seen = new Set(await Promise.all(got.shots.map(async (s) => (await sharp(Buffer.from(s.jpeg, "base64")).resize(16, 16).greyscale().raw().toBuffer()).toString("hex")))); expect(seen.size).toBe(got.shots.length); };
beforeAll(async () => {
  other = await server(() => html("Elsewhere", "<h1>Elsewhere</h1>"));
  web = await server((r) => {
    switch (r.path.split("?")[0]) {
      case "/keys": return drawn(3, "addEventListener('keydown',e=>{if(e.key==='ArrowRight')next()})");
      case "/long": return drawn(8, "addEventListener('keydown',e=>{if(e.key==='ArrowRight')next()})");
      // As design tools do: a press beside a hotspot shows for a moment where one is.
      case "/hot": return drawn(3, "addEventListener('click',e=>{const x=c.width*.6,y=c.height*.7;if(e.clientX>x&&e.clientX<x+200&&e.clientY>y&&e.clientY<y+60)return next();p.fillStyle='rgba(0,120,255,.6)';p.fillRect(x,y,200,60);setTimeout(draw,700)})");
      case "/one": return drawn(1, "");
      case "/page": return screen(1, "<a class=b style='top:400px' href=/page/2>Next</a>");
      case "/page/2": return screen(2, `<a class=b style='top:300px' href="${other.base}/">Our blog</a><button class=b style='top:350px' onclick="fetch('/paid',{method:'POST'})">Pay now</button><a class=b style='top:400px' href=/page/3>Next</a>`);
      case "/page/3": return screen(3, "<form method=post action=/in><input name=email type=email class=b style='top:400px'><button class=b style='top:460px'>Sign in</button></form>");
      case "/login": return html("Log in", "<h1>Log in to Drafty</h1><form method=post><input type=password name=password><button>Log in</button></form>");
      case "/shared": return { status: 302, body: "", headers: { location: "/login" } };
      case "/ask": return html("Drafty", "<h1>You need access</h1><button>Request access</button>", { status: 403 });
      default: return { status: 404, body: "No" };
    }
  });
  proxy = await startProxy({ allowPrivate: true });
  api = await serve({} as never, null, "render", 0, null, null, looks(TOOL));
});
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { api.close(); await proxy.close(); web.close(); other.close(); });

test("the arrow keys lead through its screens, on its own device only, each once and with its size", async () => {
  const before = web.requests.length, got = await see("/keys", "phone", TOOL);
  expect(got).toMatchObject({ url: `${web.base}/keys`, title: "Booking" }); expect(got.shots.map((s) => [s.id, s.device, s.at, s.width, s.height])).toEqual([1, 2, 3].map((n) => [`S${n}`, "phone", "top", 390, 844])); await different(got);
  // What stands on a tool's page is the tool's, and a drawing has no words to measure.
  expect(got.shots.every((s) => !s.things?.length)).toBe(true); expect(web.requests.slice(before).every((r) => /Mobile/.test(String(r.headers["user-agent"])))).toBe(true);
}, 90_000);
test("five screens are the most", async () => { const got = await see("/long", "desktop", TOOL); expect(got.shots).toHaveLength(5); await different(got); }, 90_000);
test("where no key helps, a hotspot is looked for and pressed", async () => { const got = await see("/hot", "desktop", TOOL); expect(got.shots).toHaveLength(3); await different(got); }, 90_000);
test("one with a single screen has one picture", async () => { expect((await see("/one", "desktop", TOOL)).shots).toHaveLength(1); }, 60_000);
test("on a page of its own its buttons are pressed, but none that pays, signs in or leads elsewhere, and what stands on it is measured", async () => {
  const got = await see("/page"); expect(got.text).toContain("Step 1 of booking a repair"); expect(got.shots).toHaveLength(3); await different(got);
  expect(got.shots[2]!.things!.some((t) => t.text === "Step 3 of booking a repair" && t.contrast !== undefined)).toBe(true);
  expect(other.requests).toHaveLength(0); for (const path of ["/paid", "/in"]) expect(web.to(path)).toHaveLength(0);
}, 120_000);
test("one that asks people to sign in or to ask for access is refused, with what to change", async () => {
  await expect(see("/shared")).rejects.toMatchObject({ code: "closed", message: SIGN_IN_WALL }); await expect(see("/ask", "desktop", TOOL)).rejects.toMatchObject({ code: "closed", message: NEEDS_ACCESS });
}, 60_000);
test("the web server asks for it with its device", async () => {
  const ask = async (body: object) => { const r = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/look`, { method: "POST", headers: { authorization: "Bearer render" }, body: JSON.stringify({ url: `${web.base}/one`, council: true, prototype: true, team: "t", ...body }) }); return { status: r.status, body: (await r.json()) as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await ask({ device: "phone" })).body.shots).toMatchObject([{ id: "S1", device: "phone", at: "top", width: 390, height: 844 }]); expect(await ask({ device: "tv" })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
}, 60_000);
