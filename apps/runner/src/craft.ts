// Collects what packages/engine/src/craft.ts judges: small faults people notice. Each part may fail on its own; the test goes on without it.
// It runs after a page has been measured, so nothing it does to the page changes what the grade is made of.
import tls from "node:tls";
import { craftScripts, craftWords, sameSite, text, type Craft, type CraftPage, type Measured, type Spot } from "@climbos/engine";
import type { Response, Route } from "playwright";
import sharp from "sharp";
import type { CloudBrowser } from "./browser.ts";
import { fetchText, linkStatus, portAllowed, resolve, type Reach } from "./net.ts";

type Over = Spot & { x: number; y: number; w: number; h: number; c: [number, number, number]; a: number; large: boolean };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The most files that are written down. */
const FILES = 1500;
/** The most one page may say of itself, in letters, and the most texts over pictures that are looked at on one screen, and the points of each. A page can change what the scripts here bring back. */
const MOST_SAID = 300_000, TEXTS = 300, POINTS = 4000;
const fits = <T>(said: T | null): T | null => (said && typeof said === "object" && JSON.stringify(said).length <= MOST_SAID ? said : null);
/** Every tag of one kind in a page's own HTML. Each ends before the next one begins, so a page of tags without an end is read once too. */
export const tags = (html: string, name: string): string[] => html.match(new RegExp(`<${name}\\b[^<>]*>`, "gi")) ?? [];
/** The first head of a page's own HTML, whole, or nothing. */
export function headOf(html: string): string { const from = html.search(/<head\b/i), to = from < 0 ? -1 : html.slice(from).search(/<\/head>/i); return to < 0 ? "" : html.slice(from, from + to); }
const MISSING = "/climbos-looks-for-a-page-that-is-not-here";

export class CraftGather {
  readonly craft: Craft = { desktop: [], phone: [], files: [] };
  private sizes: Promise<void>[] = [];
  private on = true;
  constructor(private signal: AbortSignal, /** The longest one part may take. */ private patience = 60_000) {}

  /** The browser answers nothing any more, as with a page whose script never ends once the screen turns dark. Whoever goes on needs another one. */
  stuck = false;
  /** One part of the work, for so long at most. A browser stuck in a page's script answers nobody and never says so. */
  private async part(work: () => Promise<void>, browser = true) {
    this.signal.throwIfAborted();
    if (browser && this.stuck) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const doing = work(); doing.catch(() => {});
    try { await Promise.race([doing, new Promise<never>((_, no) => { timer = setTimeout(() => { if (browser) this.stuck = true; no(new Error("took too long")); }, this.patience); })]); }
    catch (e) { this.signal.throwIfAborted(); console.error("craft", e instanceof Error ? e.message.split("\n")[0] : e); }
    finally { clearTimeout(timer); }
  }

  /** Writes down every file from here on. Call it before the first page opens. */
  watch(b: CloudBrowser) {
    b.tab.on("response", (r: Response) => {
      if (!this.on || this.craft.files.length >= FILES || !/^https?:/.test(r.url())) return;
      const h = r.headers(), cache = h["cache-control"] ?? "", age = Number(/max-age=(\d+)/.exec(cache)?.[1] ?? NaN), kept = !/no-store|no-cache/.test(cache) && (age >= 3600 || /immutable/.test(cache) || (Number.isNaN(age) && Date.parse(h.expires ?? "") > Date.now() + 3_600_000));
      const seen = { url: r.url().slice(0, 500), status: r.status(), kind: r.request().resourceType(), size: Number(h["content-length"]) || 0, packed: /gzip|br|zstd|deflate/.test(h["content-encoding"] ?? ""), kept };
      // With a badge the runner asks for the site's own files and unpacks them, and knows how they came. Of one it doesn't know, nothing is said.
      const came = b.badge?.covers.test(r.url()) ? b.cameAs(r.url()) : undefined;
      if (came) { seen.size = came.size; seen.packed = came.packed; } else if (came === null) seen.size = 0;
      this.craft.files.push(seen);
      if (!seen.size && came === undefined && r.status() === 200) this.sizes.push(r.request().sizes().then((s) => { seen.size = Math.max(0, s.responseBodySize); }, () => {}));
    });
  }

