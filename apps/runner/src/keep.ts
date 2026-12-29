// Saves a copy of a website on somebody's own Mac: up to 25 of its pages as they look on a computer and on a phone, opened one after another with a pause between them, in a browser without anybody's sign-ins.
// It presses nothing but the no of a cookie notice. When the website asks for proof of a person it stops there: it solves nothing, waits nothing out and pretends nothing.
import { randomBytes } from "node:crypto";
import { cutUnits, extraScripts, imageScale, LEAST_COPIED, MOST_COPIED, MOST_COPY_BYTES, MOST_WANTED, nextToCopy, pageFinder, robotsRules, sameSite, text, USUAL_PAGES, webAddress, type Device, type Link } from "@climbos/engine";
import { NOTHING, packCopy, pictureSize, type SavedCopy, type SavedFile } from "@climbos/scenes";
import type { Browser as Engine } from "playwright";
import sharp from "sharp";
import { challenged, CloudBrowser } from "./browser.ts";
import { CAPTURE, CSS_PLACES, MARK_MOVING } from "./keep-page.ts";
import { robotCheck } from "./live.ts";
import { fetchText, type Proxy, type Reach } from "./net.ts";

/** Between two pages, in milliseconds. */
const PAUSE = 2000;
/** The largest file of a website that is kept while its copy is made, all of them together, and the longest page. */
const MOST_FILE = 20_000_000, MOST_HELD = 400_000_000, MOST_HTML = 6_000_000;
/** A page may take this long to give itself back. */
const LONGEST = 30_000;
type Got = { mime: string; bytes: Buffer; /** Where it really came from, for the addresses inside it. */ base: string };
type Need = { w: number; h: number; may: boolean };
type Caught = { html: string; needs: Record<string, Need>; sheets: Record<string, string>; inline: Record<string, string>; closed: number };
type Page = { urls: string[]; title: string; html: Record<Device, string>; picture: string };
/** A saved page as the person is shown it. `picture` is a small JPEG in base64. */
export type KeptPage = { n: number; url: string; title: string; picture: string };
export type KeepState = {
  stage: "saving" | "ready" | "failed" | "stopped"; /** The path of the page that is open now. */ now: string | null; done: number; most: number;
  /** About how many seconds are left. Null until one page is there to go by. */ left: number | null;
  pages: KeptPage[]; /** The website asked for proof of a person, so climbOS stopped there. */ asked: boolean; /** Addresses the person wanted that didn't open. */ missed: string[]; problem: string | null;
};
/** The website asked for proof of a person, or refused a page. */
class Asked extends Error {}
/** The same on both sides of the page, so an address inside a style is read the same way everywhere. */
const cssPlaces = new Function(`return ${CSS_PLACES}`)() as (css: string, base: string, place: (url: string) => string) => string;

export class Keeper {
  private stop = new AbortController();
  private pages: Page[] = [];
  private files = new Map<string, Got>();
  private needs = new Map<string, Need>();
  private held = 0;
  private reading = new Set<Promise<unknown>>();
  private readonly mark = randomBytes(9).toString("hex");
  private now: string | null = null;
  private stage: KeepState["stage"] = "saving";
  private asked = false; private problem: string | null = null; private missed: string[] = []; private began = Date.now(); private most = MOST_COPIED;
  private shots = 0;
  readonly at = new Date();
  readonly done: Promise<void>;
  constructor(readonly url: string, wanted: string[], private o: { engine: () => Promise<Engine>; proxy: Proxy; reach?: Reach; pause?: number }) {
    this.done = this.run(wanted.slice(0, MOST_WANTED)).catch((e: unknown) => { this.stage = this.stop.signal.aborted ? "stopped" : "failed"; this.problem = this.stop.signal.aborted ? null : said(e, this.url); }).finally(() => { this.now = null; });
  }
  /** `have` is how many pages the one who asks has already, so their pictures aren't sent again. */
  state(have = 0): KeepState {
    const n = this.pages.length, each = n ? (Date.now() - this.began) / n / 1000 : null;
    return { stage: this.stage, now: this.now, done: n, most: this.most, left: this.stage === "saving" && each !== null ? Math.round(each * Math.max(0, this.most - n)) : null, pages: this.pages.slice(have).map((p, i) => ({ n: have + i, url: p.urls[0]!, title: p.title, picture: p.picture })), asked: this.asked, missed: this.missed, problem: this.problem };
  }
  end() { this.stop.abort(); this.pages = []; this.files.clear(); }

