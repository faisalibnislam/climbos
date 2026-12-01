import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bytesProgress, nodeDownloads } from "./center-downloads";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("sync center downloads", () => {
  it("says how much is done, the time left, and when it's slow", () => {
    expect(bytesProgress(120e6, 480e6, 0, 60_000)).toEqual({ detail: "120 MB of 480 MB · about 3 min left", slow: null });
    expect(bytesProgress(1e6, 480e6, 0, 20_000).slow).toMatch(/Downloading slowly \(50 KB\/s\)/);
  });

  it("lists the model being installed and a rank file being built", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "climbos-dl-"));
    dirs.push(dataDir);
    mkdirSync(join(dataDir, "commoncrawl"));
    const now = Date.now();
    writeFileSync(join(dataDir, "commoncrawl", "status-domain.json"), JSON.stringify({ state: "downloading", release: "cc-main", percent: 37, detail: "Part 3 of 8", updatedAt: new Date(now).toISOString(), startedAt: new Date(now - 60_000).toISOString() }));
    const list = nodeDownloads({ dataDir, env: {}, model: () => ({ name: "e5", label: "e5-small", received: 10e6, total: 100e6, startedAt: now - 10_000 }) })();
    expect(list).toEqual([
      expect.objectContaining({ kind: "model", label: "Downloading e5-small", done: 10e6, total: 100e6, unit: "bytes" }),
      expect.objectContaining({ kind: "rank_file", label: "Downloading the website rank file", done: 37, total: 100, unit: "percent", detail: "Part 3 of 8" }),
    ]);
    // Finished: nothing to show.
    writeFileSync(join(dataDir, "commoncrawl", "status-domain.json"), JSON.stringify({ state: "ready" }));
    expect(nodeDownloads({ dataDir, env: {}, model: () => null })()).toEqual([]);
  });
});
