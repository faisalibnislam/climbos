// Measures the site itself, without Claude: the home page on desktop and phone, and a few pages linked from its menu.
import { extraChecks, judge, judgeLinks, linksToCheck, pagesToVisit, text, trustSigns, type Auditor, type Link, type Measured } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import { CannotOpen, CloudBrowser } from "./browser.ts";
import { Gather } from "./extra.ts";
import { linkStatus, type Proxy, type Reach } from "./net.ts";

export const auditor = (engine: Engine, proxy: Proxy, reach: Reach = {}, signIn: string | null = null, maxPages = 5, speedKey = process.env.CRUX_KEY): Auditor => async (url, progress, signal) => {
  const desktop = await CloudBrowser.open(engine, "desktop", "none", proxy, signal, signIn), phone = await CloudBrowser.open(engine, "phone", "none", proxy, signal, signIn);
  try {
    progress("Opening the home page");
    const seconds = await desktop.open(url);
    if (desktop.status >= 400) throw new CannotOpen(desktop.status === 403 || desktop.status === 429 ? `The server refused the visit (error ${desktop.status}). It may block automated browsers.` : `The server answered with error ${desktop.status}.`);
    const homeDesktop = (await desktop.picture()).jpeg, home = await desktop.measure<Measured>();
    if (!home) throw new CannotOpen("The page couldn’t be read.");
    const links = await desktop.links<Link>(), measured = [home], onPhone: Measured[] = [], pages = [{ url: home.url, title: home.title, text: await desktop.text(), loadSeconds: seconds }];
    const more = new Gather();
    await more.page(desktop);
    const look = async (address: string) => { await phone.open(address); const m = await phone.measure<Measured>(); if (m) onPhone.push(m); };
    await look(url);
    const homePhone = (await phone.picture()).jpeg;
    for (const next of pagesToVisit(links, home.url, maxPages - 1)) {
      signal.throwIfAborted();
      const path = new URL(next).pathname;
      progress(`Checking ${path}`);
      try {
        const loadSeconds = await desktop.open(next), m = desktop.status < 400 ? await desktop.measure<Measured>() : null;
        if (!m) continue;
        measured.push(m);
        pages.push({ url: m.url, title: m.title, text: await desktop.text(), loadSeconds });
        links.push(...(await desktop.links<Link>()));
        await more.page(desktop);
        await look(next);
      } catch (e) { signal.throwIfAborted(); if (!(e instanceof CannotOpen)) throw e; }
    }
    progress("Testing links");
    const waiting = linksToCheck(links), answers: { url: string; status: number }[] = [];
    await Promise.all(Array.from({ length: 6 }, async () => { for (let l = waiting.shift(); l && !signal.aborted; l = waiting.shift()) answers.push({ url: l, status: await linkStatus(l, text.agents.desktop, reach) }); }));
    signal.throwIfAborted();
    const errors = [...new Set([...desktop.errors, ...phone.errors])].sort();
    progress("Checking forms, cookies and the keyboard");
    const extra = await more.finish({ url, desktop, engine, proxy, reach, signal, signedIn: signIn !== null, speedKey }), trust = trustSigns(extra.facts);
    return { audit: { pages, checks: [...judge(measured, onPhone, judgeLinks(answers), errors), ...extraChecks(extra)], ...(trust ? { trust } : {}) }, homeDesktop, homePhone };
  } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
};