  private async run(wanted: string[]) {
    const { signal } = this.stop, { proxy, reach = {} } = this.o, engine = await this.o.engine();
    const desktop = await CloudBrowser.open(engine, "desktop", "none", proxy, signal), phone = await CloudBrowser.open(engine, "phone", "none", proxy, signal).catch(async (e: unknown) => { await desktop.close().catch(() => {}); throw e; });
    try {
      for (const b of [desktop, phone]) this.listen(b);
      const links: Link[] = [], tried: string[] = [];
      const first = await this.page(desktop, phone, this.url, links);
      if (!first) throw new Error("The page couldn’t be saved.");
      tried.push(...first.urls);
      const home = first.urls[0]!, want = wanted.map((w) => webAddress(w)).filter((w): w is string => w !== null && sameSite(w, home));
      // As before any longer look at a website: past the usual few pages, only what its robots.txt leaves open. The addresses a person named are theirs to name.
      const rules = robotsRules(await fetchText(new URL("/robots.txt", home).href, text.agents.desktop, { ...reach, signal }, 500_000).catch(() => null));
      const next = () => { for (let w = want.shift(); w; w = want.shift()) if (pageFinder(tried.map((u) => [u]))(w) === null) return { url: w, theirs: true }; const url = rules.extra || this.pages.length < USUAL_PAGES ? nextToCopy(links, home, tried, this.pages.length < USUAL_PAGES ? undefined : rules.allowed) : null; return url ? { url, theirs: false } : null; };
      for (let tries = 0; this.pages.length < MOST_COPIED && tries < MOST_COPIED * 2 && this.held < MOST_HELD; tries++) {
        const to = next();
        if (!to) break;
        tried.push(to.url);
        // A page that doesn't open is passed over. Its links then lead to the note that it isn't in the copy.
        const got = await this.page(desktop, phone, to.url, links).catch((e: unknown) => { if (e instanceof Asked || signal.aborted) throw e; return null; });
        if (got) tried.push(...got.urls); else if (to.theirs) this.missed.push(to.url);
      }
      this.stage = "ready";
    } catch (e) {
      if (!(e instanceof Asked)) throw e;
      this.asked = true;
      const host = new URL(this.url).hostname.replace(/^www\./, ""), n = this.pages.length;
      if (n >= LEAST_COPIED) { this.stage = "ready"; return; }
      this.stage = "failed";
      this.problem = `${host} asked for proof of a person or turned climbOS away${n ? ` after ${n === 1 ? "one page" : `${n} pages`}` : ""}, so climbOS stopped there. A copy needs at least ${LEAST_COPIED} pages. Ask whoever runs the website to let climbOS in, then try again.`;
    } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
  }

