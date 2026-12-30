// One visitor's private browser in the cloud: WebKit, with its own cookies and storage, gone when the visit ends.
import { randomUUID } from "node:crypto";
import { cutUnits, differs, extraScripts, imageScale, noHalves, OwnFault, sameSite, scripts, text, viewport, type Around, type Browser, type Device, type Need, type Page, type Picture, type Point, type Refusal } from "@climbos/engine";
import { PAGE_PICTURE, pictureSize, SCENE_HOST, SCENE_URL, type Scene } from "@climbos/scenes";
import { webkit, type Browser as Engine, type BrowserContext, type Frame, type Page as Tab, type Request, type Route } from "playwright";
import sharp from "sharp";
import { askerOf, chosen, frameOf, type Asker, type Cookies } from "./asker.ts";
import { bareBadge, shopifyBy, type Badge } from "./badge.ts";
import { calm } from "./calm.ts";
import { Ears, LISTENS } from "./heard.ts";
import { cookiesFrom, NoRoom, TooLarge, type Proxy, type Sent } from "./net.ts";
import { CLOSED_PAGE, FORM_PAGE, LEFT_OUT_PAGE, noForms, NOT_SENT, onward, type Manners, type Said } from "./polite.ts";
import { MOST, PastPortion, Portion, type Turn, type What } from "./portion.ts";
import { keyOf, matters, mayGo, tells, type Kept } from "./sends.ts";

export { differs };
const s = scripts;
/** What a page's script gave back. The scripts cut long texts, which can leave half an emoji. */
const clean = <T>(v: T): T => (typeof v === "string" ? noHalves(v) : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v) as T;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Two of the reasons why a page didn't open. A battle tells buyers the second in place of the first. */
export const PRIVATE = "The address is on a private network, which climbOS can’t open.", NO_ANSWER = "The server couldn’t be reached.";
/** Said of a page that sends the runner more than MOST.document. The page of a real website is far under it. */
const TOO_LARGE = "This page is over 20 MB, so climbOS stopped loading it.";
/** `refused` is there when a check or a firewall stood in the way, for the page that offers what helps. */
export class CannotOpen extends Error { constructor(readonly why: string, readonly refused?: Refusal) { super(`The website didn’t open. ${why}`); this.name = "CannotOpen"; } }

/** An engine script that asks for the element with the focus, asking inside components (open shadow roots) too. Without one it is the same element. */
const FOCUSED = "(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; })()";
const deep = (script: string) => script.replaceAll("document.activeElement", () => FOCUSED);
/** Sets a slider of the browser's own to the nearest value it allows. For one a website made, says where it stands. Null for anything else. */
const SLIDE = `const f = ${FOCUSED}; if (!f) return null;
if (f.matches('input[type=range]')) {
  if (want === null || f.disabled) return false;
  const was = f.value; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, String(want));
  if (f.value !== was) for (const kind of ['input', 'change']) f.dispatchEvent(new Event(kind, {bubbles: true, composed: kind === 'input'}));
  return true;
}
if (f.getAttribute('role') !== 'slider') return null;
const n = k => { const v = f.getAttribute('aria-value' + k); return v === null || v.trim() === '' || isNaN(v) ? null : Number(v); };
return {now: n('now'), min: n('min'), max: n('max')};`;

/** Added to the guard in a walk. The runner sees every request but not what a socket says. Signs of life may go. */
const SOCKETS = String.raw`if (window.WebSocket) { const wgNow = performance.now.bind(performance), wgCall = Reflect.apply, wgSend = WebSocket.prototype.send, wgOn = addEventListener.bind(window); let wgAt = -1e9;
for (const kind of ['pointerdown', 'mousedown', 'keydown']) wgOn(kind, (e) => { if (e.isTrusted) wgAt = wgNow(); }, true);
WebSocket.prototype.send = function (said) { if (wgNow() - wgAt < 2000 && !(typeof said === 'string' && said.length < 300 && /heartbeat|\bping\b|\bpong\b|keep-?alive/i.test(said))) { wgPost({ kind: 'socket', label: this.url }); return; } return wgCall(wgSend, this, arguments); }; }
`;
/**
 * The same guard the Mac app puts in every page. It stops anything final: sending a form, paying, changing an account.
 * Reports go through a binding that the page can't find, and links that open a new tab load in this one.
 */
export const guard = (device: Device, signedIn: boolean, word = "", /** For the guide of a walk: what is typed is watched by the runner, and a socket says nothing for two seconds after a press. */ walk = false) => `(() => {
const wgSay = window.__climbPost, wgRaw = window.__playwright__binding__, wgWrite = JSON.stringify, wgWord = ${JSON.stringify(word)}; let wgCount = 1e6; try { delete window.__climbPost } catch (e) {}
// The page can replace every step of Playwright's own way out and read what passes. So this goes straight to the browser, through copies taken before the page's code ran.
const wgPost = (m) => { if (!wgWord) return wgSay(m); const said = wgWrite({ kind: m.kind, label: m.label, word: wgWord }); if (wgRaw) wgRaw(wgWrite({ name: '__climbPost', seq: ++wgCount, serializedArgs: [said] })); else wgSay(said); };
${walk ? SOCKETS : ""}${(walk ? s.guard.replace("if (leaks(url) || bodyLeaks(body)) return true;", "") : s.guard).replace("webkit.messageHandlers.wg.postMessage", "wgPost").replace("signedIn = false, phone = false", `signedIn = ${signedIn}, phone = ${device === "phone"}`)}
window.open = u => { if (u) location.href = u; return null; };
})();`;

/** What a browser is started with: everything but the runner's own secrets. A page that broke out of the browser would find them there. */
export const browserEnv = (all: NodeJS.ProcessEnv = process.env): Record<string, string> => Object.fromEntries(Object.entries(all).filter((x): x is [string, string] => x[1] !== undefined && !/SECRET|TOKEN|KEY|PASSW|DSN|CREDENTIAL|^CLOUD_URL$/i.test(x[0])));
export async function launch(proxy: Proxy): Promise<Engine> { return await webkit.launch({ proxy: { server: proxy.url }, env: browserEnv() }); }

/** One browser for many callers. It starts when it is first needed, and a new one starts after it failed to start or broke, such as when the memory ran out. */
export class Shared {
  private now: Promise<Engine> | null = null;
  constructor(private start: () => Promise<Engine>, private lost: (engine: Engine) => void = () => {}) {}
  get(): Promise<Engine> {
    if (this.now) return this.now;
    const forget = () => { if (this.now === mine) this.now = null; };
    const mine: Promise<Engine> = this.start().then((b) => {
      b.on("disconnected", () => { forget(); this.lost(b); });
      if (!b.isConnected()) forget();
      return b;
    }, (e: unknown) => { forget(); throw e; });
    return (this.now = mine);
  }
  async close() { const e = this.now; this.now = null; await e?.then((b) => b.close()).catch(() => {}); }
}

/**
 * Headers on every scene response. A scene is climbOS's own HTML around text a stranger wrote (an email, a page), so the page
 * may run no script of its own, load no plug-in and move no relative link elsewhere. The runner's own scripts still run.
 */
/** On every page of a saved copy, which is a whole page of somebody else's: besides that, nothing but the copy's own pictures, styles and fonts, and no page in a page. */
export const COPY_HEADERS: Record<string, string> = { "cache-control": "no-store", "content-security-policy": "default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'", "referrer-policy": "no-referrer", "x-dns-prefetch-control": "off", "x-content-type-options": "nosniff" };
export const SCENE_HEADERS: Record<string, string> = { "cache-control": "no-store", "content-security-policy": "script-src 'none'; object-src 'none'; base-uri 'none'" };

