import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SYNC_SCHEMA } from "./store";

// The Rust port of sync (src-tauri/src/sync/store.rs) installs a copy of this schema: the capture trigger and the
// clock must stay the same text, so 1.2.x and 1.5 Macs record changes alike.
const rust = readFileSync(join(__dirname, "..", "..", "..", "src-tauri", "src", "sync", "sql", "sync_schema.sql"), "utf8").replace(/^--.*\n/, "");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

describe("the sync schema in Rust", () => {
  it("matches the TypeScript", () => {
    expect(norm(rust)).toBe(norm(SYNC_SCHEMA));
  });
});
