import { describe, expect, it } from "vitest";
import { currencyFromLocations, currencySymbol } from "./currency";

describe("workspace currency", () => {
  it("reads the country from business profile locations", () => {
    expect(currencyFromLocations(["Leeds, UK"])).toBe("GBP");
    expect(currencyFromLocations(["Austin, United States"])).toBe("USD");
    expect(currencyFromLocations(["Berlin, Germany"])).toBe("EUR");
    expect(currencyFromLocations(["Somewhere"])).toBeNull();
    expect(currencyFromLocations(null)).toBeNull();
  });
  it("gives a short symbol for labels", () => {
    expect(currencySymbol("GBP")).toBe("£");
    expect(currencySymbol("USD")).toBe("$");
    expect(currencySymbol("EUR")).toBe("€");
  });
});
