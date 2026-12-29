// Tests on a saved copy of a website: the copy comes from the cloud once, is looked at like a website, and then visited. The website itself is never asked for anything.
import { accessOf, checksOfCopy, craftChecks, cutUnits, extraChecks, judge, type Auditor, type Check, type Device, type Measured, trustSigns, USUAL_PAGES } from "@climbos/engine";
import { copyScene, readCopy, type SavedCopy, type Scene } from "@climbos/scenes";
import type { Browser as Engine } from "playwright";
import { CannotOpen, CloudBrowser } from "./browser.ts";
import { CraftGather } from "./craft.ts";
import { Gather } from "./extra.ts";
import type { Proxy } from "./net.ts";
import { heaviness } from "./room.ts";
import { siteNames } from "./site-names.ts";

/** What a page past the usual few keeps of its words, and how many pages are looked at on a phone too, as in every audit. */
const TEXT_PAST_USUAL = 3000, PHONE_PAGES = 10;
/** A copy asks nothing of the network, so its browser needs no proxy. */
export const sealed: Proxy = { url: "", refused: new Set(), check: async () => {}, page: async () => { throw new Error("A saved copy opens no page of a website."); }, close: async () => {} };
const LOST = "The saved copy of this website was deleted. Save the website again, then start a new test.";

export type Copied = ((device: Device) => Scene) & { copy: SavedCopy; /** The pixels of its heaviest page, which is all one visitor holds at a time. */ heavy: number };
/** Fetches the copy a test names. `at` is where it can be read, or null when it is gone. */
export async function copied(at: string | null, signal: AbortSignal): Promise<Copied> {
  const answer = at ? await fetch(at, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) }) : null;
  if (!answer?.ok) throw new CannotOpen(LOST);
  const copy = readCopy(new Uint8Array(await answer.arrayBuffer())), scenes = { desktop: copyScene(copy, "desktop"), phone: copyScene(copy, "phone") };
  const heavy = Math.max(...Object.values(scenes).flatMap(({ files }) => copy.pages.map((_, n) => { const html = new TextDecoder().decode(files.get(`/p/${n}`)!.bytes); return heaviness({ files: new Map([...files].filter(([path]) => path.startsWith("/f/") && html.includes(path))) }); })));
  return Object.assign((device: Device) => scenes[device], { copy, heavy });
}

/** Looks at the pages of a copy as at those of a website, and keeps the checks a copy can answer. */
export const copyAuditor = (engine: Engine, scenes: Copied): Auditor => async (setup, progress, signal) => {
  const open = (device: Device) => CloudBrowser.open(engine, device, "none", sealed, signal, null, "en-US", scenes(device)), desktop = await open("desktop"), phone = await open("phone").catch(async (e: unknown) => { await desktop.close().catch(() => {}); throw e; });
  /** Everything measured says which page it was on. Those are the website's own addresses for whoever reads the report. */
  const known = scenes("desktop").copy!, told = siteNames(scenes.copy, known);
  try {
    progress("Opening the saved copy");
    const first = known.to(setup.url) ? setup.url : scenes.copy.url, urls = [first, ...scenes.copy.pages.map((p) => p.urls[0]!).filter((u) => known.to(u) !== known.to(first))];
    const wide: Measured[] = [], narrow: Measured[] = [], pages: { url: string; title: string; text: string; loadSeconds: number }[] = [], more = new Gather(), small = new CraftGather(signal);
    let homeDesktop: Uint8Array | undefined, homePhone: Uint8Array | undefined, zoom = 0;
    for (const [n, url] of urls.entries()) {
      signal.throwIfAborted();
      if (n) progress(`Looking at saved page ${n + 1} of ${urls.length}`);
      await desktop.open(url);
      const m = await desktop.measure<Measured>();
      homeDesktop ??= (await desktop.picture()).jpeg;
      if (!m) { if (!n) throw new CannotOpen("The saved copy couldn’t be read."); continue; }
      const { url: at, title } = await desktop.state(), text = await desktop.text(), kept = { url: at, title, text: n < USUAL_PAGES ? text : cutUnits(text, TEXT_PAST_USUAL), loadSeconds: 0 };
      wide.push(m); pages.push(kept);
      await more.page(desktop); await small.page(desktop);
      if (!n) { await small.over(desktop); await desktop.resize(320, 256); zoom = Math.max(0, Math.round((await desktop.run<number>("return Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0) - innerWidth;")) ?? 0)); await desktop.resize(1280, 800); }
      if (n >= PHONE_PAGES) continue;
      await phone.open(url);
      const p = await phone.measure<Measured>(), words = await phone.text();
      homePhone ??= (await phone.picture()).jpeg;
      if (p) narrow.push(p);
      if (words.length > kept.text.length * 1.5) kept.text = words;
      await small.page(phone);
    }
    const rules = [...more.rules.values()], extra = { ...more.extra, zoom, ...(more.looked ? { rules, rulesPassed: more.passed } : {}) }, trust = trustSigns(extra.facts);
    // Small faults are shown beside the rest and never graded, so one odd page doesn't end the whole test.
    let faults: Check[] = [];
    try { faults = craftChecks(small.craft); } catch (e) { console.error("craft", e instanceof Error ? e.message : e); }
    const { checks, leftOut } = checksOfCopy([...judge(wide, narrow, { tested: 0, broken: [], unclear: 0 }, []), ...extraChecks(extra), ...faults]);
    return { audit: { pages, ...told({ checks, ...(extra.rules ? { access: accessOf(extra) } : {}), ...(trust ? { trust } : {}) }), ...(extra.rules ? {} : { accessMissed: true }), ...(leftOut ? { leftOut } : {}) }, homeDesktop: homeDesktop!, homePhone: homePhone ?? homeDesktop! };
  } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
};
