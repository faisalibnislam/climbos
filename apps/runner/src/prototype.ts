// A prototype behind its share link, for the Design council: opened as the Prototype test opens it (live.ts), on the one device it is drawn for. Its first screen, and up to four more that the arrow keys or a press on a hotspot lead to.
import { differs, type Picture, type Point } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import type { CloudBrowser } from "./browser.ts";
import { drawn, openLive, see, TOOL_HOSTS, wordsOf, type Limits } from "./live.ts";
import type { PageSeen } from "./look.ts";
import type { Proxy } from "./net.ts";
import { finalOf, pressable } from "./press.ts";
import { DEEP, pictureSizeOf, thingsOn } from "./things.ts";
import { outsideOf } from "./walk.ts";

/** The most screens, and how many presses that lead nowhere new end the search on one of them. */
const SCREENS = 5, TRIES = 3;
/** How long a screen may take to stand still after a press, in seconds, and when no further one is looked for, in milliseconds from the start. */
const STILL = 7, ENOUGH = 75_000;
/** The middles of what can be pressed on the screen, in the order of the page, with what tells one from another. */
const PLACES = `${DEEP}${String.raw`const out = []; const into = r => { for (const e of r.querySelectorAll('*')) { if (out.length >= 40) return; if (e.shadowRoot) into(e.shadowRoot); if (!e.matches(BUTTON + ',' + LINK + ',[onclick]') || !visible(e)) continue; const q = e.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2; if (q.width < 8 || q.height < 8 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue; const t = under(x, y); if (t && holds(e, t)) out.push({x, y, name: nameOf(e).slice(0, 80)}); } }; into(document); return out;`}`;
type Place = Point & { name: string };

/** Where two pictures differ in patches, as middles in shares of the picture, the largest first. A design tool shows where its hotspots are for a moment after a press beside them. */
function patches(a: Picture, b: Picture): Point[] {
  const on = Array.from(a.grey, (v, n) => Math.abs(v - (b.grey[n] ?? v)) > 4), found: { size: number; at: Point }[] = [];
  for (let n = 0; n < on.length; n++) {
    if (!on[n]) continue;
    const line = [n], xs: number[] = [], ys: number[] = [];
    on[n] = false;
    for (let c = line.pop(); c !== undefined; c = line.pop()) {
      const x = c % 64, y = c >> 6;
      xs.push(x); ys.push(y);
      for (const [p, q] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) if (p >= 0 && p < 64 && q >= 0 && q < 64 && on[q * 64 + p]) { on[q * 64 + p] = false; line.push(q * 64 + p); }
    }
    found.push({ size: xs.length, at: { x: (Math.min(...xs) + Math.max(...xs) + 1) / 128, y: (Math.min(...ys) + Math.max(...ys) + 1) / 128 } });
  }
  return found.filter((f) => f.size < on.length / 2).sort((p, q) => q.size - p.size).map((f) => f.at);
}

export async function prototypeOf(engine: Engine, link: string, device: "desktop" | "phone", proxy: Proxy, signal: AbortSignal, limits: Limits, opened: () => void): Promise<PageSeen> {
  const began = Date.now(), tools = limits.tools ?? TOOL_HOSTS, b = await openLive(engine, device, "none", proxy, signal, undefined, limits), window = pictureSizeOf(b), kept: Picture[] = [], shots: PageSeen["shots"] = [];
  try {
    await b.open(link);
    opened();
    const first = await see(b, tools), { url, title } = await b.state(), text = await wordsOf(b, first), outside = outsideOf(url), tool = tools.includes(new URL(url).hostname);
    /** Keeps the screen that stands there now, unless it was there before. What stands on it is known only where the page itself is the design: in a tool it would be the tool's own buttons. */
    const keep = async (): Promise<boolean> => {
      const picture = await b.picture();
      if (outside(b.tab.url()) || kept.some((k) => !differs(k, picture))) return false;
      const now = await see(b, tools), plain = now && !now.tool && !now.framed && !now.design.canvas;
      kept.push(picture);
      shots.push({ id: `S${shots.length + 1}`, device, at: "top", jpeg: Buffer.from(picture.jpeg).toString("base64"), ...window, things: plain ? await thingsOn(b) : [] });
      return true;
    };
    await keep();
    // From here on its pages stay on the website of the link, whatever is pressed. One that isn't in a design tool may be a real page, so nothing is sent from it any more.
    await b.context.route("**/*", async (route) => { const r = route.request(); try { await ((!tool && !["GET", "HEAD"].includes(r.method())) || (r.isNavigationRequest() && r.frame() === b.tab.mainFrame() && outside(r.url())) ? route.abort("blockedbyclient") : route.fallback()); } catch { /* the page has gone */ } });
    const enough = () => signal.aborted || b.crashed || shots.length >= SCREENS || Date.now() - began > ENOUGH;
    const fresh = async () => { b.takeEvents(); return (await drawn(b, STILL, tools, () => false, signal)) !== null && (await keep()); };
    try {
      let keys = true;
      const pressed = new Set<string>();
      while (!enough()) {
        if (keys) {
          const now = await see(b, tools);
          if (now?.framed) await (await now.frame.frameElement()).focus().catch(() => {});
          await b.tab.keyboard.press("ArrowRight");
          if (await fresh()) continue;
          keys = false;
        }
        let got = false;
        for (let n = 0; n < TRIES && !got && !enough(); n++) {
          const at = await next(b, tools, tool, pressed, outside);
          if (!at) break;
          await b.click(at);
          got = await fresh();
        }
        if (!got) break;
      }
    } catch (e) { signal.throwIfAborted(); if (!b.crashed) console.error("prototype", e instanceof Error ? e.message.split("\n")[0] : e); }
    return { url, title, text, shots };
  } finally { await b.close().catch(() => {}); }
}
/** The next place to press that wasn't pressed before: a button or a link of the design, or in a drawing, where the tool shows a hotspot. */
async function next(b: CloudBrowser, tools: readonly string[], tool: boolean, pressed: Set<string>, outside: (url: string) => boolean): Promise<Point | null> {
  const now = await see(b, tools), window = pictureSizeOf(b);
  if (!now) return null;
  const once = (key: string) => !pressed.has(key) && Boolean(pressed.add(key));
  if (!now.design.canvas && (now.framed || !tool)) {
    const left = now.framed ? now.box.x * window.width : 0, top = now.framed ? now.box.y * window.height : 0, where = now.framed ? now.frame : undefined, places = await b.run<Place[]>(PLACES, {}, where);
    for (const p of Array.isArray(places) ? places.slice(0, 40) : []) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y) || !once(`${now.frame.url()} ${String(p.name)} ${Math.round(p.x)} ${Math.round(p.y)}`)) continue;
      const target = await pressable(b, p, where);
      if (target && !target.field && finalOf(target, outside) === null) return { x: left + p.x, y: top + p.y };
    }
    return null;
  }
  const { box } = now, before = await b.picture();
  await b.click({ x: (box.x + box.width * 0.03) * window.width, y: (box.y + box.height * 0.97) * window.height });
  const shown = patches(before, await b.picture());
  await new Promise((go) => setTimeout(go, 1200));
  const at = shown.find((p) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height);
  return at ? { x: at.x * window.width, y: at.y * window.height } : null;
}
