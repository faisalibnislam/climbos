import { describe, expect, it } from "vitest";
import { leadsFirst } from "./overview-order";

describe("leadsFirst: what leads the Overview", () => {
  it("B2B, software and agencies open with leads", () => {
    for (const m of ["b2b", "saas", "agency"]) expect(leadsFirst({ business_model: m })).toBe(true);
  });
  it("shops and local businesses keep the website check first", () => {
    expect(leadsFirst({ business_model: "ecommerce" })).toBe(false);
    expect(leadsFirst({ business_model: "local_services", profile: { icp: { models: ["b2b"] } } })).toBe(false);
  });
  it("otherwise the business profile's who-buys decides", () => {
    expect(leadsFirst({ business_model: "other", profile: { icp: { models: ["b2b", "manufacturer"] } } })).toBe(true);
    expect(leadsFirst({ business_model: null, profile: { icp: { models: ["b2b", "b2c"] } } })).toBe(false);
    expect(leadsFirst({ business_model: null, profile: { icp: { models: [] } } })).toBe(false);
    expect(leadsFirst(null)).toBe(false);
  });
});
