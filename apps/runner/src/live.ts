// A design prototype played from its public share link, on the open web. The design tool that shows it is somebody else's site: climbOS never
// signs in to it, never asks for access, never answers a robot check, and never changes the shared file.
import { viewport, type Auditor, type Check, type Device, type Kind, type Need, type Page, type Picture, type Subject } from "@climbos/engine";
import type { Browser as Engine, Frame, Route } from "playwright";
import { CloudBrowser, differs } from "./browser.ts";
import type { Proxy } from "./net.ts";
import { within } from "./within.ts";

export const SIGN_IN_WALL = "This prototype link asks people to sign in. Share it so anyone with the link can view it, or upload the screens.";
export const NEEDS_ACCESS = "This prototype link isn’t open to everyone. Share it so anyone with the link can view it, or upload the screens.";
export const TURNED_AWAY = "The design tool turned our browser away, as it does with robots. Upload the screens, or a PDF of them, instead.";
export const LINK_CLOSED = "The prototype link didn’t open. Check the link, or upload the screens.";
export const NOT_DRAWN = "The prototype didn’t appear in time. Start the test again, or upload the screens.";

/** The most seconds for opening the link, and then for the design to be drawn. A design that is there but never still, or nearly empty, gets half the second one. */
const OPEN_SECONDS = 60, DRAW_SECONDS = 30;
export type Limits = { open?: number; draw?: number };
/** The design is a frame or a canvas that fills this much of the window. What is around it is the tool's own. */
const MOST_OF_IT = 0.4;
/** A page with fewer characters than this says one thing, such as "Log in". */
const SHORT = 600, NO_TEXT = 20, AUDIT_TEXT = 6000;