  /** What one page shows. Scrolls through it first, so pictures that wait for someone to get there have come. */
  async page(b: CloudBrowser) {
    // What a script says while the page is scrolled isn't an error while loading, which is graded.
    const said = b.errors.length;
    await this.part(async () => {
      for (let n = 0; n < 8; n++) { const more = await b.run<boolean>("scrollBy({ top: innerHeight, behavior: 'instant' }); return scrollY + innerHeight < document.documentElement.scrollHeight - 2;"); await wait(120); if (!more) break; }
      await b.downTo(0);
      const p = fits(await b.run<CraftPage>(craftScripts.page, { ...craftWords, year: new Date().getFullYear(), phone: b.device === "phone", parts: "" }));
      // Where it is, the browser says. A page can say anything of itself.
      if (p) this.craft[b.device].push({ ...p, url: b.tab.url() });
    });
    b.errors.length = Math.min(b.errors.length, said);
  }

  /** What stays in the way while someone reads on: looked at one screen down, where bars that stick have stuck. */
  async covers(b: CloudBrowser) {
    await this.part(async () => {
      await b.run("scrollTo({ top: innerHeight, behavior: 'instant' }); return true;"); await wait(300);
      const c = fits(await b.run<{ share: number; names: string[] }>(craftScripts.covers));
      if (c) (this.craft.covers ??= []).push({ device: b.device, ...c });
      await b.downTo(0);
    });
  }

  /** Text over pictures, on the page that is open now. */
  async over(b: CloudBrowser) { await this.part(async () => { const over = await faintOverPictures(b); if (over) this.craft.over = over; }); }

