import { describe, expect, it, vi } from "vitest";
import { browserArgs, browserCandidates, findInstalledBrowser, makeBrowserRenderer, publicRequest } from "./browser-render";
import { readConfig } from "./config";

type Handler = (route: { request(): { url(): string; resourceType(): string }; abort(): Promise<void>; continue(): Promise<void> }) => Promise<void>;

function fakeChromium(pageHtml = "<html><body><h1>Rendered</h1></body></html>") {
  const routed: { url: string; type: string; outcome: string }[] = [];
  const closed = { contexts: 0, browsers: 0 };
  let handler: Handler | null = null;
  const chromium = {
    connectOverCDP: vi.fn(async () => ({
      newContext: async () => ({
        route: async (_p: string, h: Handler) => void (handler = h),
        newPage: async () => ({
          goto: async (url: string) => {
            for (const [u, type] of [[url, "document"], ["https://cdn.test/app.js", "script"], ["https://cdn.test/logo.png", "image"], ["http://169.254.169.254/latest/meta-data", "xhr"]] as const) {
              await handler!({
                request: () => ({ url: () => u, resourceType: () => type }),
                abort: async () => void routed.push({ url: u, type, outcome: "abort" }),
                continue: async () => void routed.push({ url: u, type, outcome: "continue" }),
              });
            }
          },
          waitForLoadState: async () => undefined,
          content: async () => pageHtml,
          url: () => "https://acme.test/",
        }),
        close: async () => void closed.contexts++,
      }),
      close: async () => void closed.browsers++,
    })),
  };
  return { chromium, routed, closed };
}

describe("rendering pages with an installed browser", () => {
  it("finds Chrome, Edge, Brave or Chromium where they're installed", () => {
    expect(browserCandidates("darwin", "/Users/me")[0]).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(findInstalledBrowser({ platform: "darwin", home: "/Users/me", exists: (p) => p.includes("Brave") })).toBe("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser");
    expect(findInstalledBrowser({ platform: "darwin", exists: () => false })).toBeNull();
    expect(browserArgs("/tmp/p")).toEqual(expect.arrayContaining(["--headless=new", "--remote-debugging-port=0", "--user-data-dir=/tmp/p"]));
  });

  it("renders through the launcher it was given, blocks images and private addresses, and closes when idle", async () => {
    const { chromium, routed, closed } = fakeChromium();
    const stopped = vi.fn();
    const launch = vi.fn(async () => ({ wsEndpoint: "ws://127.0.0.1:9222/devtools/browser/x", close: async () => stopped() }));
    // The default check without DNS (tests never touch the network).
    const r = makeBrowserRenderer({ executablePath: "/fake/chrome", launch, chromium: async () => chromium as never, idleMs: 5, allowRequest: (u) => publicRequest(u, false) });
    expect(await r.render("https://acme.test/")).toEqual({ html: "<html><body><h1>Rendered</h1></body></html>", url: "https://acme.test/" });
    await r.render("https://acme.test/team");
    expect(launch).toHaveBeenCalledTimes(1); // one browser for both pages
    expect(routed.filter((x) => x.outcome === "abort").map((x) => x.type)).toEqual(["image", "xhr", "image", "xhr"]);
    expect(closed.contexts).toBe(2);
    await new Promise((res) => setTimeout(res, 30));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(closed.browsers).toBe(1);
    await r.close();
  });

  it("skips cleanly without a browser, and stops trying one that won't start", async () => {
    const none = makeBrowserRenderer({ find: () => null });
    expect(await none.render("https://acme.test/")).toBeNull();
    const errors: string[] = [];
    const launch = vi.fn(async () => {
      throw new Error("spawn ENOENT");
    });
    const broken = makeBrowserRenderer({ executablePath: "/nope", launch, onError: (m) => errors.push(m) });
    expect(await broken.render("https://acme.test/")).toBeNull();
    expect(await broken.render("https://acme.test/")).toBeNull();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(errors).toEqual(["spawn ENOENT"]);
  });

  it("is off on servers unless configured", () => {
    const base = { DATABASE_URL: "postgres://x/y" };
    expect(readConfig(base).render).toEqual({ enabled: false, executablePath: null });
    expect(readConfig({ ...base, CLIMBOS_RENDER: "auto" }).render).toEqual({ enabled: true, executablePath: null });
    expect(readConfig({ ...base, CLIMBOS_RENDER: "on", CLIMBOS_RENDER_BROWSER: "/usr/bin/chromium" }).render).toEqual({ enabled: true, executablePath: "/usr/bin/chromium" });
    expect(() => readConfig({ ...base, CLIMBOS_RENDER: "on" })).toThrow(/CLIMBOS_RENDER_BROWSER/);
  });
});
