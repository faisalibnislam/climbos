import { describe, expect, it } from "vitest";
import { cleanWebsite, domainOf, parseMoney, validDay } from "./crm-input";

describe("CRM form input", () => {
  it("cleans websites and domains", () => {
    expect(cleanWebsite("acme.co.uk")).toBe("https://acme.co.uk");
    expect(cleanWebsite("  ")).toBeNull();
    expect(domainOf("https://www.Acme.co.uk/about")).toBe("acme.co.uk");
    expect(domainOf("not a site")).toBeNull();
  });
  it("reads money in minor units", () => {
    expect(parseMoney("£1,200.50")).toBe(120050);
    expect(parseMoney("")).toBe(0);
    expect(parseMoney("$90")).toBe(9000);
    expect(parseMoney("twelve")).toBeNull();
    expect(parseMoney("-5")).toBeNull();
  });
  it("accepts only real days", () => {
    expect(validDay("2026-12-15")).toBe(true);
    expect(validDay("2026-02-30")).toBe(false);
    expect(validDay("15/12/2026")).toBe(false);
  });
});