  /** The home page alone, opened again, and what only its server can say. `others`: the site isn't the team's own, or someone is signed in, so nothing on it is pressed and no made-up address is asked for. */
  async finish(b: CloudBrowser, url: string, reach: Reach, others: boolean): Promise<Craft> {
    const { craft } = this, home = craft.desktop[0];
    this.on = false;
    await Promise.race([Promise.all(this.sizes), wait(3000)]);
    if (!home) return craft;
    // Its server answers while the browser works.
    const ask = (work: () => Promise<void>) => this.part(work, false), server = Promise.all([
      ...(others ? [] : [ask(async () => {
        const r = await fetchText(new URL(MISSING, home.url).href, text.agents.desktop, reach);
        if (!r?.status) return;
        craft.missing = { status: r.status, home: r.status < 400 || tags(r.text, "a").some((t) => { const to = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(t)?.[1]; return to !== undefined && URL.canParse(to, r.url) && sameSite(new URL(to, r.url).href, r.url); }) };
      })]),
      ask(async () => {
        // A page's own scripts add more files to its head later, and those hold nothing up. Only what the server sent counts.
        const head = headOf((await fetchText(home.url, text.agents.desktop, reach))?.text ?? "");
        if (head) home.blocking = tags(head, "script").filter((t) => /\bsrc\s*=/i.test(t) && !/\b(async|defer|nomodule)\b|type\s*=\s*["']?module/i.test(t)).length + tags(head, "link").filter((t) => /\brel\s*=\s*["']?stylesheet/i.test(t) && !/media\s*=\s*["']?print/i.test(t)).length;
      }),
      ask(async () => {
        const named: NonNullable<Craft["named"]> = [], look = async (what: "share" | "icon", at: string) => { if (URL.canParse(at, home.url) && /^https?:$/.test(new URL(at, home.url).protocol)) { const to = new URL(at, home.url).href, status = await linkStatus(to, text.agents.desktop, reach); if (status > 0) named.push({ what, url: to, status }); } };
        await Promise.all([home.shareImage ? look("share", home.shareImage) : null, look("icon", home.iconUrl || "/favicon.ico")]);
        craft.named = named;
      }),
      ask(async () => {
        const at = new URL(home.url);
        if (at.protocol !== "https:" || at.port) return;
        // "www" and the bare name, and the address without a lock. Only for a site that stands on its own name: shop.example.com has no "www" of its own.
        const twin = at.hostname.startsWith("www.") ? at.hostname.slice(4) : at.hostname.split(".").length === 2 ? `www.${at.hostname}` : null, ways: NonNullable<Craft["ways"]> = [];
        for (const typed of [`http://${at.hostname}/`, ...(twin ? [`https://${twin}/`] : [])]) {
          const r = await fetchText(typed, text.agents.desktop, reach, 100_000);
          // A server that turns climbOS away, or an answer nobody waited for twice, isn't proof that people can't get in.
          if (r && [401, 403, 429].includes(r.status)) continue;
          if (!r && (await fetchText(typed, text.agents.desktop, reach, 100_000))) continue;
          ways.push({ typed: typed.replace(/\/$/, ""), opens: !!r && r.status < 400, same: !!r && new URL(r.url).protocol === "https:" && new URL(r.url).hostname === at.hostname });
        }
        craft.ways = ways;
      }),
      ask(async () => { const at = new URL(home.url); if (at.protocol === "https:") { const days = await certificateDays(at.hostname, Number(at.port || 443), reach); if (days !== null) craft.certificate = days; } }),
    ]);
    server.catch(() => {});
    await this.part(async () => { await b.open(url); await this.covers(b); });
    await this.part(async () => {
      const widths: NonNullable<Craft["widths"]> = [];
      try { for (const [width, height] of [[768, 1024], [1024, 768]] as const) { await b.resize(width, height); const w = fits(await b.run<{ over: number; spot: Spot | null }>(craftScripts.wide)); if (w) widths.push({ width, ...w }); } } finally { await b.resize(1280, 800); }
      if (widths.length) craft.widths = widths;
    });
    await this.over(b);
    await this.part(async () => {
      const light = await b.run<number>(craftScripts.light), before = await b.measure<Measured>();
      try {
        await b.tab.emulateMedia({ colorScheme: "dark" }); await wait(400);
        const dark = await b.run<number>(craftScripts.light), after = await b.measure<Measured>();
        if (light !== null && dark !== null && before && after && light - dark > 0.3) craft.dark = { light: before.lowContrast, faint: after.lowContrast, of: after.textChecked, examples: after.contrastExamples };
      } finally { await b.tab.emulateMedia({ colorScheme: null }); }
    });
    await this.part(async () => {
      try { await b.tab.emulateMedia({ reducedMotion: "reduce" }); await b.open(url); const m = fits(await b.run<{ n: number; names: string[] }>(craftScripts.moving)); if (m) craft.still = m; } finally { await b.tab.emulateMedia({ reducedMotion: null }); }
    });
    if (!others) await this.part(async () => { const p = await pressed(b); if (p.tried) craft.pressed = p; });
    await server;
    // A page may write its way back with a script, so one that seems to have none is opened before anyone says so.
    if (craft.missing && !craft.missing.home) await this.part(async () => { await b.open(new URL(MISSING, home.url).href); if (await b.run<boolean>("return Array.from(document.querySelectorAll('a[href]')).some(a => a.hostname === location.hostname && !a.getAttribute('href').startsWith('#'))")) craft.missing!.home = true; });
    return craft;
  }
}

/** The small faults of an email's own part of the page, on the page a browser shows now. */
export const partCraft = (b: CloudBrowser, parts: string) => b.run<CraftPage>(craftScripts.page, { ...craftWords, year: new Date().getFullYear(), phone: b.device === "phone", parts });

