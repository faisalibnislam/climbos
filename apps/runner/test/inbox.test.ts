// The inbox scene in a real WebKit: whatever an email's HTML and CSS do, the scene's own bar and buttons stay on top and
// clickable, the page never scrolls sideways, and nothing is asked of the network. The scenes package has no browser,
// so these live with the runner, which has Playwright WebKit.
import { readFile } from "node:fs/promises";
import type { Subject } from "@climbos/engine";
import { scene, SCENE_HOST, type Scene } from "@climbos/scenes";
import { webkit, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SCENE_HEADERS } from "../src/browser.ts";

type Email = NonNullable<Parameters<typeof scene>[3]>;
const SCENE = `https://${SCENE_HOST}`;
const subject = (title = "Our winter sale starts now"): Subject => ({ type: "newsletter", title, files: [], fields: {} });
const email = (html: string, over: Partial<Email> = {}): Email => ({
  subject: "Our winter sale starts now", preview: "", fromName: "Pinecone Outfitters", fromAddress: "hello@pinecone.example", replyTo: null, html, text: null, source: "html",
  parts: { html: true, text: false }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [], size: html.length, droppedInline: 0, htmlCut: false, ...over,
});

// Emails that try to cover or move the scene's own parts. The first ones are the security review's probes.
const cover = "top:0;left:0;width:100vw;height:100vh;z-index:2147483647;background:red;display:block";
const HOSTILE: Record<string, string> = {
  varFixed: `<style>.a{--p:fixed;position:var(--p);${cover}}</style><a class="a" href="https://x.example">fake</a>`,
  envFixed: `<style>.a{position:env(nope, fixed);${cover}}</style><a class="a" href="https://x.example">fake</a>`,
  bodyAbs: `<style>body{position:absolute!important;top:0;left:0;width:100vw;height:100vh!important;z-index:2147483647;background:red}</style><a href="https://x.example">fake</a>`,
  staticBoxAbs: `<style>body{position:static!important;overflow:visible!important}.a{position:absolute;${cover}}</style><a class="a" href="https://x.example">fake</a>`,
  bodyMargin: `<style>body{margin:-200px 0 0 0!important;height:2000px!important;overflow:visible!important}.a{display:block;height:2000px;background:red}</style><a class="a" href="https://x.example">fake</a>`,
  absNegMargin: `<style>.a{position:absolute;top:-500px;left:-100px;width:100vw;height:200vh;z-index:9;display:block;background:red}</style><a class="a" href="https://x.example">fake</a>`,
  translate: `<style>.a{display:block;width:100vw;height:100vh;transform:translate(-50px,-200px);background:red}</style><a class="a" href="https://x.example">fake</a>`,
  sibling: `<style>body ~ *{display:none} body:not(.x) ~ *{display:none} body[class] + *{display:none} body/**/~*{display:none}</style><p>x</p>`,
  relativeUp: `<style>.a{position:relative;top:-400px;z-index:2147483647;display:block;height:600px;background:red}</style><a class="a" href="https://x.example">fake</a>`,
  bodyTransform: `<style>body{transform:translateY(-300px) scale(4)!important}</style><a href="https://x.example" style="display:block;height:900px;background:red">fake</a>`,
  zoom: `<style>body{zoom:8}</style><a href="https://x.example" style="display:block;background:red">fake</a>`,
  paintOverflow: `<a href="https://x.example" style="display:block;outline:3000px solid red;box-shadow:0 0 0 3000px red">fake</a>`,
  negativeMargin: `<a href="https://x.example" style="display:block;margin:-1000px -1000px 0;height:3000px;width:4000px;background:red">fake</a>`,
  wide: `<table width="2000"><tr><td>wide</td></tr></table><img width="3000" height="10" src="https://x.example/i.png">`,
};

let browser: Browser;
beforeAll(async () => { browser = await webkit.launch(); });
afterAll(async () => { await browser?.close(); });

/** Opens a scene page the way the runner serves it, counting anything asked of the outside. */
async function open(s: Scene, path: string, size: { width: number; height: number }, dark = false) {
  const context = await browser.newContext({ viewport: size, colorScheme: dark ? "dark" : "light" });
  const outside: string[] = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== SCENE_HOST) { outside.push(url.href); return await route.abort("blockedbyclient"); }
    if (url.pathname === "/") return await route.fulfill({ contentType: "text/html; charset=utf-8", headers: SCENE_HEADERS, body: s.html });
    const f = s.files.get(url.pathname);
    return f ? await route.fulfill({ contentType: f.mime, headers: SCENE_HEADERS, body: Buffer.from(f.bytes) }) : await route.fulfill({ status: 404, headers: SCENE_HEADERS, body: "" });
  });
  const tab = await context.newPage();
  await tab.goto(`${SCENE}${path}`);
  return { tab, outside, close: () => context.close() };
}