/** Asked before the page goes anywhere, in a battle: true when that address belongs to another website, which is then opened apart, by its own rules. The guide of a walk and a look at a menu have one too: there it is an address that isn't opened at all. */
export type Border = (url: string) => boolean;
/** What says which pages of a website may be opened. */
type Rules = Pick<Manners, "may">;
/** One browser's scene as it stands now, and the pages it has been on. */
type Showing = { scene: Scene; seen: Set<string>; /** The pixels of each picture that the page of a saved copy was given so far. */ given: Map<string, number> };
/** Answers a scene's requests from memory. Anything else it asks for is refused, so a scene never reaches the network. */
async function serveScene(route: Route, at: Showing, blocked: string[]) {
  const url = new URL(route.request().url());
  if (url.protocol !== "https:" || url.hostname !== SCENE_HOST) {
    if (blocked.length < 50) blocked.push(url.href.slice(0, 200));
    return await route.abort("blockedbyclient");
  }
  // Where someone has been changes what a scene shows next: an email they opened is read, and one they deleted is gone.
  if (at.scene.after && route.request().isNavigationRequest() && !at.seen.has(url.pathname)) at.scene = at.scene.after(at.seen.add(url.pathname));
  const { scene } = at, headers = scene.copy ? COPY_HEADERS : SCENE_HEADERS;
  if (scene.copy && route.request().isNavigationRequest() && !route.request().frame().parentFrame()) at.given.clear();
  if (url.pathname === "/") return await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", headers, body: scene.html });
  // A page that a saved copy doesn't have is a page that says so.
  let file = scene.files.get(url.pathname) ?? (route.request().isNavigationRequest() ? scene.copy?.none : undefined);
  const size = file && scene.copy?.most !== undefined && !at.given.has(url.pathname) ? pictureSize(file.bytes, file.mime, PAGE_PICTURE) : null;
  if (size) { const more = size.width * size.height; if ([...at.given.values()].reduce((all, n) => all + n, more) > scene.copy!.most!) file = undefined; else at.given.set(url.pathname, more); }
  if (!file) return await route.fulfill({ status: 404, contentType: "text/plain", headers, body: "Not found" });
  return await route.fulfill({ status: 200, contentType: file.mime, headers, body: Buffer.from(file.bytes) });
}

/** Whether a firewall answered with a check for robots in place of the page. Each names it in a header of its own. */
export const challenged = (headers: Record<string, string>): boolean => /challenge|captcha/i.test([headers["x-vercel-mitigated"], headers["cf-mitigated"], headers["x-amzn-waf-action"]].join(" "));
/**
 * Waits for the fades and slides that are running to end, three seconds at most, and then takes them to their end, where a person would see them. A server without a graphics chip draws them late, so a popup
 * that was closed can still be on the screen, whole, a second later. What never ends or takes long, such as a spinner or a slow banner, isn't waited for.
 * The browser calls a fade finished by the clock, also when it hasn't drawn its end yet, so the next frames are waited for too.
 */
export const FADES = `const roots = [document];
for (const root of roots) for (const e of root.querySelectorAll("*")) if (e.shadowRoot) roots.push(e.shadowRoot);
const ending = [...new Set(roots.flatMap((r) => r.getAnimations()))].filter((a) => (a.playState === "running" || (a.playState === "finished" && a instanceof CSSTransition)) && a.timeline === document.timeline && a.effect && a.effect.getComputedTiming().endTime - (a.currentTime ?? 0) <= 2000);
if (!ending.length) return true;
const drawn = () => new Promise((go) => requestAnimationFrame(() => requestAnimationFrame(go)));
return Promise.race([Promise.allSettled(ending.map((a) => a.finished)).then(drawn), new Promise((go) => setTimeout(go, 3000))]).then(() => {
  for (const a of ending) if (a.playState === "running") try { a.finish(); } catch {}
  return true;
});`;

/**
 * Waits until the page stands still, three seconds at most: many links glide to their part of the page. In a picture taken on the way everything is about to be somewhere else,
 * so a visitor would press where something was and say that the page jumped. It stands still once it hasn't moved for 150 ms and three drawn frames, since a busy server draws few.
 */
const STANDS = `return new Promise((go) => {
  const began = performance.now();
  let y = scrollY, since = began, frames = 0;
  const look = () => {
    const now = performance.now();
    if (scrollY !== y) { y = scrollY; since = now; frames = 0; } else frames++;
    if ((now - since >= 150 && frames >= 3) || now - began > 3000) go(true); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  setTimeout(() => go(true), 3200);
});`;

/** The ways of asking that send nothing. */
const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/** The page's words, what its controls hold and how its buttons look, as one short number. Clock times are left out: a countdown changes by itself. */
const MARK = `const seen = (document.body ? document.body.innerText : '').replace(/\\d{1,2}(?::\\d{2}){1,2}/g, '');
  const parts = [...document.querySelectorAll('button,a,input,select,textarea,summary,details,[role],[aria-pressed],[aria-expanded],[aria-checked],[aria-selected]')].slice(0, 3000).map((e) => [e.className && e.className.baseVal === undefined ? e.className : '', e.checked, e.open, e.type === 'password' ? '' : e.value, e.getAttribute('aria-pressed'), e.getAttribute('aria-expanded'), e.getAttribute('aria-checked'), e.getAttribute('aria-selected')].join());
  let h = 5381; for (const c of seen + parts.join('|')) h = (Math.imul(h, 33) ^ c.codePointAt(0)) >>> 0;
  return h.toString(36);`;
/** Where a press leads: the address of the link under it, if there is one. */
const LEADS = `const a = document.elementFromPoint(x, y)?.closest('a[href]'); return a && /^https?:$/.test(a.protocol) && !a.hasAttribute('download') ? a.href : null;`;
/** What came over the channel to the runner, or null when it isn't the guard's. */
const heardFrom = (said: unknown): { kind?: unknown; label?: unknown; word?: unknown } | null => { try { return typeof said === "string" && said.length < 2000 ? (JSON.parse(said) as object) : null; } catch { return null; } };
/** The most one of the runner's scripts may bring back from a page, in characters. */
const MOST_SAID = 2_000_000;
/** Copies of what the runner's scripts need, taken before the page's own code runs and frozen under a name it can't guess. */
const OWN_TOOLS = (name: string) => `Object.defineProperty(window, "${name}", { value: Object.freeze({ make: Function, write: JSON.stringify }) });`;
/** A length or a place on a page, as a number that makes sense. */
const size = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? Math.min(10_000_000, Math.max(0, Math.round(n))) : 0);
/** What can be pressed on the screen that was just pictured, and where it was. */
const SEEN = `const all = [...document.querySelectorAll('a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[onclick]')].slice(0, 3000);
  Object.defineProperty(window, '__climbSeen', { value: all.map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight), configurable: true, enumerable: false }); return true;`;
/** How far the thing that was under this point has moved since. A carousel or a late banner moves a page while Claude thinks; a person's hand would follow. */
const MOVED = `const was = (window.__climbSeen || []).filter(([e, r]) => e.isConnected && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom).sort((a, b) => a[1].width * a[1].height - b[1].width * b[1].height)[0];
  if (!was) return null; const now = was[0].getBoundingClientRect(), dx = now.left - was[1].left, dy = now.top - was[1].top, to = { x: x + dx, y: y + dy };
  if ((Math.abs(dx) < 4 && Math.abs(dy) < 4) || !now.width || !now.height || to.x < 0 || to.y < 0 || to.x >= innerWidth || to.y >= innerHeight) return null;
  const top = document.elementFromPoint(to.x, to.y); return top && (was[0].contains(top) || top.contains(was[0])) ? to : null;`;
