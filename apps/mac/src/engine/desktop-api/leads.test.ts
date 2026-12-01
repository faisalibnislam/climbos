import { describe, expect, it } from "vitest";
import { leadsApi } from "./leads";

const db = (available: boolean) => ({
  query: async (text: string) => {
    expect(text).toContain("platform_secrets");
    expect(text).not.toMatch(/\bvalue\b|secret_value|ciphertext/);
    return { rows: [{ available }], fields: [], affectedRows: 0 };
  },
});

describe("leadsApi", () => {
  it("leaves other paths alone", async () => {
    expect(await leadsApi("GET", "/__climbos/team", undefined, { db: db(true) as never })).toBeNull();
  });
  it("says whether paid lookups are available, never the key", async () => {
    expect(await leadsApi("GET", "/__climbos/leads/paid-lookups", undefined, { db: db(true) as never })).toEqual({ status: 200, body: { available: true } });
    expect(await leadsApi("GET", "/__climbos/leads/paid-lookups", undefined, { db: db(false) as never })).toEqual({ status: 200, body: { available: false } });
  });
  it("answers 404 for unknown leads paths", async () => {
    expect((await leadsApi("POST", "/__climbos/leads/nope", {}, { db: db(true) as never }))?.status).toBe(404);
  });
});