  /** Keeps what the pages load, so that nothing is asked for a second time. */
  private listen(b: CloudBrowser) {
    b.tab.on("response", (r) => {
      const kind = r.request().resourceType(), url = r.request().url();
      if (r.request().isNavigationRequest() && r.frame() === b.tab.mainFrame() && challenged(r.headers())) this.asked = true;
      if (!["stylesheet", "image", "font"].includes(kind) || !r.ok() || this.files.has(url) || Number(r.headers()["content-length"] ?? 0) > MOST_FILE) return;
      const work = r.body().then((bytes) => {
        if (!bytes.length || bytes.length > MOST_FILE || this.held > MOST_HELD) return;
        this.held += bytes.length;
        // A redirect has the address the page asked for, and the one it ended at.
        for (let q: ReturnType<typeof r.request> | null = r.request(); q; q = q.redirectedFrom()) this.files.set(q.url().split("#")[0]!, { mime: (r.headers()["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(), bytes, base: r.url() });
      }).catch(() => {}).finally(() => this.reading.delete(work));
      this.reading.add(work);
    });
  }
  private pause = () => new Promise<void>((go, no) => { const { signal } = this.stop, t = setTimeout(go, this.o.pause ?? PAUSE); signal.addEventListener("abort", () => { clearTimeout(t); no(signal.reason as Error); }, { once: true }); });
  private opened = 0;
  /** Opens an address on both screens and keeps it. Null when it isn't a page of this website, or one that is there already. */
  private async page(desktop: CloudBrowser, phone: CloudBrowser, url: string, links: Link[]): Promise<Page | null> {
    const { signal } = this.stop, page: Page = { urls: [url], title: "", html: { desktop: "", phone: "" }, picture: "" };
    this.now = new URL(url).pathname;
    for (const b of [desktop, phone]) {
      signal.throwIfAborted();
      if (this.opened++) await this.pause();
      await b.open(url);
      const { url: at, title } = await b.state(), words = await b.text();
      if (this.asked || [401, 403, 429].includes(b.status) || robotCheck(`${title}\n${words}`, [])) throw new Asked();
      if (b.status >= 400) { if (!this.pages.length) throw new Error(`The server answered with error ${b.status}.`); return null; }
      if (this.pages.length && !sameSite(at, this.pages[0]!.urls[0]!)) return null;
      if (b === desktop) {
        const known = pageFinder(this.pages.map((p) => p.urls))(at);
        if (known !== null) { this.pages[known]!.urls.push(url); return null; }
        page.urls = [...new Set([at, url])]; page.title = cutUnits(title, 300);
      }
      const caught = await this.catch(b);
      page.html[b.device] = caught.html;
      const scale = imageScale(b.device);
      for (const [u, n] of Object.entries(caught.needs)) { const had = this.needs.get(u); this.needs.set(u, { w: Math.max(had?.w ?? 0, n.w * scale), h: Math.max(had?.h ?? 0, n.h * scale), may: n.may && (had?.may ?? true) }); }
      for (const [u, css] of Object.entries(caught.sheets)) if (!this.files.has(u.split("#")[0]!)) this.files.set(u.split("#")[0]!, { mime: "text/css", bytes: Buffer.from(css), base: u });
      for (const [u, data] of Object.entries(caught.inline)) { const m = /^data:([\w/+.-]+)?(?:;[\w=-]+)*?(;base64)?,([\s\S]*)$/.exec(data); if (m) this.files.set(u, { mime: m[1] ?? "", bytes: m[2] ? Buffer.from(m[3]!, "base64") : Buffer.from(decodeURIComponent(m[3]!)), base: url }); }
      if (b === desktop) { page.picture = (await sharp((await b.picture()).jpeg).resize({ width: 480 }).jpeg({ quality: 68 }).toBuffer()).toString("base64"); links.push(...await b.links<Link>()); }
    }
    this.pages.push(page);
    return page;
  }
  /** The page as it stands once everything on it has come. */
  private async catch(b: CloudBrowser): Promise<Caught> {
    const { tab } = b, late = <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, no) => { const t = setTimeout(() => no(new Error("The page took too long to save.")), LONGEST); void work.finally(() => clearTimeout(t)).catch(() => {}); })]);
    // The no of a cookie notice, as the checks of a website press it. Without one the notice is left out of the copy.
    if ((await b.run<{ reject: string }>(extraScripts.banner, { press: true }))?.reject) await b.settle(Date.now());
    // Down the page once, so that pictures and parts that wait for somebody to come by are there, and back to its top.
    await late(tab.evaluate(`(async () => { const quiet = (ms) => new Promise((go) => setTimeout(go, ms)); for (let n = 0; n < 40 && scrollY + innerHeight < document.documentElement.scrollHeight - 2; n++) { scrollBy({ top: innerHeight * 0.9, behavior: 'instant' }); await quiet(120); }
      const until = performance.now() + 5000; while (performance.now() < until && Array.from(document.images).some((i) => !i.complete)) await quiet(100); scrollTo({ top: 0, behavior: 'instant' }); await quiet(400); })()`)).catch(() => {});
    await b.settle(Date.now());
    const name = `data-climb-${this.mark}`, moving = await late(tab.evaluate(`(${MARK_MOVING})(${JSON.stringify(name)})`) as Promise<number>).catch(() => 0), from = this.shots;
    for (let n = 0; n < moving; n++) {
      const it = tab.locator(`[${name}="${n}"]`).first(), frame = await it.evaluate((e) => e.localName === "iframe", undefined, { timeout: 2000 }).catch(() => false);
      // Alone, without what lies over it, which the copy has by itself.
      const png = await it.screenshot({ type: "png", timeout: 5000, animations: "allow", ...(frame ? {} : { style: `*{visibility:hidden!important}[${name}="${n}"]{visibility:visible!important}` }) }).catch(() => null);
      if (png) this.files.set(`shot:${from + n}`, { mime: "image/png", bytes: png, base: "" });
      await it.evaluate((e, [k, v]) => e.setAttribute(k!, v!), [name, String(from + n)], { timeout: 2000 }).catch(() => {});
    }
    this.shots += moving;
    if (moving) await tab.evaluate("scrollTo({ top: 0, behavior: 'instant' })").catch(() => {});
    const caught = await late(tab.evaluate(`(${CAPTURE})(${JSON.stringify([this.mark, name, NOTHING])})`) as Promise<Caught>);
    if (typeof caught?.html !== "string" || caught.html.length > MOST_HTML) throw new Error("The page is too long to save.");
    await late(Promise.allSettled([...this.reading])).catch(() => {});
    return caught;
  }

