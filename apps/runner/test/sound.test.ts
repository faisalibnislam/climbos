// Nobody can hear a page here, so visitors are told when it starts playing sound. evileyeremedy.com plays music at the first press, and only those who spotted its small icon knew (2026-12-26).
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server, type Answer } from "./site.ts";

/** Twenty seconds of a quiet tone: a WAV of one channel, 8-bit, 8,000 samples a second. */
const tone = () => { const n = 160_000, b = Buffer.alloc(44 + n); b.write("RIFF"); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40); for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(20 * Math.sin(i / 3)); return b; };
const SOUND = `data:audio/wav;base64,${tone().toString("base64")}`;
let page = "", web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => { web = await server((r): Answer => (r.path.includes(".mp3") ? { status: 404, body: "", wait: r.path.includes("slow") ? 900 : 0 } : { body: `<!DOCTYPE html><title>Music</title><script>const SOUND = "${SOUND}"</script>${page}` })); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
const BUTTON = (work: string) => `<button style="position:absolute;left:0;top:0;width:200px;height:60px" onclick="${work}">Go</button>`;
async function on(html: string, work: (b: CloudBrowser, press: () => Promise<string | null | undefined>) => Promise<void>) {
  page = html;
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy);
  try { await b.open(web.base); await b.picture(); await work(b, async () => { await b.click({ x: 50, y: 30 }); await b.settle(Date.now()); await new Promise((r) => setTimeout(r, 700)); return b.takeEvents().sound; }); } finally { await b.close(); }
}

describe("a page that plays sound", () => {
  test("is noticed when its music starts at the first press, and when it stops", () => on(`<audio id="a" loop></audio>${BUTTON("a.src || (a.src = SOUND); a.paused ? a.play() : a.pause()")}`, async (b, press) => {
    expect(b.takeEvents().sound).toBeNull();
    expect(await press()).toBe("on");
    expect(await press()).toBe("off");
  }));
  // As in a browser: refused at first, and evileyeremedy.com then starts it at the first press anywhere.
  test("that wants to start by itself has to wait for the first press", () => on(`<audio id="a" loop></audio>${BUTTON("")}<script>a.src = SOUND; a.play().catch((e) => { document.title = e.name; addEventListener('pointerdown', () => a.play(), { once: true }); })</script>`, async (b, press) => {
    await new Promise((r) => setTimeout(r, 600));
    expect([b.takeEvents().sound, await b.tab.title()]).toEqual([null, "NotAllowedError"]);
    expect(await press()).toBe("on");
  }));
  test("a silent video in the background still plays by itself", () => on(`<audio id="a" muted loop></audio>${BUTTON("")}<script>a.src = SOUND; a.play().then(() => { document.title = "plays"; });</script>`, async (b) => { await new Promise((r) => setTimeout(r, 800)); expect([b.takeEvents().sound, await b.tab.title()]).toEqual([null, "plays"]); }));
  test("also when the player was never put on the page", () => on(BUTTON("window.m = window.m || new Audio(SOUND); m.paused ? m.play() : m.pause()"), async (_, press) => { expect(await press()).toBe("on"); expect(await press()).toBe("off"); }));
  test("a mute button of its own works, and says the sound stopped", () => on(`<audio id="a" loop></audio>${BUTTON("if (a.src) a.muted = !a.muted; else { a.src = SOUND; a.play(); } document.title = String(a.muted)")}`, async (b, press) => {
    expect(await press()).toBe("on");
    expect([await press(), await b.tab.title()]).toEqual(["off", "true"]);
    expect([await press(), await b.tab.title()]).toEqual(["on", "false"]);
  }));
  test("is still muted on our side, whatever the page is told", () => on(`<audio id="a" loop></audio>${BUTTON("a.src = SOUND; a.play()")}`, async (b, press) => {
    await press();
    expect(await b.tab.evaluate("a.muted")).toBe(false);
    // Read with another window's copy, which the page's own answer doesn't reach.
    expect(await b.tab.evaluate("(() => { const f = document.createElement('iframe'); document.body.append(f); const g = Object.getOwnPropertyDescriptor(f.contentWindow.HTMLMediaElement.prototype, 'muted').get, v = g.call(a); f.remove(); return v; })()")).toBe(true);
  }));
});

describe("a page that makes no sound", () => {
  test.each([["a muted one", `<audio id="a" muted loop></audio>${BUTTON("a.src = SOUND; a.play()")}`], ["one at no volume", `<audio id="a" loop></audio>${BUTTON("a.src = SOUND; a.volume = 0; a.play()")}`], ["one that loads slowly and then fails", `<audio id="a"></audio>${BUTTON("a.src = '/slow.mp3'; a.play().catch(() => {})")}`], ["one that can't be played", `<audio id="a"></audio>${BUTTON("a.src = '/nothing.mp3'; a.play().catch(() => {})")}`], ["one that is only woken up", `<audio id="a"></audio>${BUTTON("a.src = SOUND; a.play(); a.pause()")}`]])("%s is not called sound", (_, html) => on(html, async (_b, press) => { expect(await press()).toBeNull(); }));
});
