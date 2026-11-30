// Reads pages that build themselves in the browser (render.ts decides which)
// through a headless copy of a browser that's already installed: Google
// Chrome, Microsoft Edge, Brave or Chromium. Nothing is downloaded: on the
// Mac the user's own browser is used, started as a helper process with its
// own throwaway profile, so it stops when climbOS quits (the engine passes a
// launcher that registers it with its HelperRegistry). On a server rendering
// is off unless CLIMBOS_RENDER and a browser path are set.
//
// playwright-core (Apache-2.0) drives the browser over the DevTools protocol.
// Caps: at most 2 pages at once, 15 s per page, images, fonts and media not
// loaded, requests to private addresses refused, and the browser closed after
// a minute without work. Callers check robots.txt before asking for a page.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BOT_USER_AGENT, assertPublicUrl, type PageRenderer } from "@climbos/leads";

export type BrowserHandle = { wsEndpoint: string; close: () => Promise<void> };
/** Starts a browser with these arguments and resolves with its DevTools address. */
export type BrowserLauncher = (executablePath: string, args: string[]) => Promise<BrowserHandle>;

/** Where installed Chromium-family browsers live, most common first. */
export function browserCandidates(platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  if (platform === "darwin") {
    const apps = [
      "Google Chrome.app/Contents/MacOS/Google Chrome",
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "Brave Browser.app/Contents/MacOS/Brave Browser",
      "Chromium.app/Contents/MacOS/Chromium",
      "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    ];
    return [...apps.map((a) => join("/Applications", a)), ...apps.map((a) => join(home, "Applications", a))];
  }
  if (platform === "win32") {
    const pf = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    return pf.flatMap((d) => [join(d, "Google/Chrome/Application/chrome.exe"), join(d, "Microsoft/Edge/Application/msedge.exe"), join(d, "BraveSoftware/Brave-Browser/Application/brave.exe")]);
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser", "/snap/bin/chromium"];
}

/** The first installed browser, or null. */
export function findInstalledBrowser(opts: { platform?: NodeJS.Platform; home?: string; exists?: (p: string) => boolean } = {}): string | null {
  const exists = opts.exists ?? existsSync;
  return browserCandidates(opts.platform, opts.home).find((p) => exists(p)) ?? null;
}

/** The arguments for a headless, throwaway, quiet browser. */
export function browserArgs(profileDir: string): string[] {
  return [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-gpu",
    "--mute-audio",
    "--hide-scrollbars",
    "about:blank",
  ];
}

/** Waits for "DevTools listening on ws://..." on the browser's stderr. */
export function devToolsEndpoint(child: ChildProcess, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let seen = "";
    const timer = setTimeout(() => done(new Error("The browser didn't start in time.")), timeoutMs);
    const onData = (chunk: Buffer) => {
      seen = (seen + chunk.toString("utf8")).slice(-4000);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(seen);
      if (m) done(null, m[1]);
    };
    const onExit = () => done(new Error("The browser stopped while starting."));
    function done(err: Error | null, url?: string) {
      clearTimeout(timer);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
      if (err) reject(err);
      else resolve(url!);
    }
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
  });
}

/** Starts the browser as a plain child process (servers, tests). */
export const spawnBrowser: BrowserLauncher = async (executablePath, args) => {
  const child = spawn(executablePath, args, { stdio: ["ignore", "ignore", "pipe"] });
  const wsEndpoint = await devToolsEndpoint(child).catch((e) => {
    child.kill("SIGKILL");
    throw e;
  });
  return {
    wsEndpoint,
    close: async () => {
      child.kill("SIGTERM");
    },
  };
};

type Chromium = {
  connectOverCDP(endpoint: string, opts?: { timeout?: number }): Promise<CdpBrowser>;
};
type CdpBrowser = {
  newContext(opts: Record<string, unknown>): Promise<CdpContext>;
  close(): Promise<void>;
};
type CdpContext = {
  route(pattern: string, handler: (route: CdpRoute) => Promise<void>): Promise<void>;
  newPage(): Promise<CdpPage>;
  close(): Promise<void>;
};
type CdpRoute = { request(): { url(): string; resourceType(): string }; abort(): Promise<void>; continue(): Promise<void> };
type CdpPage = {
  goto(url: string, opts: { waitUntil: string; timeout: number }): Promise<unknown>;
  waitForLoadState(state: string, opts: { timeout: number }): Promise<void>;
  content(): Promise<string>;
  url(): string;
};

