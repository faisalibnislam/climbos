// @vitest-environment jsdom
// The company profile on the company page (feat/ai-profiles): values by their
// labels, "From their website" or "AI-inferred", sources one click away with
// the quote and a link, held-back fields said, and the compact Overview card.
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { CompanyProfile } from "@climbos/leads/profile-types";
import { ProfileCard, valueLabel } from "./profile-card";

afterEach(cleanup);

const profile: CompanyProfile = {
  version: "profile:v1",
  at: "2026-12-01T10:00:00Z",
  url: "https://roofline.test/",
  pages: [
    { url: "https://roofline.test/", kind: "home" },
    { url: "https://roofline.test/services", kind: "services" },
  ],
  fields: {
    summary: { items: [{ value: "Roofline repairs roofs for homeowners in West Yorkshire.", url: "https://roofline.test/", quote: "fixing roofs for homeowners across West Yorkshire" }], confidence: 0.6, method: "qwen", model: "qwen3-1.7b", stated: false },
    business_model: { items: [{ value: "contractor_trades", url: "https://roofline.test/", quote: "We are a roofing contractor." }], confidence: 0.8, method: "rules", model: null, stated: true },
    sells: {
      items: [
        { value: "flat roof repairs", url: "https://roofline.test/services", quote: "Flat roof repairs for homes." },
        { value: "chimney repairs", url: "https://roofline.test/services", quote: "Chimney repairs done safely." },
      ],
      confidence: 0.6,
      method: "qwen",
      model: "qwen3-1.7b",
      stated: false,
    },
    certifications: { items: [{ value: "ISO 9001", url: "https://roofline.test/", quote: "Roofline is ISO 9001 certified for quality management." }], confidence: 0.85, method: "rules", model: null, stated: true },
    languages: { items: [{ value: "en", url: "https://roofline.test/", quote: '<html lang="en">' }], confidence: 0.95, method: "rules", model: null, stated: true },
  },
  held: ["industries_served", "markets"],
  tier: "16gb",
  ms: 2400,
};

describe("ProfileCard", () => {
  it("shows each field by its label with whether the page says it or a model read it", () => {
    render(<ProfileCard profile={profile} />);
    const model = screen.getByText("Business model").closest("[data-field]") as HTMLElement;
    expect(within(model).getByText("Contractor")).toBeTruthy();
    expect(within(model).getByText("From their website")).toBeTruthy();
    const sells = screen.getByText("What they sell").closest("[data-field]") as HTMLElement;
    expect(within(sells).getByText("flat roof repairs, chimney repairs")).toBeTruthy();
    expect(within(sells).getByText("AI-inferred")).toBeTruthy();
    expect(screen.getByText("English")).toBeTruthy();
  });

  it("opens the sources in one click: the quote, the page and the model", async () => {
    render(<ProfileCard profile={profile} />);
    const sells = screen.getByText("What they sell").closest("[data-field]") as HTMLElement;
    expect(within(sells).queryByText("Flat roof repairs for homes.")).toBeNull();
    await userEvent.click(within(sells).getByRole("button", { name: "Sources (2)" }));
    expect(within(sells).getByText("Flat roof repairs for homes.").tagName).toBe("Q");
    const links = within(sells).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://roofline.test/services", "https://roofline.test/services"]);
    expect(links[0]!.getAttribute("target")).toBe("_blank");
    expect(within(sells).getAllByText("qwen3-1.7b, 60% sure")).toHaveLength(2);
    await userEvent.click(within(sells).getByRole("button", { name: "Hide sources" }));
    expect(within(sells).queryByText("Flat roof repairs for homes.")).toBeNull();
  });

  it("says when it was read and which fields were held back", () => {
    render(<ProfileCard profile={profile} />);
    expect(screen.getByText(/from 2 pages\. Held back below the quality bar: industries served, markets served\./)).toBeTruthy();
  });

  it("the compact card shows the summary, model and what they sell only", () => {
    render(<ProfileCard profile={profile} compact />);
    expect(screen.getByText("Summary")).toBeTruthy();
    expect(screen.queryByText("Certifications")).toBeNull();
    expect(screen.queryByText(/Held back/)).toBeNull();
  });

  it("says so when there's no profile yet", () => {
    render(<ProfileCard profile={null} />);
    expect(screen.getByText(/No profile yet/)).toBeTruthy();
  });

  it("labels enum values for people", () => {
    expect(valueLabel("industries_served", "finance_insurance")).toBe("Finance and insurance");
    expect(valueLabel("audience", "b2b")).toBe("Businesses (B2B)");
    expect(valueLabel("sizes", "mid_market")).toBe("Mid-sized companies");
  });
});
