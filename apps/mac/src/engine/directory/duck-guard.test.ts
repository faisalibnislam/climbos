import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_TEMP_CAP, maxTempFor, openDuck, plainDuckError, type Duck } from "./duck";
import { readParallelism } from "./import";

// Guards around DuckDB's resources: the spill limit (a share of the free disk, enforced by climbOS as well as DuckDB),
// errors that say plainly what ran out, and the import's read parallelism under a memory cap.

describe("the spill limit", () => {
  it("is half the free disk, at most 64 GB and at least 256 MB", () => {
    const env = process.env.CLIMBOS_DUCK_MAX_TEMP;
    delete process.env.CLIMBOS_DUCK_MAX_TEMP;
    try {
      expect(maxTempFor("/", 40e9)).toBe(20e9);
      expect(maxTempFor("/", 500e9)).toBe(MAX_TEMP_CAP);
      expect(maxTempFor("/", 100e6)).toBe(256e6);
    } finally {
      if (env !== undefined) process.env.CLIMBOS_DUCK_MAX_TEMP = env;
    }
  });

  it("puts DuckDB's resource errors plainly", () => {
    const oom = plainDuckError(new Error("Out of Memory Error: failed to pin block of size 256.0 KiB (488.0 MiB/488.2 MiB used)\n\nPossible solutions: ..."), "512MB", null);
    expect(oom.message).toBe("Out of memory: this step needed more than the Directory's memory cap (512 MB) and stopped. (Out of Memory Error: failed to pin block of size 256.0 KiB (488.0 MiB/488.2 MiB used))");
    expect(plainDuckError(new Error("INTERRUPT Error: Interrupted!"), "512MB", 5e9).message).toMatch(/^Not enough disk space: this step needed more than 5\.0 GB of temporary files/);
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
