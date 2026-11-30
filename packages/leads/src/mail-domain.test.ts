import { describe, expect, it } from "vitest";
import { inferEmailPattern } from "./pattern";
import { mailDomainFor, parentDomains, type MxResolver } from "./verify";
import { findPersonEmail } from "./waterfall";

// sps.nyu.edu is NYU's School of Professional Studies website; it takes no mail, nyu.edu does.
const mx: Record<string, { exchange: string; priority: number }[]> = {
  "nyu.edu": [{ exchange: "mxa-00256a01.gslb.pphosted.com", priority: 10 }],
  "sps.nyu.edu": [],
  "acme.com": [{ exchange: "mx.acme.com", priority: 10 }],
  "acme.co.uk": [{ exchange: "mx.acme.co.uk", priority: 10 }],
};
const resolveMx: MxResolver = async (d) => {
  if (d in mx) return mx[d]!;
  throw Object.assign(new Error("no domain"), { code: "ENOTFOUND" });
};

describe("the domain people get email at", () => {
  it("walks up to the registrable domain, never to a country's second level", () => {
    expect(parentDomains("sps.nyu.edu")).toEqual(["nyu.edu"]);
    expect(parentDomains("www.a.b.acme.com")).toEqual(["b.acme.com", "acme.com"]);
    expect(parentDomains("shop.acme.co.uk")).toEqual(["acme.co.uk"]);
    expect(parentDomains("acme.co.uk")).toEqual([]);
    expect(parentDomains("acme.com")).toEqual([]);
  });

  it("uses the parent domain only when the website's own takes no mail", async () => {
    expect(await mailDomainFor("sps.nyu.edu", { resolveMx })).toBe("nyu.edu");
    expect(await mailDomainFor("www.acme.com", { resolveMx })).toBe("acme.com");
    expect(await mailDomainFor("shop.acme.co.uk", { resolveMx })).toBe("acme.co.uk");
    expect(await mailDomainFor("nowhere.example", { resolveMx })).toBe("nowhere.example");
    // A failed lookup isn't proof of no mail: keep the website's domain.
    expect(await mailDomainFor("sps.nyu.edu", { resolveMx: async () => Promise.reject(new Error("timeout")) })).toBe("sps.nyu.edu");
  });

  it("guesses a person's address at the parent domain (Karen Krahulik at NYU SPS)", async () => {
    const r = await findPersonEmail(
      { name: { first: "Karen", last: "Krahulik" }, fullName: "Karen Christel Krahulik", websiteEmail: null, linkedin: null, companyName: "NYU SPS", domain: "sps.nyu.edu" },
      { pattern: null, resolveMx },
    );
    expect(r.email).toMatchObject({ address: "karen.krahulik@nyu.edu", status: "unverified" });
    expect(r.log.find((l) => l.source === "pattern")?.note).toContain("sps.nyu.edu takes no email, so addresses use nyu.edu.");
  });

  it("learns the pattern from addresses at the parent domain", () => {
    const p = inferEmailPattern(
      [
        { name: "Jane Doe", email: "jane.doe@nyu.edu" },
        { name: "John Smith", email: "john.smith@nyu.edu" },
        { name: "Ann Lee", email: "ann.lee@gmail.com" },
      ],
      "sps.nyu.edu",
    );
    expect(p?.pattern).toBe("first.last");
  });
});
