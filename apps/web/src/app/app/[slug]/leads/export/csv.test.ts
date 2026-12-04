// The Leads CSV carries each company's and person's owner, lead status and tags as words.
import { describe, expect, it } from "vitest";
import { buildLeadsCsv } from "./csv";

const U = "11111111-1111-4111-8111-111111111111";
const T1 = "22222222-2222-4222-8222-222222222222";
const T2 = "33333333-3333-4333-8333-333333333333";

/** A stand-in client: every read resolves to `rows[name]`, whatever filters are chained. */
function fakeClient(rows: Record<string, unknown[]>) {
  const chain = (name: string) => {
    const result = { data: rows[name] ?? [], error: null };
    const c: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad),
    };
    for (const m of ["select", "eq", "order", "limit", "in", "is"]) c[m] = () => c;
    c.range = (from: number) => Promise.resolve(from === 0 ? result : { data: [], error: null });
    return c;
  };
  return { rpc: (name: string) => chain(name), from: (name: string) => chain(name) } as never;
}

const names = {
  workspace_member_profiles: [{ id: U, full_name: "Grace Hopper", email: "grace@acme.test" }],
  tags: [
    { id: T1, name: "Hot" },
    { id: T2, name: "Event" },
  ],
  suppressions: [],
};

describe("buildLeadsCsv", () => {
  it("adds owner, lead status and tags to companies", async () => {
    const csv = await buildLeadsCsv(
      fakeClient({
        ...names,
        companies_export: [
          { id: "c1", name: "Acme", fit_score: 80, created_at: "2026-12-01", assignee: U, lead_status: "meeting", tag_links: [{ tag_id: T1 }, { tag_id: T2 }] },
          { id: "c2", name: "Beta", fit_score: 10, created_at: "2026-12-01", assignee: null, lead_status: "new", tag_links: [] },
        ],
      }),
      { id: "ws" },
      "companies",
    );
    const [head, acme, beta] = csv.trim().split(/\r?\n/);
    expect(head).toContain("score,owner,lead_status,tags,enriched_at");
    expect(acme).toContain('80,Grace Hopper,Meeting booked,"Event; Hot",');
    expect(beta).toContain("10,,New,,");
  });

  it("adds them to people too", async () => {
    const csv = await buildLeadsCsv(
      fakeClient({
        ...names,
        people_export: [{ id: "p1", full_name: "Ann", email: "ann@buyer.test", consent: "none", created_at: "2026-12-01", companies: { name: "Buyer", domain: "buyer.test" }, assignee: "gone", lead_status: "not_a_fit", tag_links: [{ tag_id: T1 }] }],
      }),
      { id: "ws" },
      "people",
    );
    const [head, ann] = csv.trim().split(/\r?\n/);
    expect(head).toContain("company,owner,lead_status,tags,consent");
    expect(ann).toContain("Buyer,Someone who left,Not a fit,Hot,none");
  });
});
