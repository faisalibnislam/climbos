import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FREE_FLOOR, freeBytes, maxTempFor, openDuck, plainDuckError, type Duck } from "./duck";
import { readParallelism } from "./import";

// Guards around DuckDB's resources: the free floor (every disk the Directory writes to keeps its last 10 GB, enforced
// by climbOS as well as DuckDB), errors that say plainly what ran out, and the import's read parallelism.

describe("the spill limit", () => {
  it("is everything but the last 10 GB of the disk (no cap), at least 256 MB", () => {
    const env = process.env.CLIMBOS_DUCK_MAX_TEMP;
    delete process.env.CLIMBOS_DUCK_MAX_TEMP;
    try {
      expect(FREE_FLOOR).toBe(10e9);
      expect(maxTempFor("/", 40e9)).toBe(30e9);
      expect(maxTempFor("/", 500e9)).toBe(490e9);
      expect(maxTempFor("/", 5e9)).toBe(256e6);
    } finally {
      if (env !== undefined) process.env.CLIMBOS_DUCK_MAX_TEMP = env;
    }
  });

  it("puts DuckDB's resource errors plainly", () => {
    const oom = plainDuckError(new Error("Out of Memory Error: failed to pin block of size 256.0 KiB (488.0 MiB/488.2 MiB used)\n\nPossible solutions: ..."), "512MB", null);
    expect(oom.message).toBe("Out of memory: this step needed more than the Directory's memory cap (512 MB) and stopped. (Out of Memory Error: failed to pin block of size 256.0 KiB (488.0 MiB/488.2 MiB used))");
    const floor = plainDuckError(new Error("INTERRUPT Error: Interrupted!"), "512MB", { dir: "/Volumes/Work/climbos-work", free: 9.6e9, spilled: 35e9 }).message;
    expect(floor).toMatch(/^Not enough disk space: the disk with \/Volumes\/Work\/climbos-work was down to its last 10 GB \(9\.6 GB free\) after this step had written 35 GB of temporary files/);
    expect(floor).toMatch(/working space for big imports on another drive in Admin › Directory › Settings/);
    // A stop by staff (no spill limit hit) stays an interrupt, so the jobs see it as one.
    expect(plainDuckError(new Error("INTERRUPT Error: Interrupted!"), "512MB", null).message).toBe("INTERRUPT Error: Interrupted!");
    expect(plainDuckError(new Error("Binder Error: no such column"), "512MB", null).message).toBe("Binder Error: no such column");
  });

  it("reads and normalises chunks with as many threads as the memory cap allows", () => {
    expect(readParallelism("512MB", 8)).toEqual({ threads: 1, lanes: 1 });
    expect(readParallelism("1GB", 8)).toEqual({ threads: 2, lanes: 1 });
    expect(readParallelism("2GB", 8)).toEqual({ threads: 6, lanes: 2 });
    expect(readParallelism("8GB", 8)).toEqual({ threads: 8, lanes: 2 });
    expect(readParallelism("8GB", 2)).toEqual({ threads: 2, lanes: 1 });
  });

  describe("the floor, held by climbOS", () => {
    let tmp: string;
    let duck: Duck;
    beforeAll(async () => {
      tmp = mkdtempSync(join(tmpdir(), "dir-floor-"));
      duck = await openDuck({ tempDir: join(tmp, "spill"), threads: 2, memoryLimit: "64MB" });
    }, 60_000);
    afterAll(() => {
      delete process.env.CLIMBOS_DUCK_FREE_FLOOR;
      duck?.close();
      rmSync(tmp, { recursive: true, force: true });
    });

    it("stops a step when the disk it spills to gets down to the floor, and says how far it got", async () => {
      // A small disk, simulated: the floor sits 80 MB under what's free now, so spilling about 1 GB reaches it.
      process.env.CLIMBOS_DUCK_FREE_FLOOR = String(Math.max(1, freeBytes(tmp) - 80e6));
      const c = await duck.connect();
      const err = await c
        .run("create or replace temp table sorted as select i, md5(i::varchar) as h from range(20000000) t(i) order by h")
        .then(() => null, (e: Error) => e);
      delete process.env.CLIMBOS_DUCK_FREE_FLOOR;
      expect(err?.message).toMatch(/^Not enough disk space: the disk with .* was down to its last/);
      expect(err?.message).toMatch(/of temporary files, and it needed more/);
      await c.run("select 1");
      c.closeSync();
    }, 60_000);
  });

  describe("held by climbOS", () => {
    let tmp: string;
    let duck: Duck;
    const env = process.env.CLIMBOS_DUCK_MAX_TEMP;

    beforeAll(async () => {
      tmp = mkdtempSync(join(tmpdir(), "dir-guard-"));
      process.env.CLIMBOS_DUCK_MAX_TEMP = "40MB";
      duck = await openDuck({ tempDir: join(tmp, "spill"), threads: 2, memoryLimit: "64MB" });
    }, 60_000);

    afterAll(() => {
      if (env === undefined) delete process.env.CLIMBOS_DUCK_MAX_TEMP;
      else process.env.CLIMBOS_DUCK_MAX_TEMP = env;
      duck?.close();
      rmSync(tmp, { recursive: true, force: true });
    });

    it("stops a query whose temporary files pass the limit, says so, and deletes them", async () => {
      const c = await duck.connect();
      // Sorting 20M rows with a 64 MB cap spills about a gigabyte.
      const err = await c
        .run("create or replace temp table sorted as select i, md5(i::varchar) as h from range(20000000) t(i) order by h")
        .then(() => null, (e: Error) => e);
      expect(err?.message).toMatch(/^Not enough disk space/);
      // The next statement works, and the process restarts (deleting its spill folder) once the connection closes.
      await c.run("select 1");
      c.closeSync();
      const gone = async () => {
        for (let i = 0; i < 50; i++) {
          if (readdirSync(join(tmp, "spill")).every((d) => !existsSync(join(tmp, "spill", d)) || readdirSync(join(tmp, "spill", d)).length === 0)) return true;
          await new Promise((r) => setTimeout(r, 100));
        }
        return false;
      };
      expect(await gone()).toBe(true);
    }, 60_000);
  });
});