/** How long a pressed link gets to change the page, in milliseconds. */
const LATE = 5000;
/** What a page asks for when something on it is pressed. Pictures and films may come later. */
const ASKED = new Set(["fetch", "xhr", "script", "stylesheet"]);
/** What the browser asks for itself even on a site that knows climbOS by its badge: these are long, never end or are sent on leaving, and the runner reads an answer whole. They go without it. */
const UNREAD = new Set(["media", "eventsource", "websocket", "ping", "beacon"]), /** Files to download, films and sound, by their address: as large as they like, and nothing a visitor reads. */ LARGE = /\.(zip|dmg|pkg|exe|msi|iso|rar|7z|gz|tgz|tar|mp4|mov|webm|mkv|mp3|wav|flac)$/i;
/** An answer that turns the visit away. */
const refuses = (status: number, headers: Record<string, string>) => [401, 403, 429].includes(status) || challenged(headers);
/** The longest one answer may take that the runner asks for itself, in seconds. */
const MOST_SECONDS = 45;
/** Whether it was given up for its size. */
const tooMuch = (e: unknown) => e instanceof TooLarge || e instanceof NoRoom;
/** An address without what follows the #. */
const pageOf = (url: string) => url.split("#")[0]!;
export class CloudBrowser implements Browser {
  crashed = false;
  /** The browser is gone and nobody closed it. Nothing on this page will ever answer. */
  died = false;
  /** The server's answer for the page on screen. */
  status = 200;
  /** What a site that isn't the team's own says about the page it was last sent to. Anything but "yes" means a page of the study's own is shown instead. */
  said: Said = "yes";
  /** The language its pages are asked for, as WebKit asks: a page the runner fetches itself would ask for none. */
  private speaks = "en-US,en;q=0.9";
  private hops = 0; private going = false; private explained: Request | null = null;
  /** The page on the screen came from a Shopify store, as its answer says. */
  shop = false;
  readonly errors: string[] = [];
  private typed: string[] = [];
  private stopped: string[] = [];
  private dialog: string | null = null;
  /** What a page did last with its sound since anyone asked: started or stopped it. */
  private sound: "on" | "off" | null = null;
  private loadError: string | null = null;
  private pending: Request | null = null;
  /** What the page has asked for and not had yet, with when it asked. */
  private asking = new Map<Request, number>();
  /** A press on a link to another page, until the page has changed. */
  private leads: { from: string; until: number } | null = null;
  private zoom: number;
  private closed = false;
  /** Ends what is still being read for a page once the visit is over. */
  private reads = new AbortController();
  /** What the runner itself reads for it. */
  private portion = new Portion(this.reads.signal);
  /** The address that is being opened as if somebody typed it. */
  private typing: string | null = null;
  /** Where the site sent the visit on to, whether the way there began on another site, and how long the answers on the way took to begin. */
  private sentOn: { to: string; strayed: boolean; first: number } | null = null;
  /** What the runner itself fetched for the page on the screen, by address, as it came over the line. The page can't tell: for the browser it came from the runner. */
  private came = { first: 0, files: new Map<string, { size: number; packed: boolean }>(), bytes: 0, twice: 0 };
  /** In a battle, the page was on its way to another website. This one stays as it is until whoever has the browser moves on. */
  away = false;
  /** Set for the guide of a walk. `pressed`: something was pressed on this visit, so nothing may be sent any more but to a basket or a search. `now`: a press is being answered, and `fine` that it was on a button of one of these. */
  private walking: { pressed: boolean; now: boolean; fine: boolean; /** Where the pressed link leads. */ link: string; /** What pages send by themselves, by name. */ usual: Set<string>; kept: Kept | null } | null = null;
  /** The last page that stood on the screen. On the way to another website a redirect of this one can come after it. */
  stood = "";
  private readonly ears: Ears;

  private constructor(readonly device: Device, private need: Need, readonly context: BrowserContext, readonly tab: Tab, private proxy: Proxy, private scene: Scene | undefined,
    /** In a scene: the addresses it asked for outside itself, all refused. */ readonly blocked: string[], /** Where a page keeps the runner's untouched copies of Function and JSON.stringify. */ private tools: string, private border?: Border, /** What the site is shown about who visits. */ readonly badge?: Badge) { this.zoom = need === "lowVision" ? 1.5 : 1; this.ears = new Ears(tab); }

