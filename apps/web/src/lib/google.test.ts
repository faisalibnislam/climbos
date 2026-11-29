import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const stored = {
  searchConsoleSites: ["sc-domain:acme.example", "https://www.acme.example/"],
  analyticsProperties: [{ id: "123456789", name: "Acme" }],
  searchConsoleSite: null,
  analyticsProperty: null,
  connectedEmail: "owner@acme.example",
};

describe("chooseGoogleSources", () => {
  it("accepts values Google listed and keeps the rest of the stored settings", async () => {
    const { chooseGoogleSources } = await import("./google");
    const r = chooseGoogleSources(stored, "sc-domain:acme.example", "123456789");
    expect(r).toEqual({ settings: { ...stored, searchConsoleSite: "sc-domain:acme.example", analyticsProperty: "123456789" } });
    expect(chooseGoogleSources(stored, "", "")).toEqual({ settings: { ...stored, searchConsoleSite: null, analyticsProperty: null } });
  });

  it("refuses values that weren't listed or are malformed", async () => {
    const { chooseGoogleSources } = await import("./google");
    expect(chooseGoogleSources(stored, "sc-domain:evil.example", "")).toHaveProperty("error");
    expect(chooseGoogleSources(stored, "", "987")).toHaveProperty("error");
    expect(chooseGoogleSources(stored, "", "123456789/../../x")).toHaveProperty("error");
    expect(chooseGoogleSources({ ...stored, analyticsProperties: [{ id: "1:runReport?x", name: "x" }] }, "", "1:runReport?x")).toHaveProperty("error");
  });
});

describe("analyticsFacts", () => {
  it("refuses a property id that isn't a number before calling Google", async () => {
    const { analyticsFacts } = await import("./google");
    const spy = vi.spyOn(globalThis, "fetch");
    await expect(analyticsFacts("t", "1/../../admin", "2026-01-01", "2026-01-31")).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
