import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { type Act, Windows } from "../src/windows.ts";
import { server, site } from "./site.ts";

let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser, windows: Windows;
beforeAll(async () => { web = await server(site); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); windows = new Windows(proxy); });
afterAll(async () => { await windows.stop(); await engine.close(); await proxy.close(); web.close(); });
const click = (x: number, y: number): Act[] => [{ do: "down", x, y }, { do: "up", x, y }];
async function until(owner: string, id: string, title: string) {
  for (let seen = "", n = 0; n < 12; n++) { const l = await windows.look(owner, id, seen); seen = l.seen; if (l.title === title) return l; }
  throw new Error(`never reached ${title}`);
}
async function signIn() {
  const id = await windows.open("ann", `${web.base}/login`);
  await until("ann", id, "Sign in");
  await windows.act("ann", id, [...click(100, 115), { do: "text", text: "pat@example.com" }, { do: "key", key: "Tab" }, ...click(100, 165), { do: "text", text: "practice-only" }, { do: "key", key: "Enter" }]);
  await until("ann", id, "Your account");
  return id;
}

test("a person signs in, and visitors start signed in but can’t change the account", async () => {
  const id = await signIn();
  await expect(windows.look("someone else", id, "")).rejects.toThrow("closed");
  const state = await windows.keep("ann", id);
  expect(state).toContain("pat");
  expect(state).not.toContain("practice-only");
  expect(windows.count).toBe(0);
  for (const device of ["desktop", "phone"] as const) {
    const b = await CloudBrowser.open(engine, device, "none", proxy, undefined, state);
    try {
      await b.open(`${web.base}/account`);
      expect((await b.state()).title).toBe("Your account");
      for (const y of [195, 255]) { const t = Date.now(); await b.click({ x: 70, y }); await b.settle(t); expect(b.takeEvents().stopped).toBeTruthy(); }
      expect((await b.state()).title).toBe("Your account");
    } finally { await b.close(); }
  }
  expect(web.to("/closed")).toHaveLength(0);
  expect(web.to("/logout")).toHaveLength(0);
});
test("a picture comes only when the page changed, and a person has one window", async () => {
  const id = await windows.open("ann", web.base), first = await until("ann", id, "Tidy Pots");
  const again = await windows.look("ann", id, first.seen);
  expect(again.seen === first.seen ? again.picture : "changed").toBe(again.seen === first.seen ? null : "changed");
  const second = await windows.open("ann", web.base);
  await expect(windows.look("ann", id, "")).rejects.toThrow("closed");
  expect(windows.count).toBe(1);
  await windows.drop("ann", second);
  expect(windows.elsewhere("other.abc")).toBe("other");
});
test("refuses addresses on the runner’s own network", async () => {
  const strict = await startProxy(), w = new Windows(strict), before = web.requests.length, id = await w.open("ann", web.base);
  await w.look("ann", id, ""); await new Promise((r) => setTimeout(r, 1500));
  expect(web.requests.length).toBe(before);
  await w.stop(); await strict.close();
});

test("a sign-in browser that didn’t start, or broke, is started again", async () => {
  let n = 0;
  const started: Browser[] = [], w = new Windows(proxy, "here", 6, async () => { if (++n === 1) throw new Error("no memory"); const b = await launch(proxy); started.push(b); return b; });
  await expect(w.open("ann", web.base)).rejects.toThrow("no memory");
  const id = await w.open("ann", web.base);
  await started[0]!.close();
  await expect(w.look("ann", id, "")).rejects.toThrow("closed");
  expect(w.count).toBe(0);
  await w.look("ann", await w.open("ann", web.base), "");
  expect(started).toHaveLength(2);
  await w.stop();
});
test("windows asked for at once count together, and closing one leaves the browser for the next", async () => {
  const w = new Windows(proxy, "here", 2), asked = await Promise.allSettled(["ann", "bob", "cid"].map((who) => w.open(who, web.base)));
  expect(asked.map((a) => a.status).sort()).toEqual(["fulfilled", "fulfilled", "rejected"]);
  const [first] = asked.flatMap((a, k) => (a.status === "fulfilled" ? [{ id: a.value, who: ["ann", "bob", "cid"][k]! }] : []));
  await w.stop();
  const again = new Windows(proxy), one = await again.open(first!.who, web.base), [, next] = await Promise.all([again.drop(first!.who, one), again.open("dee", web.base)]);
  expect((await again.look("dee", next, "")).picture).toBeTruthy();
  const both = await Promise.all([again.open("dee", web.base), again.open("dee", web.base)]);
  expect([both.length, again.count]).toEqual([2, 1]);
  await again.stop();
});
