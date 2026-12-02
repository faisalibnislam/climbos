import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nameVariants, NICKNAME_LINKS, ROLE_LOCALS } from "@climbos/leads/clean";

// The Rust Directory (src-tauri/directory/src/local/names_data.rs) bakes the nickname lists and team-inbox local parts
// into its rank macros, as model.ts does. This keeps the two the same; CLIMBOS_WRITE_NAMES=1 writes the Rust file.
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

function rustSource(): string {
  const nick = [...NICKNAME_LINKS.keys()].sort();
  const keys = `[${nick.map(lit).join(", ")}]`;
  const values = `[${nick.map((n) => `[${nameVariants(n).map(lit).join(", ")}]`).join(", ")}]`;
  const roles = [...ROLE_LOCALS].map(lit).join(", ");
  return `//! Generated from packages/leads/src/clean (nicknames.ts nameVariants, emails.ts ROLE_LOCALS) by
//! src/engine/directory/names-data.test.ts (CLIMBOS_WRITE_NAMES=1); the rank macros (model.rs) bake them in as SQL lists.

/// First names with nicknames, as a SQL list (sorted).
pub const NICK_KEYS_SQL: &str = r#"${keys}"#;
/// Each name's nameVariants() as a SQL list of lists, in NICK_KEYS_SQL's order.
pub const NICK_VALUES_SQL: &str = r#"${values}"#;
/// Team-inbox local parts (ROLE_LOCALS), as SQL list items.
pub const ROLE_LOCALS_SQL: &str = r#"${roles}"#;
`;
}

describe("the Rust Directory's name lists", () => {
  it("match packages/leads", () => {
    const file = join(__dirname, "../../../src-tauri/directory/src/local/names_data.rs");
    if (process.env.CLIMBOS_WRITE_NAMES === "1") writeFileSync(file, rustSource());
    expect(readFileSync(file, "utf8")).toBe(rustSource());
  });
});
