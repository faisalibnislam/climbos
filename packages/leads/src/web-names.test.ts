import { describe, expect, it } from "vitest";
import { companyNameFromTitle, nameFromDomain } from "./web-discovery";

const dallas = { place: "Dallas, TX" };

describe("company names from search results", () => {
  it("skips title parts that are only the place", () => {
    expect(companyNameFromTitle("Dallas, TX | Rivera Freight", "riverafreight.com", dallas)).toBe("Rivera Freight");
    expect(companyNameFromTitle("Dallas", "lonestarlogistics.com", dallas)).toBe("Lonestar Logistics");
    expect(companyNameFromTitle("Dallas, Texas", "lonestarlogistics.com", dallas)).toBe("Lonestar Logistics");
  });

  it("skips SEO taglines and builds the name from the domain instead", () => {
    expect(companyNameFromTitle("Logistics Services in Dallas, TX, and the Surrounding Areas", "riverafreight.com", dallas)).toBe("Rivera Freight");
    expect(companyNameFromTitle("Freight Shipping & 3PL Services in Dallas | Blue Nova Logistics", "bluenovalogistics.com", dallas)).toBe("Blue Nova Logistics");
  });

  it("prefers the part the domain spells, wherever it is", () => {
    expect(companyNameFromTitle("Contact Us - Werner Enterprises", "werner.com", dallas)).toBe("Werner Enterprises");
    expect(companyNameFromTitle("Home | Acme Logistics Group", "acmelogisticsgroup.com", dallas)).toBe("Acme Logistics Group");
    expect(companyNameFromTitle("Trusted Movers Near You - Two Brothers Moving", "twobrothersmoving.com", dallas)).toBe("Two Brothers Moving");
  });

  it("keeps names that were already right", () => {
    expect(companyNameFromTitle("Acme Software | Custom apps for retailers", "acme-software.com")).toBe("Acme Software");
    expect(companyNameFromTitle("Welcome to Corner Bakery – Fresh bread daily", "cornerbakery.co.uk")).toBe("Corner Bakery");
    expect(companyNameFromTitle("Home", "smile-dental.com")).toBe("Smile Dental");
    expect(companyNameFromTitle("Dallas Freight Forwarder Inc | Air & Ocean", "dallasfreightforwarder.com", dallas)).toBe("Dallas Freight Forwarder Inc");
  });
});

describe("real Dallas search titles", () => {
  it("skips service lists and generic phrases, and drops the place from a name", () => {
    expect(companyNameFromTitle("Dallas, TX - Global Logistics, Freight, Cargo", "logisticsplus.com", dallas)).toBe("Logistics Plus");
    expect(companyNameFromTitle("Dallas Freight Forwarder", "aitworldwide.com", dallas)).toBe("AIT Worldwide");
    expect(companyNameFromTitle("Averitt Dallas, TX | Trucking, Freight & Logistics", "averitt.com", dallas)).toBe("Averitt");
    expect(companyNameFromTitle("Logistics Company in Dallas, Texas", "omnilogistics.com", dallas)).toBe("Omni Logistics");
    expect(companyNameFromTitle("Dallas Freight Forwarder with a Strategic Location in the Texas Triangle", "dimerco.com", dallas)).toBe("Dimerco");
  });

  it("keeps a trailing Co, which is also a state code", () => {
    expect(companyNameFromTitle("Lone Star Freight Co | Dallas", "lonestarfreight.com", dallas)).toBe("Lone Star Freight Co");
  });
});

describe("names from domains", () => {
  it("splits hyphens and known business words", () => {
    expect(nameFromDomain("acme-freight.com")).toBe("Acme Freight");
    expect(nameFromDomain("riverafreight.com")).toBe("Rivera Freight");
    expect(nameFromDomain("www.acmelogisticsgroup.com")).toBe("Acme Logistics Group");
    expect(nameFromDomain("ltl-carriers.com")).toBe("LTL Carriers");
    expect(nameFromDomain("smithcpa.com")).toBe("Smithcpa");
    expect(nameFromDomain("zz.com")).toBe("Zz");
    expect(nameFromDomain("aitworldwide.com")).toBe("AIT Worldwide");
    expect(nameFromDomain("logisticsplus.com")).toBe("Logistics Plus");
    expect(nameFromDomain("craneww.com")).toBe("Crane WW");
  });
});
