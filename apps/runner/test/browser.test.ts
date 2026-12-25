import { differs, OWN_POST, type Need, type Subject } from "@climbos/engine";
import { feedScene, SCENE_URL } from "@climbos/scenes";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { auditor } from "../src/audit.ts";
import { CloudBrowser, launch } from "../src/browser.ts";
import { isPublic, linkStatus, startProxy, type Proxy } from "../src/net.ts";
import { server, site } from "./site.ts";

let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
beforeAll(async () => { web = await server(site); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
async function visit<T>(work: (b: CloudBrowser) => Promise<T>, o: { need?: Need; device?: "desktop" | "phone"; path?: string } = {}) {
  const b = await CloudBrowser.open(engine, o.device ?? "desktop", o.need ?? "none", proxy);
  try { await b.open(web.base + (o.path ?? "/")); return await work(b); } finally { await b.close(); }
}
const click = async (b: CloudBrowser, x: number, y: number) => { const t = Date.now(); await b.click({ x, y }); await b.settle(t); };

describe("network", () => {
  test("knows public addresses", () => {
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) expect([a, isPublic(a)]).toEqual([a, true]);
    for (const a of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fdaa::3", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "not an address"]) expect([a, isPublic(a)]).toEqual([a, false]);
  });
  // Phone hotspots and other networks without IPv4 hand out addresses that carry the real one inside (NAT64). What is inside decides.
  test("looks inside a translated address", () => {
    for (const a of ["64:ff9b::4c4c:1515", "64:ff9b::8.8.8.8", "64:ff9b:0:0:0:0:808:808", "64:FF9B::101:101"]) expect([a, isPublic(a)]).toEqual([a, true]);
    for (const a of ["64:ff9b::7f00:1", "64:ff9b::a01:203", "64:ff9b::192.168.1.1", "64:ff9b::ac14:1", "64:ff9b::a9fe:a9fe", "64:ff9b::6440:1", "64:ff9b::e000:1", "64:ff9b::", "64:ff9b::1", "64:ff9b::808", "64:ff9b::808:808%en0", "64:ff9b:1::808:808", "64:ff9b::1:808:808"]) expect([a, isPublic(a)]).toEqual([a, false]);
  });
  test("refuses this computer", async () => {
    const strict = await startProxy(), safe = await launch(strict), before = web.requests.length;
    try {
      for (const url of [web.base, web.base.replace("127.0.0.1", "localhost"), web.base.replace("127.0.0.1", "0x7f000001")]) {
        const b = await CloudBrowser.open(safe, "desktop", "none", strict);
        await expect(b.open(url)).rejects.toThrow("private network");
        await b.close();
      }
      expect(await linkStatus(`${web.base}/pricing`, "x")).toBe(0);
      expect(web.requests.slice(before).map((r) => ({ path: r.path, proxied: r.headers["proxy-connection"], via: r.headers["user-agent"] }))).toEqual([]);
    } finally { await safe.close(); await strict.close(); }
  });
});

describe("acting", () => {
  test("sees whether a click did anything", () => visit(async (b) => {
    const first = await b.picture();
    await click(b, 80, 195);
    expect(differs(await b.picture(), first)).toBe(false);
    await click(b, 80, 255);
    expect(differs(await b.picture(), first)).toBe(true);
  }));
  test("hover menus, lists and scrolling", () => visit(async (b) => {
    const first = await b.picture();
    await b.hover({ x: 460, y: 25 });
    expect(differs(await b.picture(), first)).toBe(true);
    expect(await b.options({ x: 80, y: 635 })).toEqual(["Small", "Large"]);
    expect(await b.choose("large", { x: 80, y: 635 })).toBe(true);
    expect(await b.choose("Huge", { x: 80, y: 635 })).toBe(false);
    await b.scroll(0.85);
    expect((await b.state()).y).toBe(680);
  }));
  test("moves between pages and back", () => visit(async (b) => {
    expect(await b.back()).toBe(false);
    expect((await b.state()).title).toBe("Tidy Pots");
    await click(b, 80, 35);
    expect((await b.state()).title).toBe("Pricing");
    expect(await b.back()).toBe(true);
    await b.settle(Date.now());
    expect((await b.state()).title).toBe("Tidy Pots");
    await click(b, 80, 695); // a link that asks for a new tab
    expect((await b.state()).title).toBe("Pricing");
  }));
  test("closes messages", () => visit(async (b) => { await click(b, 80, 735); expect(b.takeEvents().dialog).toBe("Hello there"); }));
  test("searching is allowed", () => visit(async (b) => {
    await b.click({ x: 100, y: 495 });
    expect(await b.type("clay pots")).toBe(true);
    const t = Date.now();
    await b.press("enter");
    await b.settle(t);
    expect((await b.state()).url).toContain("/search?q=clay");
  }));
  test("tabs to links", () => visit(async (b) => { const t = Date.now(); await b.press("tab"); await b.press("enter"); await b.settle(t); expect((await b.state()).title).toBe("Pricing"); }));
  test("zooms for poor sight", () => visit(async (b) => {
    expect((await b.state()).view).toBe(533);
    await click(b, 80 * 1.5, 35 * 1.5);
    expect((await b.state()).title).toBe("Pricing");
  }, { need: "lowVision" }));
  test("draws pictures at the right size", async () => {
    const sharp = (await import("sharp")).default;
    for (const [device, need, width, height] of [["desktop", "none", 1280, 800], ["phone", "none", 585, 1266], ["desktop", "colorBlind", 1280, 800], ["phone", "lowVision", 585, 1266]] as const) {
      await visit(async (b) => { const m = await sharp((await b.picture()).jpeg).metadata(); expect([m.width, m.height]).toEqual([width, height]); }, { device, need });
    }
  });
});

test("a change too small for the picture still leaves its mark, and a clock doesn't", async () => {
  // Scenes run no scripts, so what a shop's own script would do is done from outside.
  const html = `<!doctype html><title>Shop</title><p>Basket <b id="n">0</b></p><button id="heart">Save</button><details id="more"><summary>More</summary>Words</details><p id="t">12:00:01</p>`;
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", { html, files: new Map() } as never);
  try {
    await b.open(SCENE_URL);
    const mark = async (change = "") => { await b.run(`${change}; return true;`); return (await b.state()).mark; }, by = (id: string) => `document.getElementById('${id}')`, first = await mark();
    expect(first).toBeTruthy();
    expect(await mark(`${by("t")}.textContent = '12:00:02'`)).toBe(first);
    const seen = [first, await mark(`${by("n")}.textContent = '1'`), await mark(`${by("heart")}.className = 'on'`), await mark(`${by("more")}.open = true`)];
    expect(new Set(seen).size).toBe(4);
  } finally { await b.close(); }
});

test("knows whether the tested post has been on the screen", async () => {
  const post: Subject = { type: "socialPost", title: "Larkfield", text: "Fresh bread every morning.", files: [], fields: { name: "Larkfield", feed: "short", seed: "one" } };
  for (const device of ["desktop", "phone"] as const) {
    const b = await CloudBrowser.open(engine, device, "none", proxy, undefined, null, "en-US", feedScene(post, [], device));
    try {
      await b.open(SCENE_URL);
      const box = await b.run<{ top: number; height: number }>("const { top, height } = document.querySelector(part).getBoundingClientRect(); return { top, height };", { part: OWN_POST }), first = await b.sees(OWN_POST);
      const view = (await b.state()).view, enough = Math.min(40, box!.height);
      expect([device, first]).toEqual([device, view - box!.top >= enough]);
      // A sliver at the edge isn't having seen it.
      const showing = async (px: number) => { await b.run("const e = document.querySelector(part); e.style.position = 'fixed'; e.style.top = (innerHeight - px) + 'px'; return true;", { part: OWN_POST, px }); return await b.sees(OWN_POST); };
      expect([await showing(39), await showing(41)]).toEqual([false, true]);
      await b.run("const e = document.querySelector(part); e.style.position = ''; e.style.top = ''; return true;", { part: OWN_POST });
      let seen = first;
      for (let n = 0; n < 12 && !seen; n++) { await b.scroll(0.85); seen = await b.sees(OWN_POST); }
      expect(seen).toBe(true);
      for (let n = 0; n < 12; n++) await b.scroll(0.85);
      expect(await b.sees(OWN_POST)).toBe(false);
      expect(await b.sees("article.nothing")).toBe(false);
    } finally { await b.close(); }
  }
});

describe("guard", () => {
  const typed = async (b: CloudBrowser) => { await b.click({ x: 100, y: 195 }); await new Promise((r) => setTimeout(r, 250)); expect(await b.type("sam.reed@example.com")).toBe(true); };
  test("never submits, pays or leaks", async () => {
    await visit(async (b) => {
      await typed(b);
      await click(b, 80, 255);
      expect(b.takeEvents().stopped).toBe("Send message");
      await click(b, 80, 375);
      expect(b.takeEvents().stopped).toBe("Send message");
      await click(b, 80, 315); // a script that posts the address
      await click(b, 80, 435); // a script that puts it in a link
      expect(b.takeEvents().stopped).toBe("Submit");
      expect((await b.state()).title).toBe("Contact");
    }, { path: "/contact" });
    await visit(async (b) => { await click(b, 80, 195); expect(b.takeEvents().stopped).toBe("Place order"); }, { path: "/pricing" });
    for (const path of ["/submitted", "/leak", "/paid"]) expect(web.to(path)).toEqual([]);
  });
  test("remembers what was typed on the next page", () => visit(async (b) => {
    await typed(b);
    await click(b, 80, 35);
    expect((await b.state()).title).toBe("Pricing");
    await (b as unknown as { tab: { evaluate(f: string): Promise<unknown> } }).tab.evaluate("fetch('/leak?again=sam.reed@example.com').catch(() => {})");
    expect(web.to("/leak")).toEqual([]);
  }, { path: "/contact" }));
  test("pages can't find it", () => visit(async (b) => { await click(b, 80, 495); expect(await b.text()).toContain("undefinedfalse"); }, { path: "/contact" }));
});

test("checks a site", async () => {
  const steps: string[] = [], { audit, homePhone } = await auditor(engine, proxy, { allowPrivate: true })(web.base, (t) => steps.push(t), new AbortController().signal);
  expect(audit.pages.map((p) => p.title)).toEqual(["Tidy Pots", "Pricing", "Contact"]);
  const result = Object.fromEntries(audit.checks.map((c) => [c.id, c.result]));
  expect(result).toMatchObject({ contrast: "fail", alt: "fail", lang: "pass", broken: "warning", title: "pass", description: "warning", viewport: "pass", https: "fail" });
  expect(audit.checks.find((c) => c.id === "broken")!.examples).toEqual([`404: ${web.base}/missing`]);
  expect(result.fcp).not.toBe("notChecked");
  // The elements behind a failed check, with a selector to find them by.
  const alt = audit.checks.find((c) => c.id === "alt")!;
  expect(alt.places?.length).toBeGreaterThan(0);
  expect(alt.places![0]).toMatchObject({ page: expect.stringContaining(web.base), selector: expect.stringMatching(/img/), snippet: expect.stringMatching(/^<img/) });
  // Speed for every page, on desktop and phone; Safari's engine may leave layout shift out, never makes it up.
  expect(audit.speed?.filter((s) => s.device === "desktop").length).toBe(audit.pages.length);
  expect(audit.speed?.some((s) => s.device === "phone")).toBe(true);
  for (const s of audit.speed ?? []) expect(s.cls === null || s.cls >= 0).toBe(true);
  expect(homePhone.length).toBeGreaterThan(1000);
  expect(steps.at(-1)).toBe("Checking forms, cookies and the keyboard");
  const longer = await auditor(engine, proxy, { allowPrivate: true }, null, 8)(web.base, () => {}, new AbortController().signal);
  expect(longer.audit.pages.length).toBeGreaterThanOrEqual(audit.pages.length);
  expect(longer.audit.pages.every((p) => p.url.startsWith(web.base))).toBe(true);
  await expect(auditor(engine, proxy, { allowPrivate: true })(`${web.base}/missing`, () => {}, new AbortController().signal)).rejects.toThrow("error 404");
});
