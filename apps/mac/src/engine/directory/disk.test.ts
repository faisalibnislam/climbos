import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findLeftovers, measureDisk, type JobInfo } from "./disk";
import type { DirectoryStore } from "./store";

// Admin › Directory's disk space on a made-up Directory folder: what counts as a leftover (never a running job's
// files, nor this engine's DuckDB spill), and the split that makes the datasets add up to the total.

const HOUR = 60 * 60_000;

function folder() {
  const root = mkdtempSync(join(tmpdir(), "dir-disk-"));
  const file = (rel: string, bytes: number, ageMs = HOUR) => {
    const p = join(root, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "x".repeat(bytes));
    const t = new Date(Date.now() - ageMs);
    utimesSync(p, t, t);
    utimesSync(join(p, ".."), t, t);
    return p;
  };
  return { root, file };
}

const job = (id: string, status: string, dataset_id: string | null = null): JobInfo => ({ id, kind: "directory_import", dataset_id, status });

describe("leftovers", () => {
  it("lists a finished, failed or forgotten import's staging folder, never a queued or running one's", () => {
    const { root, file } = folder();
    file("imports/run/stage-000000.parquet", 100);
    file("imports/wait/stage-000000.parquet", 100);
    file("imports/fail/stage-000000.parquet", 300);
    file("imports/gone/stage-000000.parquet", 50);
    file("imports/new/stage-000000.parquet", 50, 1000);
    const found = findLeftovers(root, { jobs: [job("run", "running", "d1"), job("wait", "queued"), job("fail", "failed", "d2")], currentPeople: "people/v3" });
    expect(found.map((l) => [l.path.split("/").pop(), l.kind, l.bytes, l.dataset_id])).toEqual([
      ["fail", "import", 300, "d2"],
      ["gone", "import", 50, null],
    ]);
  });

  it("keeps this engine's spill folder and a live one's, and lists a quit engine's", () => {
    const { root, file } = folder();
    file(`tmp/p1-${process.pid}/spill.tmp`, 10);
    file("tmp/p2-424242/spill.tmp", 20);
    file("tmp/p1-99/spill.tmp", 30);
    const found = findLeftovers(root, { jobs: [], currentPeople: null, alive: (pid) => pid === 424242 });
    expect(found.map((l) => [l.path.split("/").pop(), l.kind])).toEqual([["p1-99", "spill"]]);
  });

  it("lists old people versions and work files only while no job runs, and never the current version", () => {
    const { root, file } = folder();
    file("people/v3/part.parquet", 100);
    file("people/v4/part.parquet", 100);
    file("people/v4.countries/part.parquet", 100);
    file("tmp/rebuild-1/a.parquet", 10);
    file("source.before-restore/x.parquet", 10);
    expect(findLeftovers(root, { jobs: [job("j", "running")], currentPeople: "people/v3" })).toEqual([]);
    const idle = findLeftovers(root, { jobs: [job("j", "done")], currentPeople: "people/v3" });
    expect(idle.map((l) => l.path.slice(root.length + 1)).sort()).toEqual(["people/v4", "people/v4.countries", "source.before-restore", "tmp/rebuild-1"]);
  });
});

describe("the split", () => {
  it("adds up: categories and datasets both make the total; shared space by weight, own files exactly", () => {
    const { root, file } = folder();
    file("manifest.json", 4);
    file("people/v3/part.parquet", 1000);
    file("delta/d1.parquet", 200);
    file("source/ds=A/s.parquet", 300);
    file("source/ds=B/s.parquet", 100);
    file("search/v1/rows.parquet", 700);
    file("index/k.parquet", 99);
    file("companies/c.parquet", 50);
    file("aiclean/x.parquet", 25);
    file("rejects/A.csv", 40);
    file("imports/fail/stage.parquet", 500);
    file("tmp/p1-99/spill.tmp", 33);
    const store = { root, manifest: { people: "people/v3" } } as unknown as DirectoryStore;
    const r = measureDisk(store, null, { datasets: ["A", "B"], jobs: [job("fail", "failed", "B")], weights: new Map([["A", 2], ["B", 1]]), alive: () => false });
    expect(r.categories).toEqual({ people: 1604, search: 799, companies: 50, cleanup: 25, rejects: 40, leftovers: 533, other: 0 });
    expect(r.total).toBe(3051);
    expect(r.datasets.reduce((s, d) => s + d.bytes, 0)).toBe(r.total);
    const [A, B] = r.datasets;
    expect(A!.rejects).toBe(40);
    expect(B!.leftovers).toBe(500);
    expect(A!.share).toBeCloseTo(2 / 3);
    for (const d of r.datasets) expect(d.people + d.search + d.shared + d.rejects + d.leftovers).toBe(d.bytes);
    // Own source rows plus two thirds of the merged people (1604 - 400 of source rows).
    expect(A!.people).toBe(300 + Math.round((2 / 3) * 1204));
    expect(r.leftover_bytes).toBe(533);
  });
});
