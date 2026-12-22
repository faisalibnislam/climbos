// Browser windows that people use from climbOS on the web to sign in to their own website, so visitors can start signed in.
// What they type goes to the website and nowhere else: it is never logged or kept. Only the cookies and storage come back.
import { createHash, randomBytes } from "node:crypto";
import { text, webAddress } from "@climbos/engine";
import type { Browser as Engine, BrowserContext, Page as Tab } from "playwright";
import { launch } from "./browser.ts";
import type { Proxy } from "./net.ts";

export const SIZE = { width: 1120, height: 700 };
const IDLE = 90_000, LONGEST = 15 * 60_000;
export type Act =
  | { do: "move" | "down" | "up"; x: number; y: number; count?: number }
  | { do: "wheel"; x: number; y: number; dx: number; dy: number }
  | { do: "key"; key: string } | { do: "text"; text: string } | { do: "back" | "reload" };
export type Look = { picture: string | null; seen: string; url: string; title: string; loading: boolean };
export class WindowError extends Error { constructor(readonly code: "busy" | "gone" | "invalid", message: string) { super(message); } }

/** The keys a page may be sent by name. Letters arrive as text. */
const KEYS = new Set(["Enter", "Tab", "Shift+Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "ControlOrMeta+a"]);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (n: unknown, most: number) => Math.min(most, Math.max(0, Number(n) || 0));

class Window {
  tabs: Tab[] = [];
  used = Date.now();
  readonly opened = Date.now();
  loading = false;
  /** Acts happen one after another, in the order they were sent. */
  private line: Promise<unknown> = Promise.resolve();
  constructor(readonly owner: string, readonly person: string, readonly context: BrowserContext) {
    context.on("page", (p) => this.add(p)); // "Sign in with…" often opens a window of its own
  }
  get tab() { return this.tabs.at(-1); }
  private add(p: Tab) {
    this.tabs.push(p);
    p.on("close", () => { this.tabs = this.tabs.filter((t) => t !== p); });
    p.on("dialog", (d) => void d.accept().catch(() => {}));
    void p.setViewportSize(SIZE).catch(() => {});
  }
  act(acts: Act[]) { return (this.line = this.line.then(async () => { for (const a of acts) await this.one(a).catch(() => {}); })); }
  private async one(a: Act) {
    const t = this.tab; if (!t) return;
    const go = async (): Promise<unknown> => {
      switch (a.do) {
        case "move": return await t.mouse.move(at(a.x, SIZE.width), at(a.y, SIZE.height));
        case "down": await t.mouse.move(at(a.x, SIZE.width), at(a.y, SIZE.height)); return await t.mouse.down({ clickCount: at(a.count ?? 1, 3) || 1 });
        case "up": await t.mouse.move(at(a.x, SIZE.width), at(a.y, SIZE.height)); return await t.mouse.up({ clickCount: at(a.count ?? 1, 3) || 1 });
        case "wheel": await t.mouse.move(at(a.x, SIZE.width), at(a.y, SIZE.height)); return await t.mouse.wheel(Number(a.dx) || 0, Number(a.dy) || 0);
        case "key": if (KEYS.has(a.key)) await t.keyboard.press(a.key); return;
        // Typed letter by letter when short, because some forms listen for keys.
        case "text": { const s = String(a.text).slice(0, 2000); return s.length <= 40 ? await t.keyboard.type(s) : await t.keyboard.insertText(s); }
        case "back": if (this.tabs.length > 1) return await t.close(); return await t.goBack({ waitUntil: "commit", timeout: 10_000 });
        case "reload": return await t.reload({ waitUntil: "commit", timeout: 10_000 });
      }
    };
    await Promise.race([go(), wait(10_000)]);
  }
}

export class Windows {
  private open_ = new Map<string, Window>();
  private engine: Promise<Engine> | null = null;
  private timer = setInterval(() => void this.tidy(), 10_000);
  /** `machine` goes in each id, so a request that lands on another runner can be sent to the right one. */
  constructor(private proxy: Proxy, private machine = process.env.FLY_MACHINE_ID ?? "here", private most = 6) { this.timer.unref(); }

  get count() { return this.open_.size; }
  static machineOf = (id: string) => id.split(".")[0] ?? "";
  elsewhere = (id: string) => (Windows.machineOf(id) !== this.machine ? Windows.machineOf(id) : null);

  /** `person` is the same for all of someone's signed-in browsers, so they have one window in all. */
  async open(owner: string, address: string, state?: string, person = owner): Promise<string> {
    const url = webAddress(address);
    if (!url) throw new WindowError("invalid", "That isn’t a web address.");
    for (const [id, w] of this.open_) if (w.person === person) await this.close(id); // one each
    if (this.open_.size >= this.most) throw new WindowError("busy", "Every sign-in window is in use. Try again in a few minutes.");
    const id = `${this.machine}.${randomBytes(24).toString("base64url")}`, engine = await (this.engine ??= launch(this.proxy));
    const context = await engine.newContext({
      viewport: SIZE, deviceScaleFactor: 1, userAgent: text.agents.desktop, locale: "en-US", acceptDownloads: false, serviceWorkers: "block",
      ...(state ? { storageState: JSON.parse(state) as never } : {}),
    });
    const w = new Window(owner, person, context);
    this.open_.set(id, w);
    const tab = await context.newPage();
    w.loading = true;
    void tab.goto(url, { waitUntil: "load", timeout: 45_000 }).catch(() => {}).finally(() => { w.loading = false; });
    return id;
  }
  private find(owner: string, id: string) {
    const w = this.open_.get(id);
    if (!w || w.owner !== owner) throw new WindowError("gone", "This window has closed. Open it again.");
    w.used = Date.now();
    return w;
  }
  async act(owner: string, id: string, acts: Act[]) { await this.find(owner, id).act(acts.slice(0, 200)); }
  /** The page as it is now. Waits a moment for a change when it still looks like `seen`. */
  async look(owner: string, id: string, seen: string): Promise<Look> {
    const w = this.find(owner, id), until = Date.now() + 2000;
    for (;;) {
      const t = w.tab;
      if (!t) throw new WindowError("gone", "This window has closed. Open it again.");
      const jpeg = await t.screenshot({ type: "jpeg", quality: 60, timeout: 8000, caret: "initial", animations: "allow" }).catch(() => null);
      const now = jpeg ? createHash("sha256").update(jpeg).digest("base64url") : seen;
      if (now !== seen || Date.now() > until) return { picture: jpeg && now !== seen ? jpeg.toString("base64") : null, seen: now, url: t.url(), title: (await Promise.race([t.title().catch(() => ""), wait(500).then(() => "")])).slice(0, 200), loading: w.loading };
      await wait(150);
    }
  }
  /** Closes the window and hands back what keeps the person signed in. */
  async keep(owner: string, id: string): Promise<string> {
    const w = this.find(owner, id);
    let state = JSON.stringify(await w.context.storageState({ indexedDB: true }).catch(async () => await w.context.storageState()));
    if (state.length > 600_000) state = JSON.stringify(await w.context.storageState());
    await this.close(id);
    return state;
  }
  async drop(owner: string, id: string) { this.find(owner, id); await this.close(id); }
  private async close(id: string) { const w = this.open_.get(id); this.open_.delete(id); await w?.context.close().catch(() => {}); if (!this.open_.size) { const e = this.engine; this.engine = null; await e?.then((b) => b.close()).catch(() => {}); } }
  private async tidy() { const now = Date.now(); for (const [id, w] of this.open_) if (now - w.used > IDLE || now - w.opened > LONGEST) await this.close(id); }
  async stop() { clearInterval(this.timer); for (const id of [...this.open_.keys()]) await this.close(id); }
}