/** Presses links without an address, one after another. Nothing that could change something on the site leaves meanwhile, and a link that tries to isn't a dead one. */
async function pressed(b: CloudBrowser): Promise<NonNullable<Craft["pressed"]>> {
  const out: NonNullable<Craft["pressed"]> = { tried: 0, dead: [] }; let stopped = 0;
  const hold = async (r: Route) => { if (["GET", "HEAD", "OPTIONS"].includes(r.request().method())) return await r.fallback(); stopped++; await r.abort("blockedbyclient"); };
  await b.tab.route("**/*", hold);
  try {
    for (let n = 0; n < 10; n++) {
      const before = stopped, one = fits(await b.run<{ dead: Spot | null }>(craftScripts.press, { first: n === 0 }));
      if (!one) break;
      out.tried++;
      if (one.dead && stopped === before) out.dead.push(one.dead);
    }
  } finally { await b.tab.unroute("**/*", hold); }
  return out;
}

async function certificateDays(host: string, port: number, reach: Reach): Promise<number | null> {
  const to = portAllowed(port) ? (await resolve(host, reach))[0] : undefined;
  if (!to) return null;
  return await new Promise((done) => {
    const s = tls.connect({ host: to.address, port, servername: host, timeout: 8000 }, () => { const until = Date.parse(s.getPeerCertificate().valid_to); s.destroy(); done(Number.isNaN(until) ? null : Math.floor((until - Date.now()) / 86_400_000)); });
    s.on("timeout", () => { s.destroy(); done(null); }).on("error", () => done(null));
  });
}

const line = Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
/** How light a color is, 0 to 1. */
export const lum = (r: number, g: number, b: number) => 0.2126 * line[r]! + 0.7152 * line[g]! + 0.0722 * line[b]!;
/**
 * Text over a picture has no colour behind it to read off. So the letters are taken away, the screen is photographed, and each text's own colour is held against what was behind it.
 * A text is called faint when most of what lies behind it is too close to its colour.
 */
async function faintOverPictures(b: CloudBrowser): Promise<Craft["over"] | null> {
  const faint: Spot[] = [], once = new Set<string>(); let looked = 0;
  for (let screen = 0; screen < 4; screen++) {
    await b.run("scrollTo({ top: innerHeight * n, behavior: 'instant' }); return true;", { n: screen }); await wait(250);
    if (screen && (await b.run<number>("return Math.round(scrollY / innerHeight * 10) / 10;") ?? 0) <= screen - 1) break;
    const texts = fits(await b.run<Over[]>(craftScripts.texts))?.slice(0, TEXTS);
    if (!texts?.length) continue;
    let png: Buffer;
    try { await b.run(craftScripts.letters, { hide: true }); await wait(60); png = await b.tab.screenshot({ scale: "css", type: "png", timeout: 8000 }); } finally { await b.run(craftScripts.letters, { hide: false }); }
    const { data, info } = await sharp(png).flatten({ background: "#fff" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    for (const t of texts) {
      if (once.has(t.selector + t.say)) continue;
      once.add(t.selector + t.say);
      let near = 0, all = 0;
      const top = Math.max(0, Math.round(t.y)), start = Math.max(0, Math.round(t.x)), bottom = Math.min(info.height, t.y + t.h), end = Math.min(info.width, t.x + t.w);
      // Every second row and third point of a usual text, and fewer of one that fills the screen.
      const step = Math.max(1, Math.ceil(Math.sqrt(((bottom - top) * (end - start)) / 6 / POINTS)) || 1);
      for (let y = top; y < bottom; y += 2 * step) for (let x = start; x < end; x += 3 * step) {
        const n = (y * info.width + x) * info.channels, behind = [data[n]!, data[n + 1]!, data[n + 2]!] as const, ink = t.c.map((c, k) => Math.round(c * t.a + behind[k]! * (1 - t.a))) as [number, number, number];
        const one = lum(...ink), two = lum(...behind); all++;
        if ((Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05) < (t.large ? 3 : 4.5) - 0.1) near++;
      }
      if (!all) continue;
      looked++;
      if (near / all > 0.5 && faint.length < 30) faint.push({ say: t.say, selector: t.selector, snippet: t.snippet });
    }
  }
  await b.downTo(0);
  return looked ? { looked, faint } : null;
}