  /** The copy as a file, without the pages the person left out. Pages that would take it past its size are left out from the end, and `cut` says how many. */
  async pack(without: readonly number[] = []): Promise<{ bytes: Uint8Array; pages: { url: string; title: string }[]; cut: number }> {
    const kept = this.pages.filter((_, n) => !without.includes(n));
    for (let most = kept.length; ; ) {
      const { copy, fits } = await this.put(kept.slice(0, most));
      if (fits >= most) return { bytes: packCopy(copy), pages: copy.pages.map((p) => ({ url: p.urls[0]!, title: p.title })), cut: kept.length - most };
      if (fits < 1) throw new Error("The first page alone is too large to be saved.");
      most = fits;
    }
  }
  private made = new Map<string, Promise<{ mime: string; bytes: Uint8Array; width: number } | null>>();
  /** A file of the website as the copy keeps it: a picture no larger than it is shown. Null for what isn't there, or is of no kind that a copy may hold. */
  private made_(url: string) { let m = this.made.get(url); if (!m) this.made.set(url, (m = smaller(this.files.get(url), this.needs.get(url)).catch(() => null))); return m; }
  private async put(pages: Page[]): Promise<{ copy: SavedCopy; fits: number }> {
    const find = pageFinder(pages.map((p) => p.urls)), gone = new Map<string, number>(), files: SavedFile[] = [], paths = new Map<string, { path: string; width: number } | null>(), spot = new RegExp(`climb-${this.mark}-([fil]):([^;"'\\s<>]*);`, "g");
    const read = (code: string) => { try { return decodeURIComponent(code); } catch { return ""; } };
    /** Keeps a file, and what a style in it asks for, before anything names it. */
    const keep = async (url: string, deep = 0): Promise<void> => {
      if (paths.has(url)) return;
      paths.set(url, null);
      const got = this.files.get(url), n = paths.size;
      if (got && /css/.test(got.mime)) {
        const css = got.bytes.toString("utf8"), inside: string[] = [];
        cssPlaces(css, got.base, (u) => { inside.push(u.split("#")[0]!); return ""; });
        if (deep < 5) for (const u of new Set(inside)) await keep(u, deep + 1);
        paths.set(url, { path: `/f/${n}.css`, width: 0 });
        files.push({ path: `/f/${n}.css`, mime: "text/css", bytes: Buffer.from(cssPlaces(css, got.base, place)) });
        return;
      }
      const m = await this.made_(url);
      if (!m) return;
      const path = `/f/${n}.${m.mime.split("/")[1]!.replace("svg+xml", "svg").replace("jpeg", "jpg")}`;
      paths.set(url, { path, width: m.width }); files.push({ path, mime: m.mime, bytes: m.bytes });
    };
    const place = (u: string) => { const [file, part] = u.split("#"), at = paths.get(file!); return at ? at.path + (part && /\.svg$/.test(at.path) ? `#${encodeURIComponent(decodeURIComponent(part))}` : "") : "data:,"; };
    const lead = (u: string) => {
      const n = find(u), part = /#(?!!?\/)(.+)$/.exec(u)?.[1];
      if (n !== null) return `${n ? `/p/${n}` : "/"}${part ? `#${part.replace(/["'<>\s]/g, encodeURIComponent)}` : ""}`;
      const bare = u.split("#")[0]!.slice(0, 2000);
      if (!gone.has(bare) && gone.size < 20_000) gone.set(bare, gone.size);
      return `/gone/${gone.get(bare) ?? 0}`;
    };
    let size = 0, fits = 0;
    for (const [n, p] of pages.entries()) {
      for (const device of ["desktop", "phone"] as const) {
        const raw = p.html[device];
        for (const [, kind, code] of raw.matchAll(spot)) if (kind !== "l") { const u = read(code!); await keep((kind === "i" ? u.slice(0, u.lastIndexOf("|")) : u).split("#")[0]!); }
        const html = raw.replace(spot, (_, kind: string, code: string) => {
          const u = read(code);
          if (kind === "l") return lead(u);
          if (u === "missing:") return "/f/none.png";
          if (kind === "f") return place(u);
          // Its size on the page stays what it was, however few pixels it has now.
          const cut = u.lastIndexOf("|"), at = paths.get(u.slice(0, cut).split("#")[0]!), wide = Number(u.slice(cut + 1));
          return !at ? "data:, 1x" : at.width && wide ? `${at.path} ${Number((at.width / wide).toFixed(5))}x` : `${at.path} 1x`;
        });
        files.push({ path: `/${device === "phone" ? "m" : "d"}/${n}`, mime: "text/html", bytes: Buffer.from(html) });
      }
      size = files.reduce((all, f) => all + f.bytes.length, 0);
      if (size > MOST_COPY_BYTES) break;
      fits = n + 1;
    }
    return { copy: { url: pages[0]?.urls[0] ?? this.url, at: this.at.toISOString(), pages: pages.map((p) => ({ urls: p.urls.slice(0, 50), title: p.title })), gone: [...gone.keys()], files }, fits };
  }
}

