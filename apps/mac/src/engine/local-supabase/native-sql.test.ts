import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ROLE_SQL, LOCAL_TABLES_SQL } from "./native-sql";
import { SUPABASE_SHIM } from "./shim";

// The Rust supervisor (src-tauri/src/postgres.rs) runs copies of these; they must stay the same text.
const rust = (name: string) => readFileSync(join(__dirname, "..", "..", "..", "src-tauri", "src", "sql", name), "utf8").replace(/^--.*\n/, "");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

describe("the native setup SQL in Rust", () => {
  it("matches the TypeScript", () => {
    expect(norm(rust("supabase_shim.sql"))).toBe(norm(SUPABASE_SHIM));
    expect(norm(rust("app_role.sql"))).toBe(norm(APP_ROLE_SQL));
    expect(norm(rust("local_tables.sql"))).toBe(norm(LOCAL_TABLES_SQL));
  });
});
