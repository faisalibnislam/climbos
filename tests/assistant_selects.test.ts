// G21: every column the assistant's tools read (`.from("t").select("a, b")` in apps/web/src/lib/assistant) exists in
// the schema the migrations build. explain_record read companies.employees, which never existed, and always failed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, freshDatabase } from "./db";

const dir = join(__dirname, "..", "apps", "web", "src", "lib", "assistant");
const SELECT = /\.from\("([a-z_]+)"\)\s*\.select\("([^"]+)"/g;

function selects(): { file: string; table: string; cols: string[] }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((file) =>
      [...readFileSync(join(dir, file), "utf8").matchAll(SELECT)].map((m) => ({
        file,
        table: m[1]!,
        // Plain columns only: an alias keeps its column (`a:b` reads b), embedded resources are left to PostgREST.
        cols: m[2]!
          .split(",")
          .map((c) => c.trim())
          .filter((c) => c && c !== "*" && !c.includes("("))
          .map((c) => (c.includes(":") ? c.split(":")[1]!.trim() : c).split("->")[0]!.trim()),
      })),
    );
}

let db: PGlite;
beforeAll(async () => {
  db = await freshDatabase();
}, 120_000);

describe("the assistant's reads", () => {
  it("finds its selects", () => {
    expect(selects().length).toBeGreaterThan(10);
    expect(selects().some((s) => s.table === "companies" && s.cols.includes("facts"))).toBe(true);
  });

  it("reads only columns that exist", async () => {
    const missing: string[] = [];
    for (const s of selects()) {
      for (const col of s.cols) {
        const r = await as(db, { role: "service_role" }, async (tx) =>
          (await tx.query<{ n: number }>("select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2", [s.table, col])).rows[0]!.n,
        );
        if (!r) missing.push(`${s.file}: ${s.table}.${col}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