export type BrowserRendererOptions = {
  /** The browser to use; null or missing looks for an installed one (findInstalledBrowser). */
  executablePath?: string | null;
  launch?: BrowserLauncher;
  /** Loads playwright-core (tests pass a fake). */
  chromium?: () => Promise<Chromium>;
  timeoutMs?: number;
  idleMs?: number;
  maxConcurrent?: number;
  onError?: (message: string) => void;
  /** Whether a request may go out (default: public http(s) addresses only). */
  allowRequest?: (url: string) => Promise<boolean>;
  find?: () => string | null;
};

const BLOCKED_TYPES = new Set(["image", "media", "font"]);

/** Whether the browser may make a request: public http(s) addresses only (DNS checked), plus data: and blob:. */
export const publicRequest = async (url: string, resolveDns = true) => {
  if (!/^https?:/i.test(url)) return /^(data|blob):/i.test(url);
  try {
    await assertPublicUrl(url, resolveDns);
    return true;
  } catch {
    return false;
  }
};

/**
 * A PageRenderer backed by a headless browser, started on first use and
 * closed when idle. Returns null for a page it couldn't render (no browser,
 * a timeout, a crash), so callers fall back to the plain page.
 */
export function makeBrowserRenderer(opts: BrowserRendererOptions = {}): { render: PageRenderer; close: () => Promise<void>; executablePath: () => string | null } {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const idleMs = opts.idleMs ?? 60_000;
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? 2);
  const launch = opts.launch ?? spawnBrowser;
  const loadChromium = opts.chromium ?? (async () => (await import("playwright-core")).chromium as unknown as Chromium);
  const allow = opts.allowRequest ?? ((url: string) => publicRequest(url));
  let path: string | null | undefined = opts.executablePath ?? undefined;
  let running: Promise<{ browser: CdpBrowser; handle: BrowserHandle; profile: string }> | null = null;
  let downUntil = 0;
  let active = 0;
  const waiters: (() => void)[] = [];
  let idle: ReturnType<typeof setTimeout> | null = null;

  const executable = () => {
    if (path === undefined) path = (opts.find ?? (() => findInstalledBrowser()))();
    return path;
  };

  async function shutdown() {
    const r = running;
    running = null;
    if (!r) return;
    try {
      const { browser, handle, profile } = await r;
      await browser.close().catch(() => undefined);
      await handle.close().catch(() => undefined);
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // It never started.
    }
  }

  const start = () => {
    running ??= (async () => {
      const profile = mkdtempSync(join(tmpdir(), "climbos-render-"));
      try {
        const handle = await launch(executable()!, browserArgs(profile));
        const browser = await (await loadChromium()).connectOverCDP(handle.wsEndpoint, { timeout: timeoutMs }).catch(async (e) => {
          await handle.close().catch(() => undefined);
          throw e;
        });
        return { browser, handle, profile };
      } catch (e) {
        rmSync(profile, { recursive: true, force: true });
        throw e;
      }
    })();
    return running;
  };

  const render: PageRenderer = async (url) => {
    if (!executable() || Date.now() < downUntil) return null;
    if (active >= maxConcurrent) await new Promise<void>((r) => waiters.push(r));
    active++;
    if (idle) clearTimeout(idle);
    try {
      let session;
      try {
        session = await start();
      } catch (e) {
        running = null;
        downUntil = Date.now() + 10 * 60_000; // don't retry a browser that won't start on every page
        opts.onError?.(e instanceof Error ? e.message : "The browser didn't start.");
        return null;
      }
      const context = await session.browser.newContext({ userAgent: BOT_USER_AGENT, javaScriptEnabled: true, serviceWorkers: "block", acceptDownloads: false, bypassCSP: false });
      try {
        await context.route("**/*", async (route) => {
          const req = route.request();
          if (BLOCKED_TYPES.has(req.resourceType()) || !(await allow(req.url()))) return route.abort();
          return route.continue();
        });
        const page = await context.newPage();
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        // Let the app fetch and draw its content, but never wait on endless polling.
        await page.waitForLoadState("networkidle", { timeout: Math.min(5_000, timeoutMs) }).catch(() => undefined);
        return { html: await page.content(), url: page.url() };
      } catch {
        return null;
      } finally {
        await context.close().catch(() => undefined);
      }
    } finally {
      active--;
      waiters.shift()?.();
      if (active === 0) {
        idle = setTimeout(() => void shutdown(), idleMs);
        idle.unref?.();
      }
    }
  };

  return {
    render,
    executablePath: executable,
    close: async () => {
      if (idle) clearTimeout(idle);
      await shutdown();
    },
  };
}
