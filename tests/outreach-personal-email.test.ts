import { describe, expect, it } from "vitest";
import { freshDatabase } from "./db";

// Owner decision 2026-11-30: personal (free-mail) addresses may go into outreach
// for US contacts; elsewhere only with recorded consent. Work addresses unaffected.
describe("outreach and personal emails", () => {
  it("allows work emails everywhere, personal emails in the US, and elsewhere only with consent", async () => {
    const db = await freshDatabase();
    const ok = async (country: string | null, email: string, consent: string | null) =>
      (await db.query<{ ok: boolean }>("select public.outreach_personal_allowed($1, $2, $3) as ok", [country, email, consent])).rows[0]!.ok;
    expect(await ok("GB", "ana@acme.co.uk", null)).toBe(true);
    expect(await ok("US", "joesplumbing@gmail.com", null)).toBe(true);
    expect(await ok("United States", "ann@yahoo.com", null)).toBe(true);
    expect(await ok("GB", "joesplumbing@gmail.com", null)).toBe(false);
    expect(await ok("DE", "anna@gmx.de", null)).toBe(false);
    expect(await ok("CA", "bob@hotmail.com", "opted_in")).toBe(true);
    expect(await ok(null, "who@outlook.com", null)).toBe(false);
  });
});