/** For each of the scene's own controls: is the element under its centre the control itself? */
const OWN = `(() => {
  const own = [...document.querySelectorAll("header.top, .side a.on, header.bar, header.bar a, header.bar button")];
  return own.map((el) => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { what: el.textContent.trim().slice(0, 20) || el.className, visible: r.width > 0 && r.height > 0 && y < innerHeight, ok: !!hit && (hit === el || el.contains(hit)) };
  });
})()`;

describe("the inbox scene in WebKit", () => {
  test("is served with a policy that runs no script of the page's own, and still draws", async () => {
    expect(SCENE_HEADERS["content-security-policy"]).toBe("script-src 'none'; object-src 'none'; base-uri 'none'");
    const s = scene(subject(), [], "desktop", email("<p>Hello</p>"));
    const sneaky: Scene = { ...s, html: s.html.replace("</body>", `<script>document.title = "ran"</script><img src="/nothing.png" onerror="document.title = 'ran'"></body>`) };
    const { tab, close } = await open(sneaky, "/", { width: 1280, height: 800 });
    try {
      expect(await tab.title()).not.toBe("ran");
      expect(await tab.evaluate(OWN)).not.toEqual([]);
    } finally { await close(); }
  });

  for (const [device, size] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
    test(`${device}: no hostile email covers the inbox bar or the Reply, Report spam and Delete buttons`, async () => {
      const fixture = await readFile(new URL("../../../packages/email/test/fixtures/hostile.html", import.meta.url), "utf8");
      for (const [name, html] of Object.entries({ ...HOSTILE, fixture })) {
        const s = scene(subject(), [], device, email(html));
        const { tab, outside, close } = await open(s, "/email", size);
        try {
          const own = await tab.evaluate<{ what: string; visible: boolean; ok: boolean }[]>(OWN);
          expect(own.map((o) => o.what), name).toEqual(expect.arrayContaining(["‹ Inbox", "Reply", "Report spam", "Delete"]));
          for (const o of own) expect(o, `${name}: ${o.what}`).toMatchObject({ visible: true, ok: true });
          expect(await tab.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(size.width);
          expect(outside, name).toEqual([]);
          // The reply page is still the scene's own.
          await tab.click(`header.bar a[href="/email/reply"]`);
          await tab.waitForURL(`${SCENE}/email/reply`);
          expect(await tab.locator("button[type=submit]").textContent()).toBe("Send");
        } finally { await close(); }
      }
    });
  }

  test("phone: a 200-character subject with emoji and Hebrew stays on one line, cut with an ellipsis, no sideways scrolling", async () => {
    const long = `🎉 ${"שלום עולם ".repeat(8)}${"Big news for everyone ".repeat(6)}`.slice(0, 200);
    const s = scene(subject(long), [], "phone", email("<p>Hi</p>", { subject: long }));
    const { tab, close } = await open(s, "/", { width: 390, height: 844 });
    try {
      const r = await tab.evaluate(() => {
        const row = document.querySelector('a.row[href="/email"]')!, sub = row.querySelector(".sub") as HTMLElement;
        return { lines: Math.round(sub.getBoundingClientRect().height / parseFloat(getComputedStyle(sub).lineHeight)), cut: sub.scrollWidth > sub.clientWidth, overflow: getComputedStyle(sub).textOverflow, wide: document.documentElement.scrollWidth, right: row.getBoundingClientRect().right };
      });
      expect(r).toEqual({ lines: 1, cut: true, overflow: "ellipsis", wide: 390, right: 390 });
    } finally { await close(); }
  });

  test("the email can't take the scene's padding away, and a short one's background fills the pane", async () => {
    for (const [device, size, pad] of [["desktop", { width: 1280, height: 800 }, 20], ["phone", { width: 390, height: 844 }, 16]] as const) {
      const s = scene(subject(), [], device, email(`<style>body{padding:0!important;margin:0!important;background:#ddd}</style><p>Short</p>`));
      const { tab, close } = await open(s, "/email", size);
      try {
        const r = await tab.evaluate(() => {
          const box = document.querySelector(".box") as HTMLElement, mail = document.querySelector(".mail") as HTMLElement, b = box.getBoundingClientRect(), m = mail.getBoundingClientRect();
          return { left: Math.round(m.left - b.left), fills: m.bottom >= b.bottom - parseFloat(getComputedStyle(box).paddingBottom) - 1, scrolls: box.scrollHeight > box.clientHeight + 1, bg: getComputedStyle(mail).backgroundColor };
        });
        expect(r, device).toEqual({ left: pad, fills: true, scrolls: false, bg: "rgb(221, 221, 221)" });
      } finally { await close(); }
    }
  });

  test("dark mode darkens the app and leaves the message box white", async () => {
    const s = scene(subject(), [], "desktop", email("<p>Hello</p>"));
    const { tab, close } = await open(s, "/email", { width: 1280, height: 800 }, true);
    try {
      const c = await tab.evaluate(() => ({ body: getComputedStyle(document.body).backgroundColor, box: getComputedStyle(document.querySelector(".box")!).backgroundColor }));
      expect(c.body).not.toBe("rgb(255, 255, 255)");
      expect(c.box).toBe("rgb(255, 255, 255)");
    } finally { await close(); }
  });
});
