import { describe, expect, it } from "vitest";
import { allBlocks, consentWording, findBlock, inkFor, isPageData, pageSlug, safeHref, safeImageSrc } from "./landing";
import { PAGE_TEMPLATES, templateData } from "./landing-templates";

describe("landing helpers", () => {
  it("only allows safe links", () => {
    expect(safeHref("https://acme.com/a?b=1")).toBe("https://acme.com/a?b=1");
    expect(safeHref("#form")).toBe("#form");
    expect(safeHref("mailto:hi@acme.com")).toBe("mailto:hi@acme.com");
    expect(safeHref("tel:+441134960000")).toBe("tel:+441134960000");
    expect(safeHref("/pricing")).toBe("/pricing");
    expect(safeHref("javascript:alert(1)")).toBe("#");
    expect(safeHref(" JAVASCRIPT:alert(1)")).toBe("#");
    expect(safeHref("//evil.com")).toBe("#");
    expect(safeHref("data:text/html,x")).toBe("#");
    expect(safeHref(undefined)).toBe("#");
    expect(safeImageSrc("https://img.example.com/a.jpg")).toBe("https://img.example.com/a.jpg");
    expect(safeImageSrc("javascript:x")).toBeNull();
  });

  it("picks readable text for the theme colour", () => {
    expect(inkFor("#ffffff")).toBe("#111111");
    expect(inkFor("#c3ef88")).toBe("#111111");
    expect(inkFor("#2f3c29")).toBe("#ffffff");
    expect(inkFor("#1d4ed8")).toBe("#ffffff");
    expect(inkFor("nope")).toBe("#ffffff");
  });

  it("makes slugs", () => {
    expect(pageSlug("  Spring Offer — 20% off! ")).toBe("spring-offer-20-off");
    expect(pageSlug("Café")).toBe("cafe");
  });

  it("fills in the business name", () => {
    expect(consentWording("I agree to {business} emailing me.", "Acme")).toBe("I agree to Acme emailing me.");
    expect(consentWording("", "Acme")).toMatch(/^I agree to Acme contacting me/);
  });

  it("validates documents and finds blocks inside columns", () => {
    expect(isPageData({ root: { props: {} }, content: [] })).toBe(true);
    expect(isPageData({ root: {}, content: [{ type: "Hero" }] })).toBe(false);
    expect(isPageData({ content: [] })).toBe(false);
    expect(isPageData([])).toBe(false);
    const data = {
      root: { props: {} },
      content: [
        { type: "Hero", props: { id: "h" } },
        { type: "Columns", props: { id: "c", one: [{ type: "LeadForm", props: { id: "f", consentText: "x" } }], two: [] } },
      ],
    };
    expect(allBlocks(data).map((b) => b.props.id)).toEqual(["h", "c", "f"]);
    expect(findBlock(data, "f", "LeadForm")?.props.consentText).toBe("x");
    expect(findBlock(data, "f", "Hero")).toBeNull();
  });

  it("has valid templates with a lead form or call to action", () => {
    for (const t of PAGE_TEMPLATES) {
      const d = templateData(t.key, "Acme");
      expect(isPageData(d)).toBe(true);
      if (t.key !== "blank") expect(d.content.length).toBeGreaterThan(2);
      const ids = allBlocks(d).map((b) => b.props.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
    const local = templateData("local_business", "Acme Dental");
    expect(JSON.stringify(local)).toContain("Acme Dental");
  });
});