  /** With a scene, the browser shows that page on its private host and nothing else. `colorScheme` is the screen's light or dark mode, when the test asks for one. `manners` is for a site that isn't the team's own. In a battle, `border` watches for the way to another website, and `had` is what this one left with the buyer when they were here before. `badge` is what the site is shown about who visits. */
  static async open(engine: Engine, device: Device, need: Need, proxy: Proxy, signal?: AbortSignal, signIn?: string | null, locale = "en-US", scene?: Scene, colorScheme?: "light" | "dark", manners?: Rules, { border, had, badge, walk = false }: { border?: Border; had?: string | null; badge?: Badge; /** A guide walks here: see `walking`. It needs a border. */ walk?: boolean } = {}): Promise<CloudBrowser> {
    const size = viewport(device), zoom = need === "lowVision" ? 1.5 : 1;
    const context = await engine.newContext({
      // Zooming a browser makes the page's own window smaller and its pixels larger. This does the same.
      viewport: { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) }, deviceScaleFactor: imageScale(device) * zoom,
      userAgent: text.agents[device], locale, timezoneId: "America/New_York", acceptDownloads: false, serviceWorkers: "block", hasTouch: false,
      ...(signIn || had ? { storageState: JSON.parse((signIn || had)!) as never } : {}), ...(colorScheme ? { colorScheme } : {}),
    });
    try {
      let browser: CloudBrowser | null = null;
      // A page can find the channel to the runner, but not this word, which only the guard's own code holds.
      const word = randomUUID(), tools = `__${randomUUID().replaceAll("-", "")}`;
      await context.exposeBinding("__climbPost", (_, said: unknown) => { const m = heardFrom(said); if (m?.word === word) browser?.received(String(m.kind), String(m.label ?? "")); });
      await context.addInitScript(OWN_TOOLS(tools));
      await context.addInitScript(manners ? `${noForms.before}\n${guard(device, Boolean(signIn), word)}\n${noForms.after}` : guard(device, Boolean(signIn), word, walk));
      if (need === "screenReader") await context.addInitScript(LISTENS);
      const blocked: string[] = [];
      if (scene) {
        // Before any other rule: a scene's requests never reach the proxy or the network.
        const showing: Showing = { scene, seen: new Set(), given: new Map() };
        await context.route("**/*", async (route) => { if (border && browser?.leaves(route.request())) await route.abort("aborted"); else await serveScene(route, showing, blocked); });
        await context.routeWebSocket(/.*/, (ws) => void ws.close());
      }
      if (manners && !scene) await context.route("**/*", async (route) => { if (browser) await browser.politely(route, manners).catch(() => {}); else await route.abort("blockedbyclient"); });
      // Only the site's own addresses come by here, so everything else loads as it always does.
      else if (badge && !scene) await context.route(badge.covers, async (route) => { if (browser) await browser.carry(route, badge).catch(() => route.abort("failed").catch(() => {})); else await route.abort("blockedbyclient"); });
      // Added last, so it is asked first.
      if (border && !manners && !scene) await context.route("**/*", async (route) => { if (browser) await browser.stay(route).catch(() => route.abort("failed").catch(() => {})); else await route.abort("blockedbyclient"); });
      const tab = await context.newPage();
      browser = new CloudBrowser(device, need, context, tab, proxy, scene, blocked, tools, border, badge);
      if (walk) browser.walking = { pressed: false, now: false, fine: false, link: "", usual: new Set(), kept: null };
      browser.listen();
      if ((manners || badge) && !scene) {
        // WebKit makes de-DE of de, so it is asked rather than told.
        const own = (await browser.run<string>("return navigator.languages[0]")) || locale, short = own.split("-")[0]!;
        browser.speaks = own === short ? own : `${own},${short};q=0.9`;
      }
      signal?.addEventListener("abort", () => void browser!.close().catch(() => {}), { once: true });
      signal?.throwIfAborted();
      return browser;
    } catch (e) { await context.close().catch(() => {}); throw e; }
  }

  /**
   * Opens a page of a site that isn't the team's own only when its robots.txt lets it, asking again at every redirect, and never sends a form.
   * What a page is made of (pictures, scripts, other sites' frames) loads as it always does, and what its scripts send isn't sent.
   */
  private async politely(route: Route, manners: Rules) {
    const r = route.request(), url = r.url();
    if (this.leaves(r)) return await route.abort("aborted");
    if (!r.isNavigationRequest()) return await (!READS.has(r.method()) ? route.abort("blockedbyclient") : this.badge?.covers.test(url) ? this.carry(route, this.badge) : route.continue());
    const main = r.frame() === this.tab.mainFrame(), show = (body: string, status = 200) => route.fulfill({ status, contentType: "text/html; charset=utf-8", body });
    if (main) { this.said = "yes"; this.going = false; }
    if (r.method() !== "GET" || new URL(url).search === NOT_SENT) { this.hops = 0; return await show(FORM_PAGE); }
    if (!main && !sameSite(url, this.tab.url())) return await route.continue();
    const who = this.asker(r, main ? "page" : "inside"), turn = await this.takes(route, main ? "page" : "inside");
    // Until the browser has it, it counts as held here.
    if (turn) try { await this.fetched(route, manners, turn, main, show, who); } finally { turn.over(); }
  }
  /**
   * Keeps a page inside its border where no robots.txt is asked: nothing is asked of an address behind it, also when the site's own server sends the visit there, in a window of its own or not.
   * And made-up details stay here, whatever a page does to the guard inside it.
   */
  private async stay(route: Route) {
    const r = route.request(), nav = r.isNavigationRequest(), frame = (() => { try { return r.frame(); } catch { return null; } })(), main = frame === this.tab.mainFrame();
    if (this.leaves(r)) return await route.abort("aborted");
    if (this.keepsBack(r, nav, main)) return await route.abort("aborted");
    if (nav && frame?.page() !== this.tab) return await route.abort("blockedbyclient");
    // The browser itself would follow wherever a server sends it on, and say so only afterwards.
    if (nav && main && !this.badge?.covers.test(r.url())) return await this.carry(route, bareBadge(r.url()));
    await route.fallback();
  }
  /** Whether a request stays here, in a walk: one that carries what was typed, and one that isn't only for reading. A page may load what it needs by sending something, until something is pressed. */
  private keepsBack(r: Request, nav: boolean, main: boolean): boolean {
    const w = this.walking;
    if (!w) return false;
    const url = r.url(), method = r.method(), sends = !READS.has(method), page = nav && main, body = sends ? r.postDataBuffer()?.toString("utf8") ?? "" : "", typed = this.typed.length > 0 && tells(r, body, this.typed, /* The link stood there with its address before anyone typed. */ page && !sends && pageOf(url) === w.link);
    if (!typed && (!sends || (!page && !w.pressed) || mayGo({ url, body }, w.fine))) { if (sends && !w.now) w.usual.add(keyOf({ method, url, body })); return false; }
    const key = keyOf({ method, url, body });
    if (!w.now) w.usual.add(key);
    // What only looks something up says nothing, though it is kept too.
    else if (page || (sends && !w.usual.has(key) && matters(url, !this.strange(url)))) w.kept ??= { url, from: this.tab.url(), page };
    return true;
  }
  private keepSocket(at: string) { const w = this.walking; if (w?.now && !(URL.canParse(at) && this.strange(at))) w.kept ??= { url: this.tab.url(), from: this.tab.url(), page: false }; }
  /** Whether an address is another company's, whatever its port. */
  private strange(url: string): boolean { const bare = (u: string) => new URL(u).hostname.replace(/^www\./, ""), own = URL.canParse(this.tab.url()) ? bare(this.tab.url()) : "", host = bare(url); return host !== own && !host.endsWith(`.${own}`) && !own.endsWith(`.${host}`); }
  /** Leave to read this. Null when there is none, and then the request is dealt with here. */
  private async takes(route: Route, what: What): Promise<Turn | null> {
    try { return await this.portion.turn(what); }
    catch (e) {
      const r = route.request(), late = e instanceof DOMException && e.name === "TimeoutError";
      if (what === "page") { this.explained = r; if (late) this.loadError = this.explain(r.url(), "time"); }
      // The browser asks for a file itself then, without the badge. Nothing was sent for it yet.
      if (what === "file" && (late || e instanceof PastPortion)) await route.continue();
      else if (e instanceof PastPortion) await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: LEFT_OUT_PAGE });
      else await route.abort("failed");
      return null;
    }
  }
  /** Whose request this is, and with it what goes along. */
  private asker(r: Request, what: What): Asker {
    const url = r.url(), page = what === "page", sent = page && this.sentOn?.to === pageOf(url) ? this.sentOn : null;
    if (page) { this.sentOn = null; this.came = { first: sent?.first ?? 0, files: new Map(), bytes: 0, twice: 0 }; }
    const who = askerOf({ url, method: r.method(), what, headers: r.headers(), top: this.tab.url(), frame: frameOf(r), typed: page && this.typing === pageOf(url), strayed: sent?.strayed }, this.badge?.covers);
    if (page) this.typing = null;
    return who;
  }
  /** Writes down what came for the page, as the browser would have: only what the page itself asked for, and only what its server lets it know. */
  private count(r: Request, answer: Sent, what: What) {
    const url = r.url(), top = what === "page" ? url : this.tab.url(), own = new URL(url).origin, allowed = answer.headers["timing-allow-origin"] ?? "", { came } = this;
    if (what === "page") came.first += answer.first;
    const had = came.files.has(url), again = had && what === "file" && !["fetch", "xhr"].includes(r.resourceType());
    came.files.set(url, { size: answer.line, packed: answer.line !== answer.body.length || Boolean(answer.headers["content-encoding"]) });
    const main = this.tab.mainFrame(), asks = (() => { try { const f = r.frame(); return what === "inside" ? f.parentFrame() === main : f === main; } catch { return false; } })();
    if (!asks) return;
    // The browser keeps a picture it was given for the next time it stands on the page. One that came by way of the runner it asks for again.
    if (again) came.twice++; else if (own === (URL.canParse(top) ? new URL(top).origin : "") || allowed.split(",").some((x) => ["*", URL.canParse(top) ? new URL(top).origin : ""].includes(x.trim()))) came.bytes += answer.line;
  }
  /** How large one of the site's own files was as it came over the line, and whether it was packed. Null for one the browser fetched itself. */
  cameAs = (url: string): { size: number; packed: boolean } | null => this.came.files.get(url) ?? null;
  private async cookieFor(url: string, which: Cookies): Promise<{ cookie?: string }> { const had = chosen(which === "none" ? [] : await this.context.cookies(url), which).map((c) => `${c.name}=${c.value}`).join("; "); return had ? { cookie: had } : {}; }
  /** One at a time: a cookie the browser won't take is no reason to lose the others. */
  private async keepCookies(url: string, lines: string[]) { for (const c of cookiesFrom(url, lines)) await this.context.addCookies([c]).catch(() => {}); }
  private async fetched(route: Route, manners: Rules, turn: Turn, main: boolean, show: (body: string) => Promise<void>, who: Asker) {
    const r = route.request(), url = r.url(), said = await manners.may(url, turn.signal).catch(() => null);
    if (said === null) return await route.abort("failed");
    if (main) this.said = said;
    if (said !== "yes") { this.hops = 0; return await show(CLOSED_PAGE); }
    let answer;
    try {
      const had = await this.cookieFor(url, who.cookies), badge = who.own ? this.badge : undefined, ask = () => this.proxy.page(url, { headers: { ...r.headers(), ...had, "accept-language": this.speaks, ...badge?.headers(url) }, most: MOST.document, seconds: MOST_SECONDS, signal: turn.signal, took: turn.took });
      answer = await ask();
      if (badge?.heard(url, answer.headers) && refuses(answer.status, answer.headers)) { turn.again(); answer = await ask(); }
    } catch (e) {
      if (!main && tooMuch(e)) return await show(LEFT_OUT_PAGE);
      if (main) this.explained = r;
      // One given up for the next page says nothing about the site.
      if (main && !turn.signal.aborted) this.loadError = tooMuch(e) ? TOO_LARGE : this.explain(url, e instanceof Error ? e.message : "");
      return await route.abort("failed");
    }
    await this.keepCookies(url, answer.cookies);
    // Its firewall asks for proof of a person. That is a no to climbOS, so the check isn't run: one that clears by itself can leave a page with half of its parts, which nobody else would see.
    if (main && challenged(answer.headers)) { this.said = "no"; this.hops = 0; return await show(CLOSED_PAGE); }
    const status = answer.status, to = answer.headers.location;
    if (status < 300 || status > 399) { if (main) this.hops = 0; this.count(r, answer, main ? "page" : "inside"); return await route.fulfill({ status, headers: answer.headers, body: answer.body }); }
    if (!to || !URL.canParse(to, url) || ++this.hops > 10) { this.hops = 0; if (main) { this.loadError = "The site kept sending the visit elsewhere."; this.explained = r; } return await route.abort("failed"); }
    const next = new URL(to, url);
    // An app's own link is no page. WebKit would wait for one that never comes.
    if (!/^https?:$/.test(next.protocol)) { this.hops = 0; if (main) { this.loadError = this.explain(url, ""); this.explained = r; } return await route.abort("failed"); }
    if (!next.hash) next.hash = new URL(url).hash;
    if (main) { this.going = true; this.sentOn = { to: pageOf(next.href), strayed: who.cookies !== "all", first: this.came.first + answer.first }; }
    await show(onward(next.href));
  }

  /**
   * Asks for something of the site with what its owner lets climbOS in by. The runner asks, one address at a time, and hands the page the answer: the browser itself would take
   * those headers along to wherever the site sends a request on, another company's site included. So a page that moves is opened again at its new address, and gets there only what is meant for that one.
   */
  private async carry(route: Route, badge: Badge) {
    const r = route.request(), url = r.url(), sent = r.postDataBuffer(), nav = r.isNavigationRequest(), main = nav && r.frame() === this.tab.mainFrame(), method = r.method(), headers = r.headers(), what: What = main ? "page" : nav ? "inside" : "file";
    if (this.leaves(r)) return await route.abort("aborted");
    const who = this.asker(r, what);
    // Another website's frame inside this one, or a page of it that a script made: the browser asks for that itself, with what it always sends.
    if (!who.own) return await route.continue();
    // A file in a form, or a body the browser doesn't hand over, would arrive without what is in it. The browser sends those itself, without the badge.
    // Inside a border the page itself comes this way whatever its address looks like, or its server could send it anywhere.
    if ((LARGE.test(new URL(url).pathname) && !(main && this.border)) || (!nav && (UNREAD.has(r.resourceType()) || (!READS.has(method) && (sent ? sent.includes('; filename="') : "content-type" in headers))))) return await route.continue();
    const turn = await this.takes(route, what);
    // Until the browser has it, it counts as held here.
    if (turn) try { await this.carried(route, badge, turn, what, who); } finally { turn.over(); }
  }
  private async carried(route: Route, badge: Badge, turn: Turn, what: What, who: Asker) {
    const r = route.request(), url = r.url(), main = what === "page", nav = what !== "file";
    let left = false;
    let at = url, method = r.method(), body = r.postDataBuffer(), headers: Record<string, string> = { ...r.headers(), "accept-language": this.speaks };
    const fail = async (why: string) => { if (main) { this.hops = 0; this.loadError = why; this.explained = r; } await route.abort("failed"); }, from = new URL(url).host;
    if (main) this.going = false;
    for (let n = 0; n < 10; n++) {
      const home = new URL(at).host === from;
      let answer;
      // Another host is asked as a stranger: nothing of who the visitor is there goes along, since the page may read this answer as if it came from its own site.
      const ask = async () => {
        const { cookie: _, "content-length": __, ...plain } = headers, got = await this.proxy.page(at, { method, body, headers: { ...plain, ...(home && !left ? await this.cookieFor(at, who.cookies) : {}), ...badge.headers(at) }, most: MOST.document, seconds: MOST_SECONDS, signal: turn.signal, took: turn.took });
        await this.keepCookies(at, got.cookies);
        return got;
      };
      // A store on an address of its own says so in its first answer. Then it is asked once more, signed as Shopify reads it.
      try { answer = await ask(); if (badge.heard(at, answer.headers) && refuses(answer.status, answer.headers)) { turn.again(); answer = await ask(); } }
      catch (e) {
        // Given up for the next page, which says nothing about the site.
        if (turn.signal.aborted) { if (main) this.explained = r; return await route.abort("failed"); }
        if (!tooMuch(e)) return await fail(this.explain(at, e instanceof Error ? e.message : ""));
        if (main) return await fail(TOO_LARGE);
        if (nav) return await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: LEFT_OUT_PAGE });
        // A file that is too large, or for which there is no room now, the browser gets itself, without the badge. What someone sent isn't sent twice.
        return await (READS.has(r.method()) ? route.continue() : route.abort("failed"));
      }
      const { status } = answer, to = answer.headers.location;
      if (status < 300 || status > 399 || !to) {
        if (main) { this.hops = 0; this.shop = shopifyBy(at, answer.headers); }
        const allowed = answer.headers["access-control-allow-origin"];
        if (!home && ["fetch", "xhr"].includes(r.resourceType()) && allowed !== "*" && allowed !== new URL(url).origin) return await route.abort("failed");
        this.count(r, answer, what);
        // Another host's cookies are kept for that host, and aren't this one's.
        const { "set-cookie": own, ...said } = answer.headers;
        return await route.fulfill({ status, headers: home && own !== undefined ? answer.headers : said, body: answer.body });
      }
      const next = URL.canParse(to, at) ? new URL(to, at) : null;
      if (!next || !/^https?:$/.test(next.protocol)) return await fail(this.explain(at, ""));
      const again = !READS.has(method) && (status === 307 || status === 308); // the same form, sent once more to its new address
      if (nav && !again) {
        if (main && ++this.hops > 10) return await fail("The site kept sending the visit elsewhere.");
        if (!next.hash) next.hash = new URL(url).hash;
        if (main) { this.going = true; this.sentOn = { to: pageOf(next.href), strayed: who.cookies !== "all", first: this.came.first + answer.first }; }
        return await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: onward(next.href) });
      }
      // What someone typed is sent on within the site only.
      if (again && !badge.covers.test(next.href)) return await fail(this.explain(at, ""));
      if (!again && !READS.has(method)) { method = "GET"; body = null; headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^content-/.test(k))); }
      // Once it has been elsewhere it comes back as a stranger, as in a browser.
      if (next.host !== from) left = true;
      if (next.host !== from) headers = Object.fromEntries(Object.entries({ ...headers, ...(headers.referer ? { referer: `${new URL(url).origin}/` } : {}) }).filter(([k]) => k !== "authorization" && k !== "cookie"));
      at = next.href;
    }
    await fail("The site kept sending the visit elsewhere.");
  }

  /** Whether a request takes the page to another website of a battle. Then nothing is asked of that one here. */
  private leaves(r: Request): boolean {
    if (!this.border || !r.isNavigationRequest() || r.frame() !== this.tab.mainFrame() || !this.border(r.url())) return false;
    this.pending = null; this.going = false; this.leads = null; this.hops = 0;
    return (this.away = true);
  }

  private received(kind: string, label: string) {
    if (kind === "stopped" && this.stopped.length < 50) this.stopped.push(cutUnits(label, 120) || "Submit");
    if (kind === "socket" || (kind === "blockedRequest" && label === "WebSocket")) this.keepSocket(label);
    if (kind === "sound" && (label === "on" || label === "off")) this.sound = label;
    if (kind === "error" && this.errors.length < 50) this.errors.push(cutUnits(label, 200));
  }
  private listen() {
    const main = this.tab.mainFrame(), ours = (r: Request) => { try { return r.isNavigationRequest() && r.frame() === main; } catch { return false; } };
    this.tab.on("dialog", (d) => {
      if (d.type() === "beforeunload") return void d.accept().catch(() => {});
      this.dialog = d.message();
      void d.dismiss().catch(() => {});
    });
    this.tab.on("crash", () => { this.crashed = true; });
    this.tab.on("close", () => { if (!this.closed) this.died = true; });
    // On its way to an address that `carry` isn't asked about, it has left the site and nothing more is to come from there.
    this.tab.on("request", (r) => { if (ours(r)) { this.pending = r; if (this.badge && !this.badge.covers.test(r.url())) this.going = false; } if (ASKED.has(r.resourceType())) this.asking.set(r, Date.now()); });
    this.tab.on("requestfinished", (r) => { this.asking.delete(r); });
    this.tab.on("requestfailed", (r) => { this.asking.delete(r); });
    this.tab.on("response", (r) => { if (ours(r.request())) { this.status = r.status(); if (!this.badge) this.shop = shopifyBy(r.url(), r.headers()); } });
    this.tab.on("framenavigated", (f) => { if (f === main) this.pending = null; });
    // An answer that isn't a page, such as a download, never reaches "framenavigated".
    this.tab.on("requestfinished", (r) => { if (r === this.pending) setTimeout(() => { if (r === this.pending) this.pending = null; }, 400); });
    this.tab.on("requestfailed", (r) => {
      if (!ours(r)) return;
      if (r === this.pending) this.pending = null;
      if (r === this.explained) return; // its reason is known already
      const why = r.failure()?.errorText ?? "";
      if (!/cancel|abort|interrupted|blocked by client/i.test(why)) this.loadError = this.explain(r.url(), why);
    });
    this.context.on("page", (p) => { if (p !== this.tab) void p.close().catch(() => {}); });
  }
  private explain(url: string, why: string) {
    const host = URL.canParse(url) ? new URL(url).hostname : "";
    if (this.proxy.refused.has(host)) return PRIVATE;
    if (/certificate|ssl|tls/i.test(why)) return "The site’s security certificate has a problem.";
    if (/time/i.test(why)) return "The site took too long to answer.";
    return NO_ANSWER;
  }

  /** Runs one of the engine's scripts, whose words are the names of its inputs. */
  async run<T>(script: string, inputs: Record<string, unknown> = {}, where: Pick<Tab, "evaluate"> | Frame = this.tab): Promise<T | null> {
    try {
      const work = where.evaluate(async ([body, names, values, tools, most]) => {
        // The page may have replaced its own. These were taken before any of its code ran. Measured here, so that an answer too large never leaves the page.
        const own = (window as unknown as Record<string, { make: FunctionConstructor; write: typeof JSON.stringify } | undefined>)[tools] ?? { make: Function, write: JSON.stringify };
        const said = own.write(await (new own.make(...names, body) as (...a: unknown[]) => unknown)(...values));
        return typeof said === "string" && said.length <= most ? said : null;
      }, [script, Object.keys(inputs), Object.values(inputs), this.tools, MOST_SAID] as [string, string[], unknown[], string, number]);
      const said = await Promise.race([work, wait(8000).then(() => null)]);
      return typeof said === "string" ? clean(JSON.parse(said) as T) : null;
    } catch { return null; }
  }

  async open(url: string): Promise<number> {
    const start = Date.now();
    this.loadError = null;
    this.status = 200;
    const host = new URL(url).hostname;
    if (!this.scene) await this.proxy.check(host);
    if (this.proxy.refused.has(host)) throw new CannotOpen(this.explain(url, ""));
    // A saved copy goes by the website's own addresses, and none of them is ever asked for.
    this.typing = pageOf(new URL(url).href);
    try { await this.tab.goto(this.scene?.copy ? this.scene.copy.to(url) ?? new URL("/gone/0", SCENE_URL).href : url, { waitUntil: "commit", timeout: 45_000 }); }
    catch (e) { throw new CannotOpen(this.loadError ?? this.explain(url, e instanceof Error ? e.message : "")); }
    this.typing = null;
    const seconds = await this.settle(start, 45);
    if (this.loadError) throw new CannotOpen(this.loadError);
    if (this.proxy.refused.has(host)) throw new CannotOpen(this.explain(url, ""));
    return seconds;
  }
  private async loading() { return this.pending !== null || this.going || (await this.run<string>("return document.readyState")) !== "complete"; }
  async settle(since: number, longest = 12): Promise<number> {
    await wait(350);
    while (!this.closed && !this.crashed && !this.died && !this.away && !this.loadError && Date.now() - since < longest * 1000 && (await this.loading())) await wait(100);
    const loaded = (Date.now() - since) / 1000;
    // An app that changes its own pages can take a while on a busy machine. Someone who pressed a link waits for it, and that wait isn't told as the page's.
    while (this.leads && !this.closed && !this.crashed && !this.died && !this.away && !this.loadError && !this.stopped.length && this.dialog === null && Date.now() < this.leads.until && pageOf(this.tab.url()) === this.leads.from) await wait(100);
    this.leads = null;
    // Pages built in the browser keep adding text after loading; wait until the amount stops changing.
    for (let n = 0, last = -1; n < 8 && !this.closed && !this.crashed && !this.died && !this.away; n++) {
      const now = size(await this.run<number>("return document.body ? document.body.innerText.length : 0"));
      if (now === last && now > 0 && ![...this.asking.values()].some((at) => at >= since)) break;
      last = now;
      await wait(300);
    }
    if (!this.closed && !this.crashed && !this.died && !this.away && !this.loadError) { await this.run(STANDS); await this.run(FADES); this.stood = this.tab.url(); }
    return loaded;
  }
  async state(): Promise<Page> {
    const d = await this.run<{ url: string; title: string; y: number; height: number; view: number; text: number }>(s.state);
    const mark = d ? await this.run<string>(MARK) : null;
    const at = this.scene?.copy?.at(this.tab.url());
    return d ? { url: this.tab.url(), title: String(d.title ?? "").slice(0, 1000), y: size(d.y), height: size(d.height), view: size(d.view), textLength: size(d.text), ...(mark ? { mark } : {}), ...at } : { url: this.tab.url(), title: "", y: 0, height: 0, view: 0, textLength: 0 };
  }
  async picture(): Promise<Picture> {
    let png: Buffer;
    const started = Date.now();
    try { png = await this.tab.screenshot({ type: "png", timeout: 15_000, caret: "initial", animations: "allow" }); }
    catch (e) {
      if (this.closed || this.crashed || this.died) throw e;
      calm.took(Date.now() - started);
      await wait(1000);
      // A machine with too many heavy pages open needs longer. If this fails too, the page had no part in it.
      try { png = await this.tab.screenshot({ type: "png", timeout: 45_000 }); }
      catch (e) { if (this.closed || this.crashed || !(e instanceof Error) || e.name !== "TimeoutError") throw e; throw new OwnFault("climbOS’s server was too busy to take a picture of the page."); }
    }
    calm.took(Date.now() - started);
    if (!this.closed && !this.crashed) await this.run(SEEN);
    const size = viewport(this.device), scale = imageScale(this.device);
    return await encode(png, size.width * scale, size.height * scale, this.need === "colorBlind");
  }
  shows = async (words: string) => (await this.run<boolean>(extraScripts.shows, { words })) ?? false;
  sees = async (part: string) => await this.run<boolean>(`return [...document.querySelectorAll(part)].some((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= Math.min(40, r.height); });`, { part });
  async enlarge() { if (await this.run<number>(extraScripts.enlarge)) await wait(200); }
  text = async () => (await this.run<string>(s.text)) ?? "";
  /** All its words, up to `most` letters. `text` is for visits and audits, and keeps the start and the end of a page over 6,000. */
  words = async (most: number) => cutUnits((await this.run<string>("return document.body ? document.body.innerText.replace(/\\n{3,}/g, '\\n\\n').slice(0, letters) : ''", { letters: most })) ?? "", most);
  links = async <T>() => (await this.run<T[]>(s.links)) ?? [];
  /**
   * What the page shows and how it came. What the runner fetched for it the page took for nothing: its size and the wait for its first byte are put in here. How fast it was drawn can't be known
   * then, since the files came by another way than the browser's own, faster on one site and slower on another. With a badge those stay at nothing, which means not checked, and `untimed` says why.
   */
  measure = async <T>(): Promise<T | null> => {
    const m = await this.run<T>(s.audit), seen = m as { bytes?: unknown; requests?: unknown } | null, { came } = this, sum = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, n) : 0);
    if (!seen || typeof seen !== "object" || !came.files.size) return m;
    return { ...m, bytes: sum(seen.bytes) + came.bytes, requests: Math.max(1, sum(seen.requests) - came.twice), ttfb: came.first / 1000, ...(this.badge ? { fcp: 0, load: 0, dom: 0, untimed: true } : {}) } as T;
  };

  // For someone who hears the page

  heard = async (own?: string): Promise<string | null> => await Promise.race([this.ears.heard(own), wait(8000).then(() => null)]);
  focusOn = async (ref: string): Promise<boolean | null> => await Promise.race([this.ears.focusOn(ref), wait(8000).then(() => false)]);
  around = async (ref: string): Promise<Around | null> => await Promise.race([this.ears.around(ref), wait(8000).then(() => null)]);
  async pressOn(ref: string, key: "enter" | "space") { await this.act(() => this.ears.pressOn(ref, key === "space" ? "Space" : "Enter")); await wait(80); }
  async reveal(ref: string) { await this.act(() => this.ears.reveal(ref)); await wait(300); }

  // For the site's checks, never during a visit

  /** Runs axe-core on the page and returns the rules it breaks, with their tags and up to three places. The library goes in as text, because a strict site would refuse to load it. */
  async rules(source: string, without: string[]) {
    await Promise.race([this.tab.evaluate(source), wait(8000)]).catch(() => {});
    return await this.run<{ broken: { id: string; impact: string; help: string; places: number; tags: string[]; examples: { page: string; selector: string; snippet: string }[] }[]; passed: number }>(`return window.axe ? window.axe.run(document, {resultTypes: ['violations', 'passes'], runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], rules: Object.fromEntries(without.map(i => [i, {enabled: false}]))}).then(r => ({broken: r.violations.map(v => ({id: v.id, impact: v.impact || 'minor', help: v.help, places: v.nodes.length, tags: v.tags, examples: v.nodes.slice(0, 3).map(n => ({page: location.href, selector: Array.from(n.target.flat(9).join(' ')).slice(0, 300).join(''), snippet: Array.from(n.html || '').slice(0, 300).join('')}))})), passed: r.passes.length})) : null;`, { without });
  }
  cookies = async () => (await this.context.cookies()).map((c) => c.name);
  /** Makes the window smaller, as zooming in does, and back. */
  async resize(width: number, height: number) { await this.tab.setViewportSize({ width, height }).catch(() => {}); await wait(400); }

  // Acting

  private at = (p: Point) => ({ x: p.x / this.zoom, y: p.y / this.zoom });
  /** Acting on a page that is closing or crashed does nothing, as for a person. */
  private async act(work: () => Promise<unknown>) { try { await Promise.race([work(), wait(8000)]); } catch (e) { if (this.closed) throw e; } }
  options = async (p: Point) => (await this.run<{ options: string[] }>(s.probe, this.at(p)))?.options ?? [];
  async hover(p: Point) { const q = this.at(p); await this.act(() => this.tab.mouse.move(q.x, q.y)); await wait(120); }
  /** Where a press meant for this point of the last picture lands: on what was there, wherever it has moved since. */
  async aim(p: Point): Promise<Point> {
    const q = this.at(p), moved = await this.run<Point | null>(MOVED, q);
    // The page answers this, so it counts only as a place on the screen.
    const screen = viewport(this.device), at = moved && Number.isFinite(moved.x) && Number.isFinite(moved.y) ? { x: moved.x * this.zoom, y: moved.y * this.zoom } : null;
    return at && at.x >= 0 && at.y >= 0 && at.x < screen.width && at.y < screen.height ? at : p;
  }
  async click(p: Point) {
    p = await this.aim(p);
    await this.hover(p);
    const from = pageOf(this.tab.url()), to = await this.run<string | null>(LEADS, this.at(p));
    this.leads = typeof to === "string" && pageOf(to) !== from ? { from, until: Date.now() + LATE } : null;
    await this.act(() => this.tab.mouse.down());
    await wait(60);
    await this.act(() => this.tab.mouse.up());
  }
  async press(key: "tab" | "enter" | "escape" | "space") {
    // WebKit on a Mac skips links unless Option is held. Safari users who need the keyboard turn that off.
    await this.act(() => this.tab.keyboard.press(key === "tab" ? (process.platform === "darwin" ? "Alt+Tab" : "Tab") : key === "enter" ? "Enter" : key === "space" ? "Space" : "Escape"));
    await wait(80);
  }
  async type(words: string): Promise<boolean> {
    // Only an item someone heard can be in a frame of its own.
    const where = this.ears.frame ?? this.tab;
    const slid = await this.slide(words, where);
    if (slid !== null) return slid;
    if (await this.run<boolean>(deep(s.setPickerValue), { text: words }, where)) return true;
    if (!(await this.run<boolean>(deep(s.clearField), {}, where))) return false;
    const searching = await this.run<boolean>(deep(`${s.isSearch}; return isSearch(document.activeElement);`), {}, where);
    // Before the words go in, so they are watched from the first one.
    if (!searching && words.length >= 3) await this.watch(words.slice(0, 400));
    await this.act(() => this.tab.keyboard.insertText(words.slice(0, 400)));
    await wait(150);
    return true;
  }
  /** Moves the slider that has the focus. False when it won't go there, null when it isn't a slider. */
  private async slide(words: string, where: Tab | Frame): Promise<boolean | null> {
    const number = /-?\d[\d,]*(?:\.\d+)?/.exec(words)?.[0].replaceAll(",", ""), want = number === undefined ? null : Number(number);
    type At = { now: number | null; min: number | null; max: number | null };
    const look = () => this.run<At | boolean>(SLIDE, { want }, where), first = await look();
    if (first === null || typeof first === "boolean") return first;
    if (want === null || first.now === null) return false;
    const goal = Math.min(first.max ?? Infinity, Math.max(first.min ?? -Infinity, want)), until = Date.now() + 6000;
    // Up is more on nearly every slider. One that runs the other way is noticed after a press.
    let now = first.now, more = "ArrowUp", less = "ArrowDown", stuck = 0;
    const step = async (key: string) => {
      await this.act(() => this.tab.keyboard.press(key));
      for (let n = 0; n < 10; n++) { const at = await look(); if (at && typeof at === "object" && at.now !== null && at.now !== now) return at.now; await wait(15); }
      return now;
    };
    while (now !== goal && Date.now() < until) {
      const was = now, off = Math.abs(goal - was);
      now = await step(goal > was ? more : less);
      if (now === was) { if (++stuck > 1) break; [more, less] = ["ArrowRight", "ArrowLeft"]; continue; }
      if (Math.abs(goal - now) < off) { stuck = 0; if (now > goal === was > goal) continue; break; }
      // It went away from the goal: past it by more than before, or the wrong way.
      const passed = now > goal !== was > goal, back = goal > was ? less : more;
      if (passed) { now = await step(back); break; }
      if (++stuck > 1) break;
      [more, less] = [less, more];
    }
    return now === goal || now !== first.now;
  }
  /** What someone typed here so far, and the same told to the browser in which they come back. */
  get details() { return [...this.typed]; }
  async remember(words: string[]) { for (const w of words) await this.watch(w); }
  /** Made-up details never leave the browser: pages opened later know them too, and no address may carry them. */
  private async watch(words: string) {
    if (!this.typed.length) {
      await this.context.route("**/*", (route) => {
        const r = route.request();
        // Handing on reaches the scene's rule in a scene, and the network otherwise.
        // In a walk `stay` has looked at it already, and more closely.
        if (!r.isNavigationRequest() || this.walking) return route.fallback();
        let address = r.url();
        try { address += ` ${decodeURIComponent(address.replace(/\+/g, " "))}`; } catch { /* keep it as it is */ }
        if (!this.typed.some((t) => address.includes(t))) return route.fallback();
        this.received("stopped", "Submit");
        return route.abort("aborted");
      });
    }
    this.typed.push(words);
    await this.context.addInitScript((list) => { (window as unknown as { __wg?: { remember(l: string[]): void } }).__wg?.remember(list); }, [...this.typed]);
  }
  choose = async (words: string, p: Point) => (await this.run<boolean>(deep(s.choose), { ...this.at(p), text: words }, this.ears.frame ?? this.tab)) ?? false;
  async scroll(pages: number) {
    const size = viewport(this.device);
    await this.run(`let e = document.elementFromPoint(x, y);
      while (e && e !== document.body && e !== document.documentElement) {
        const s = getComputedStyle(e);
        if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 20) { e.scrollBy({top: e.clientHeight * pages}); return true; }
        e = e.parentElement;
      }
      window.scrollBy({top: innerHeight * pages, behavior: 'instant'}); return true;`, { ...this.at({ x: size.width / 2, y: size.height / 2 }), pages });
    await wait(500);
  }
  /** `last`: there is a page before the first one, elsewhere. So the way back from that isn't undone, which would load it once more. */
  async back(last = false): Promise<boolean> {
    const before = this.tab.url();
    try { await this.tab.goBack({ waitUntil: "commit", timeout: 10_000 }); } catch { /* look at where it ended up */ }
    const now = this.tab.url();
    if (now === "about:blank" && last) return false;
    if (now === "about:blank") { await this.tab.goForward({ waitUntil: "commit", timeout: 10_000 }).catch(() => {}); return false; }
    return now !== before;
  }
  takeEvents() {
    const events = { stopped: this.stopped[0] ?? null, dialog: this.dialog, loadError: this.loadError, sound: this.sound };
    this.sound = null;
    this.stopped = []; this.dialog = null; this.loadError = null;
    return events;
  }
  /** From here on a press is being answered. `fine`: it is on a button of a basket or a search, and `link` is where it leads when it is on a link. */
  pressing(fine: boolean, link = "") { if (this.walking) Object.assign(this.walking, { pressed: true, now: true, fine, link: pageOf(link), kept: null }); }
  /** What that press was to send and what was kept here, if it is worth ending a walk for. */
  get kept(): Kept | null { return this.walking?.kept ?? null; }
  /** The press is answered. What a page sends from now on it sends by itself. */
  answered() { if (this.walking) Object.assign(this.walking, { now: false, fine: false, link: "", kept: null }); }
  /** Brings the page as far down as it was, for a buyer who comes back to it. */
  async downTo(y: number) { await this.run("window.scrollTo({ top: y, behavior: 'instant' }); return true;", { y }); await wait(200); }
  /** What the website keeps in this browser: its cookies and storage, for a buyer who comes back to it. Null when that couldn't be read. */
  async keeps(): Promise<string | null> { return this.crashed || this.died ? null : await Promise.race([this.context.storageState().then((s) => JSON.stringify(s), () => null), wait(5000).then(() => null)]); }
  async close() { if (this.closed) return; this.closed = true; this.reads.abort(); await this.context.close(); }
}