const SIGN_IN = /\b(log ?in|sign ?in|sign up to)\b/i;
const ACCESS = /\b(request access|ask for access|you need (access|permission)|you (don[’']t|do not) have (access|permission)|access denied|this (file|prototype|project|link) is private)\b/i;
/** In a message over a design, only words that are plainly about seeing it. */
const SIGN_IN_TO_SEE = /^\s*(log|sign) ?in\b|\b(log ?in|sign ?in|sign up) to (view|see|open|continue|access)\b/i;
const ROBOT = /\b(verify (that )?you('|’)?(re| are)( a)? human|(are you|you[’']re not|not) a robot|checking your browser|unusual traffic|security check|enable javascript and cookies to continue|just a moment|press (and|&) hold)\b/i;
const GONE = /\b((file|prototype|page|project|link) (was |is )?(not found|no longer (exists|available)|has expired|expired|deleted)|(file|prototype|page|project|link) (doesn[’']t|does not) exist)\b/i;
const ROBOT_FRAME = /^https?:\/\/([^/]*\.)?(challenges\.cloudflare\.com|captcha-delivery\.com|arkoselabs\.com|funcaptcha\.com|hcaptcha\.com\/.*frame=challenge|(google\.com|recaptcha\.net)\/recaptcha\/)/i;
const SIGN_IN_PATH = /\/(log-?in|sign-?in|sso|auth|authorize)(\/|$)/i;

/** The link as it is opened. Figma has a setting in the address that takes its own bar away. */
export function playable(link: string): string {
  const url = new URL(link);
  if (!/(^|\.)figma\.com$/.test(url.hostname) || !url.pathname.startsWith("/proto/")) return link;
  url.searchParams.set("hide-ui", "1");
  return url.href;
}

// Scripts for the page, kept as text.
/** How much of the window an element covers, and the largest canvas, open shadow roots included. */
const COVER = `const cover = (e) => {
  const r = e.getBoundingClientRect(), s = getComputedStyle(e), w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0" ? (w * h) / (innerWidth * innerHeight) : 0;
};
const every = (root, wanted, depth = 0) => [...root.querySelectorAll(wanted), ...(depth < 6 ? [...root.querySelectorAll("*")].filter((e) => e.shadowRoot).flatMap((e) => every(e.shadowRoot, wanted, depth + 1)) : [])];`;
type Look = { title: string; words: string; dialogs: string; password: boolean; canvas: Box | null; ready: boolean; y: number; height: number; view: number };
/** A place in the window, in parts of it from 0 to 1. */
type Box = { x: number; y: number; width: number; height: number };
const LOOK = `(() => { ${COVER}
  const said = (e) => (e.innerText || "").trim(), top = (list) => list.filter((e) => !list.some((o) => o !== e && o.contains(e)));
  let words = document.body ? document.body.innerText : "";
  // A page's own bars offer signing in on any site, so they say nothing about this one.
  for (const bar of top([...document.querySelectorAll("header,nav,footer,[role=banner],[role=navigation],[role=toolbar],[role=menubar]")])) if (said(bar)) words = words.replace(said(bar), " ");
  const canvas = every(document, "canvas").map((e) => [cover(e), e]).sort((a, b) => b[0] - a[0])[0], r = canvas && canvas[0] >= ${MOST_OF_IT} ? canvas[1].getBoundingClientRect() : null;
  const d = document.documentElement;
  return {
    title: document.title, words: words.trim(), password: every(document, "input[type=password]").some((e) => cover(e) > 0),
    dialogs: top([...document.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]")].filter((e) => cover(e) > 0)).map(said).join("\\n"),
    canvas: r && { x: r.left / innerWidth, y: r.top / innerHeight, width: r.width / innerWidth, height: r.height / innerHeight },
    ready: document.readyState === "complete", y: Math.round(scrollY), height: Math.max(d.scrollHeight, document.body ? document.body.scrollHeight : 0), view: innerHeight,
  };
})()`;
const TEXT = `document.body ? document.body.innerText.replace(/\\n{3,}/g, "\\n\\n").slice(0, ${AUDIT_TEXT}) : ""`;

/**
 * Stops the buttons of the tool around the design that would sign somebody in, write to its owner or change the shared file. The guard every page
 * has already stops sending a form, paying and anything that carries typed words. A design's own buttons, in its frame or canvas, are left alone.
 */
const TOOL_GUARD = `(() => {
  const post = window.__climbTool; try { delete window.__climbTool } catch (e) {}
  if (window.top !== window) return;
  ${COVER}
  const ANYWHERE = /^((add|post|leave|write|send)( a| your)? comment|(request|ask for)( edit)? access|ask to edit)$/i;
  const TOOL = /^(comments?|reply|resolve|share|invite|like|edit|duplicate|rename|delete|remix|save|fork|copy link|follow|sign ?up|log ?in|sign ?in|get started|get the app|download)\\b|\\b(comment|duplicate|drafts|edit|editor|access|copy)$|^(open|continue) (in|with)\\b/i;
  let typed = false;
  addEventListener("input", (e) => { const f = e.composedPath()[0]; if (f && (f.isContentEditable || (f.matches && f.matches("textarea")))) typed = true; }, true);
  addEventListener("click", (e) => {
    const path = e.composedPath(), control = path.find((n) => n.matches && n.matches("button,a,input[type=submit],input[type=button],[role=button],[role=menuitem],[role=link]"));
    if (!control) return;
    const label = String(control.innerText || control.value || control.getAttribute("aria-label") || control.title || "").replace(/\\s+/g, " ").trim();
    const apart = every(document, "canvas,iframe").some((n) => cover(n) >= ${MOST_OF_IT} && !path.includes(n));
    if (!(ANYWHERE.test(label) || (apart && TOOL.test(label)) || (typed && /^(comment|post|reply)$/i.test(label)))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    try { post(label.slice(0, 120)); } catch (e) {}
  }, true);
})();`;

/** Requests that would change something kept by the tool, whatever sent them. */
const CHANGES = /(^|[/_-])(comments?|repl(y|ies)|reactions?|likes?|duplicate|fork|invites?|access[_-]?requests?|request[_-]?access)([/_-]|$)/i;
function changes(route: Route): boolean {
  const r = route.request(), method = r.method();
  if (method === "PUT" || method === "PATCH" || method === "DELETE") return true;
  if (method !== "POST") return false;
  if (r.isNavigationRequest() || CHANGES.test(new URL(r.url()).pathname)) return true;
  let body = "";
  try { body = r.postData() ?? ""; } catch { /* not words */ }
  return /"query"\s*:\s*"\s*mutation\b/.test(body);
}

/** The frames from the page down to the one that shows the design: the page itself, then any frame that fills most of the one before. */
async function framesOf(b: CloudBrowser): Promise<{ frame: Frame; box: Box }> {
  const size = viewport(b.device);
  let frame = b.tab.mainFrame(), box: Box = { x: 0, y: 0, width: 1, height: 1 };
  const window = b.tab.viewportSize() ?? size;
  for (let depth = 0; depth < 4; depth++) {
    let best: { frame: Frame; box: Box; part: number } | null = null;
    for (const child of frame.childFrames()) {
      const at = await within(3, child.frameElement().then((e) => e.boundingBox())).catch(() => null);
      if (!at) continue;
      const left = Math.max(at.x, 0), top = Math.max(at.y, 0), width = Math.min(at.x + at.width, window.width) - left, height = Math.min(at.y + at.height, window.height) - top;
      const part = width > 0 && height > 0 ? (width * height) / (window.width * window.height) : 0;
      if (part >= MOST_OF_IT && part > (best?.part ?? 0)) best = { frame: child, part, box: { x: left / window.width, y: top / window.height, width: width / window.width, height: height / window.height } };
    }
    if (!best) break;
    ({ frame, box } = best);
  }
  return { frame, box };
}
const lookAt = (frame: Frame): Promise<Look | null> => within(8, frame.evaluate<Look>(LOOK)).catch(() => null);

/** What is on screen: the page, and the design apart from the tool around it when that can be told. */
type Seen = { page: Look; design: Look; frame: Frame; framed: boolean; box: Box };
async function see(b: CloudBrowser): Promise<Seen | null> {
  const main = b.tab.mainFrame(), page = await lookAt(main), { frame, box } = await framesOf(b);
  if (!page) return null;
  const framed = frame !== main, design = framed ? await lookAt(frame) : page;
  if (!design) return null;
  const c = design.canvas;
  return { page, design, frame, framed, box: c ? { x: box.x + c.x * box.width, y: box.y + c.y * box.height, width: c.width * box.width, height: c.height * box.height } : box };
}

/** The sentence for a page that keeps people out, or null for one that shows something. */
function wallOf(b: CloudBrowser, link: string, { page, design, frame, framed }: Seen): string | null {
  const now = new URL(b.tab.url()), words = `${page.title}\n${page.words}`, apart = framed || design.canvas !== null, short = !apart && page.words.length < SHORT;
  if (ROBOT_FRAME.test(frame.url()) || (short && (ROBOT.test(words) || b.tab.frames().some((f) => /challenges\.cloudflare\.com|captcha-delivery\.com/.test(f.url()))))) return TURNED_AWAY;
  if (page.password || b.status === 401 || (SIGN_IN_PATH.test(now.pathname) && !SIGN_IN_PATH.test(new URL(link).pathname))) return SIGN_IN_WALL;
  const over = page.dialogs.length < SHORT ? page.dialogs : "";
  if ((short && ACCESS.test(words)) || ACCESS.test(over)) return NEEDS_ACCESS;
  if ((short && SIGN_IN.test(words)) || SIGN_IN_TO_SEE.test(over)) return SIGN_IN_WALL;
  if (b.status === 403 || b.status === 429) return TURNED_AWAY;
  if (b.status >= 400 || (short && GONE.test(words))) return LINK_CLOSED;
  return null;
}

/** How many of the picture's 64 by 64 cells in this place differ from the most common shade there. Nought is a blank. */
function marks({ grey }: Picture, box: Box): number {
  const counts = new Map<number, number>(), cells: number[] = [];
  const from = (v: number) => Math.min(63, Math.max(0, Math.ceil(v * 64))), to = (v: number) => Math.min(64, Math.max(1, Math.floor(v * 64)));
  for (let y = from(box.y); y < to(box.y + box.height); y++) for (let x = from(box.x); x < to(box.x + box.width); x++) { const v = grey[y * 64 + x]!; cells.push(v); counts.set(v, (counts.get(v) ?? 0) + 1); }
  const usual = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  return cells.filter((v) => Math.abs(v - usual) > 2).length;
}
const FEW = 12;

/** Waits until the design is drawn and still. Null when nothing was drawn in the time there is. */
async function drawn(b: CloudBrowser, seconds: number, signal?: AbortSignal): Promise<Seen | null> {
  const start = Date.now(), spent = () => (Date.now() - start) / 1000;
  let before: Picture | null = null;
  for (;;) {
    signal?.throwIfAborted();
    if (b.crashed) return null;
    const seen = await see(b), now = await b.picture(), count = seen ? marks(now, seen.box) : 0;
    const loading = seen !== null && (!seen.design.ready || /^\W*(loading|please wait)\b/i.test(seen.design.words) && seen.design.words.length < 60);
    if (seen && count > 0 && !loading && ((count >= FEW && before && !differs(now, before)) || spent() >= seconds / 2)) return seen;
    if (spent() >= seconds) return seen && count > 0 ? seen : null;
    before = now;
    await new Promise((r) => setTimeout(r, Math.min(700, seconds * 100)));
  }
}

/** A browser for a share link: a website's, with no sign-in, that keeps to public addresses and leaves the shared file as it is. */
export async function openLive(engine: Engine, device: Device, need: Need, proxy: Proxy, signal?: AbortSignal, locale?: string, limits: Limits = {}): Promise<CloudBrowser> {
  const b = await CloudBrowser.open(engine, device, need, proxy, signal, null, locale);
  try {
    let stopped: string | null = null;
    await b.context.exposeBinding("__climbTool", (_, label: unknown) => { stopped ??= String(label).slice(0, 120) || "Submit"; });
    await b.context.addInitScript(TOOL_GUARD);
    // The proxy refuses private addresses. WebKit on a Mac can skip a proxy for this computer, so each address is also checked before it is asked for.
    const checked = new Map<string, Promise<boolean>>();
    const refused = (address: string) => {
      const url = new URL(address);
      if (!/^(https?|wss?):$/.test(url.protocol)) return Promise.resolve(false);
      let answer = checked.get(url.hostname);
      if (!answer) checked.set(url.hostname, (answer = proxy.check(url.hostname).then(() => proxy.refused.has(url.hostname))));
      return answer;
    };
    await b.context.route("**/*", async (route) => {
      try {
        if (await refused(route.request().url())) return await route.abort("blockedbyclient");
        if (!changes(route)) return await route.fallback();
        if (route.request().isNavigationRequest()) stopped ??= "Submit";
        await route.abort("blockedbyclient");
      } catch { /* the page has gone */ }
    });
    await b.context.routeWebSocket(/^wss?:\/\/(localhost|[^/]*\.localhost|\d+(\.\d+){3}|\[)/i, async (ws) => { if (await refused(ws.url())) await ws.close(); else ws.connectToServer(); });

    const open = b.open.bind(b), state = b.state.bind(b), scroll = b.scroll.bind(b), events = b.takeEvents.bind(b);
    b.open = async (link) => {
      let seconds: number;
      try {
        seconds = await within(limits.open ?? OPEN_SECONDS, open(playable(link)), signal);
        if (await refused(b.tab.url())) throw new Error("It led to a private address.");
      } catch (e) {
        signal?.throwIfAborted();
        console.error("share link", e instanceof Error ? e.message.split("\n")[0] : e);
        throw new Error(LINK_CLOSED);
      }
      const seen = await drawn(b, limits.draw ?? DRAW_SECONDS, signal), wall = seen && wallOf(b, link, seen);
      if (wall) throw new Error(wall);
      if (!seen) throw new Error(b.status >= 400 ? (b.status === 401 ? SIGN_IN_WALL : b.status === 403 || b.status === 429 ? TURNED_AWAY : LINK_CLOSED) : NOT_DRAWN);
      return seconds;
    };
    // A design in a frame has a scroll of its own, which the page around it doesn't know.
    b.state = async () => {
      const page: Page = await state(), { frame } = await framesOf(b);
      if (frame === b.tab.mainFrame()) return page;
      const inside = await lookAt(frame);
      return inside ? { ...page, y: inside.y, height: inside.height, view: inside.view, textLength: inside.words.length } : page;
    };
    b.scroll = async (pages) => {
      const seen = await see(b);
      if (!seen || (!seen.framed && !seen.design.canvas)) return await scroll(pages);
      const window = b.tab.viewportSize() ?? viewport(device), { x, y, width, height } = seen.box;
      await within(8, (async () => {
        await b.tab.mouse.move((x + width / 2) * window.width, (y + height / 2) * window.height);
        await b.tab.mouse.wheel(0, height * window.height * pages);
      })()).catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    };
    b.takeEvents = () => { const e = events(), tool = stopped; stopped = null; return { ...e, stopped: e.stopped ?? tool }; };
    return b;
  } catch (e) { await b.close().catch(() => {}); throw e; }
}

const NO_WORDS: Check = {
  id: "readableText", area: "creative", weight: 0, title: "Readable text", result: "warning", examples: [],
  detail: "This prototype is drawn as a picture, so climbOS had no text to read. It was judged from what can be seen on the screen.",
};

/**
 * Looks at a share link without Claude: a picture on a computer and a phone, and the first screen's text. Nothing else is opened, and none of a
 * website's checks run, because the site is the design tool's. Throws a sentence for the owner when the link doesn't show the prototype to anyone.
 */
export const liveAuditor = (engine: Engine, proxy: Proxy, kind: Kind, subject: Subject, limits: Limits = {}): Auditor => async (setup, progress, signal) => {
  progress(`Opening the ${kind.noun}`);
  const desktop = await openLive(engine, "desktop", "none", proxy, signal, undefined, limits);
  let phone: CloudBrowser | undefined;
  try {
    const loadSeconds = await desktop.open(setup.url), homeDesktop = (await desktop.picture()).jpeg, { url, title } = await desktop.state(), seen = await see(desktop);
    const all = seen ? await within(8, seen.frame.evaluate<string>(TEXT)).catch(() => "") : "";
    // Few words around a canvas are the tool's, not the design's.
    const text = all.trim().length < (seen?.design.canvas ? SHORT : NO_TEXT) ? "" : all;
    phone = await openLive(engine, "phone", "none", proxy, signal, undefined, limits);
    await phone.open(setup.url);
    const homePhone = (await phone.picture()).jpeg;
    signal.throwIfAborted();
    return { audit: { pages: [{ url, title, text, loadSeconds }], checks: [...kind.checks(subject), ...(text ? [] : [NO_WORDS])] }, homeDesktop, homePhone };
  } catch (e) { signal.throwIfAborted(); throw e; } finally { await Promise.allSettled([desktop.close(), phone?.close()]); }
};
