import { describe, expect, it } from "vitest";
import { freshDatabase } from "./db";

// Owner decision 2026-11-30: personal (free-mail) addresses may go into outreach
// for US contacts; elsewhere only with recorded consent. Work addresses unaffected.
describe("outreach and personal emails", () => {
  it("allows small businesses' personal addresses everywhere; employees' personal addresses only in the US or with consent", async () => {
    const db = await freshDatabase();
    const ok = async (country: string | null, email: string, consent: string | null, domain: string | null) =>
      (await db.query<{ ok: boolean }>("select public.outreach_personal_allowed($1, $2, $3, $4) as ok", [country, email, consent, domain])).rows[0]!.ok;
    // Work addresses: always.
    expect(await ok("GB", "ana@acme.co.uk", null, "acme.co.uk")).toBe(true);
    // A small business with no domain of its own: its Gmail is its business address, in any country.
    expect(await ok("GB", "joesplumbing@gmail.com", null, null)).toBe(true);
    expect(await ok("DE", "anna@gmx.de", null, "")).toBe(true);
    expect(await ok("CA", "bob@hotmail.com", null, "gmail.com")).toBe(true);
    // Someone at a company with its own domain using a personal address: US, or consent.
    expect(await ok("GB", "ana.personal@gmail.com", null, "acme.co.uk")).toBe(false);
    expect(await ok("US", "ann@yahoo.com", null, "acme.com")).toBe(true);
    expect(await ok("FR", "luc@orange.fr", "opted_in", "acme.fr")).toBe(true);
  });
});