const toLinear = Float32Array.from({ length: 256 }, (_, n) => { const v = n / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const toByte = (v: number) => { const c = Math.min(1, Math.max(0, v)); return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)); };
/** The JPEG Claude sees, and a tiny gray copy that tells whether a click changed anything. */
export async function encode(png: Uint8Array, width: number, height: number, colorBlind: boolean): Promise<Picture> {
  const page = sharp(png).flatten({ background: "#fff" }).toColourspace("srgb").resize(width, height, { fit: "fill" });
  const grey = await page.clone().resize(64, 64, { fit: "fill" }).greyscale().raw().toBuffer();
  if (!colorBlind) return { jpeg: await page.jpeg({ quality: 70 }).toBuffer(), grey };
  // Red-green colour blindness (deuteranopia), after Machado, Oliveira and Fernandes (2009), in linear light.
  const { data, info } = await page.raw().toBuffer({ resolveWithObject: true });
  for (let n = 0; n < data.length; n += info.channels) {
    const r = toLinear[data[n]!]!, g = toLinear[data[n + 1]!]!, b = toLinear[data[n + 2]!]!;
    data[n] = toByte(0.367322 * r + 0.860646 * g - 0.227968 * b);
    data[n + 1] = toByte(0.280085 * r + 0.672501 * g + 0.047413 * b);
    data[n + 2] = toByte(-0.01182 * r + 0.04294 * g + 0.968881 * b);
  }
  return { jpeg: await sharp(data, { raw: info }).jpeg({ quality: 70 }).toBuffer(), grey };
}
