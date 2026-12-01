import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertPublicUrl, BOT_USER_AGENT, looksClientRendered, visibleTextLength, type PageRenderer } from "@climbos/leads";
import type { ShellClient } from "./shell";

// Reads pages that build themselves in the browser (packages/leads/src/render.ts
// decides which) through the app itself: the Tauri shell loads the page in a
// hidden window with a throwaway data store, waits for the network to go quiet
// (or the time limit), and returns the page's HTML (src-tauri/src/page_reader.rs).
// No Chrome, no Playwright (docs/mac-architecture-plan.md stage 1).
//
// The shell caps how many pages load at once, refuses anything but http(s),
// downloads and pop-ups, and closes every window by a hard deadline. Here the
// address is checked before and after (DNS included), so a page that redirects
// to a private address is dropped.

export type ShellRendererOptions = {
  /** How long a page may take to settle (the shell's network-idle wait); default 15 s. */
  timeoutMs?: number;
  /** Pages in flight at once (the shell has its own cap too); default 3. */
  maxConcurrent?: number;
  /** Whether an address may be read: public http(s) only (DNS checked). Tests pass a stub. */
  checkUrl?: (url: string) => Promise<void>;
  onError?: (message: string) => void;
};

export type ShellRenderResult = { html: string; url: string; timedOut?: boolean };

export function makeShellRenderer(shell: ShellClient, opts: ShellRendererOptions = {}): PageRenderer {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? 3);
  const check = opts.checkUrl ?? (async (url: string) => void (await assertPublicUrl(url, true)));
  let active = 0;
  const waiters: (() => void)[] = [];

  return async (url) => {
    if (!shell.available) return null;
    try {
      await check(url);
    } catch {
      return null;
    }
    if (active >= maxConcurrent) await new Promise<void>((r) => waiters.push(r));
    active++;
    try {
      // The shell's own hard deadline is timeoutMs + 5 s; this one only catches a shell that never answers.
      const r = await shell.request<ShellRenderResult>("render_page", { url, timeoutMs, userAgent: BOT_USER_AGENT }, timeoutMs + 15_000);
      if (!r || typeof r.html !== "string" || !r.html) return null;
      const finalUrl = typeof r.url === "string" && r.url ? r.url : url;
      try {
        await check(finalUrl);
      } catch {
        return null;
      }
      return { html: r.html, url: finalUrl };
    } catch (e) {
      opts.onError?.(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      active--;
      waiters.shift()?.();
    }
  };
}

/**
 * A launch check of the page reader (CLIMBOS_PAGE_READER_CHECK=<file of URLs, one per line>): renders each URL
 * through the shell and writes `<outDir>/page-reader-check.json` (timings, sizes, visible text) plus each page's
 * HTML, for comparing with other renderers. Not used in normal runs.
 */
export async function runPageReaderCheck(shell: ShellClient, listFile: string, outDir: string): Promise<void> {
  const urls = readFileSync(listFile, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const pagesDir = join(outDir, "page-reader-check");
  mkdirSync(pagesDir, { recursive: true });
  type Row = Record<string, unknown>;
  const results: Row[] = [];
  let next = 0;
  // Three at a time, like the engine's own renderer (the shell has three slots).
  const one = async (url: string, i: number): Promise<Row> => {
    const t0 = Date.now();
    try {
      const r = await shell.request<ShellRenderResult>("render_page", { url, timeoutMs: 15_000, userAgent: BOT_USER_AGENT }, 40_000);
      writeFileSync(join(pagesDir, `${i}.html`), r.html);
      return { url, ok: true, finalUrl: r.url, timedOut: !!r.timedOut, ms: Date.now() - t0, bytes: r.html.length, textChars: visibleTextLength(r.html), clientRendered: looksClientRendered(r.html).clientRendered };
    } catch (e) {
      return { url, ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 };
    }
  };
  await Promise.all(
    [0, 1, 2].map(async () => {
      for (let i = next++; i < urls.length; i = next++) results[i] = await one(urls[i]!, i);
    }),
  );
  writeFileSync(join(outDir, "page-reader-check.json"), JSON.stringify(results, null, 2));
}
