import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAIL_HOST_DOMAINS } from "@climbos/leads/clean";

// The Rust Directory's duplicate finder (src-tauri/directory/src/local/mail_hosts_data.rs) never treats a mailbox
// provider's domain as a company (owner, 2026-12-03). This keeps its list the same as packages/leads';
// CLIMBOS_WRITE_MAIL_HOSTS=1 writes the Rust file.
const q = (s: string) => JSON.stringify(s);

function rustSource(): string {
  const all = [...MAIL_HOST_DOMAINS].sort();
  const lines: string[] = [];
  for (let i = 0; i < all.length; i += 8) lines.push(`    ${all.slice(i, i + 8).map(q).join(", ")},`);
  return `//! Generated from packages/leads/src/clean/mail-hosts.ts (MAIL_HOST_DOMAINS: free webmail, internet providers and
//! throwaway inboxes) by src/engine/directory/mail-hosts-data.test.ts (CLIMBOS_WRITE_MAIL_HOSTS=1). Never edit by hand.

/// Mailbox providers' domains, never a company (sorted).
pub const MAIL_HOST_DOMAINS: &[&str] = &[
${lines.join("\n")}
];
`;
}

describe("the Rust Directory's mailbox providers", () => {
  it("match packages/leads", () => {
    const file = join(__dirname, "../../../src-tauri/directory/src/local/mail_hosts_data.rs");
    if (process.env.CLIMBOS_WRITE_MAIL_HOSTS === "1") writeFileSync(file, rustSource());
    expect(readFileSync(file, "utf8")).toBe(rustSource());
  });

  it("include the internet providers and webmail the owner named", () => {
    for (const d of ["gmail.com", "outlook.com", "telus.net", "comcast.net", "shaw.ca", "btinternet.com"]) expect(MAIL_HOST_DOMAINS.has(d)).toBe(true);
    for (const d of ["bt.com", "vodafone.com", "avenir.ie"]) expect(MAIL_HOST_DOMAINS.has(d)).toBe(false);
  });
});