/** Why nothing could be saved, in words for the person. */
const said = (e: unknown, url: string) => { const why = (e as { why?: string }).why ?? (e instanceof Error && /^The /.test(e.message) ? e.message : "Something went wrong on this Mac. Try again."); return `climbOS couldn’t save ${new URL(url).hostname.replace(/^www\./, "")}. ${why}`; };

const FONTS: [string, string][] = [["wOF2", "font/woff2"], ["wOFF", "font/woff"], ["\0\x01\0\0", "font/ttf"], ["true", "font/ttf"], ["OTTO", "font/otf"]];
async function smaller(got: Got | undefined, need: Need | undefined): Promise<{ mime: string; bytes: Uint8Array; width: number } | null> {
  if (!got) return null;
  const { bytes } = got, font = FONTS.find(([head]) => bytes.subarray(0, 4).toString("latin1") === head);
  if (font) return { mime: font[1], bytes, width: 0 };
  if (/svg/.test(got.mime) || /^\s*(<\?xml[\s\S]{0,500}?)?(<!--[\s\S]{0,2000}?-->\s*)*(<!DOCTYPE svg[\s\S]{0,300}?>\s*)?<svg[\s>]/i.test(bytes.subarray(0, 4000).toString("utf8"))) return { mime: "image/svg+xml", bytes, width: 0 };
  const image = sharp(bytes, { limitInputPixels: 64_000_000, animated: false }), is = await image.metadata(), turned = (is.orientation ?? 1) >= 5, width = turned ? is.height! : is.width!, height = turned ? is.width! : is.height!, plain = pictureSize(bytes, "");
  const moves = (is.pages ?? 1) > 1 && bytes.length < 1_500_000, k = need?.may ? Math.max(need.w / width, need.h / height) : 1, want = Math.max(1, Math.ceil(width * Math.min(1, k)));
  if (plain && (moves || (want > width * 0.9 && bytes.length < 200_000))) return { mime: `image/${is.format}`, bytes, width };
  const out = await image.rotate().resize({ width: want, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  return plain && want > width * 0.9 && out.length >= bytes.length ? { mime: `image/${is.format}`, bytes, width } : { mime: "image/webp", bytes: out, width: want };
}
