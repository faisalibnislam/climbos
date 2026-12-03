import { describe, expect, it } from "vitest";
import { gettingStarted, profileReady } from "./getting-started";

const none = { siteChecked: false, leads: 0, mailboxes: 0, campaignsSent: 0 };

describe("gettingStarted", () => {
  it("puts leads before the website check for a business that sells to businesses", () => {
    const steps = gettingStarted("acme", { ...none, profile: { website_url: "https://acme.test", business_model: "b2b" } });
    expect(steps.map((s) => s.key)).toEqual(["profile", "leads", "mailbox", "campaign", "site"]);
    expect(steps.find((s) => s.key === "leads")!.why).toBe("You sell to businesses, so the right people come first.");
  });
  it("puts the website first for a shop or local business", () => {
    const steps = gettingStarted("acme", { ...none, profile: { website_url: "https://shop.test", business_model: "ecommerce" } });
    expect(steps.map((s) => s.key)).toEqual(["profile", "site", "leads", "mailbox", "campaign"]);
    expect(steps[1]!.why).toBe("It's where your customers find you, so it comes first.");
  });
  it("marks each step done from what the workspace has", () => {
    const steps = gettingStarted("acme", { profile: { goal: "More demos", business_model: "saas" }, siteChecked: true, leads: 12, mailboxes: 0, campaignsSent: 0 });
    expect(Object.fromEntries(steps.map((s) => [s.key, s.done]))).toEqual({ profile: true, site: true, leads: true, mailbox: false, campaign: false });
  });
  it("is empty once everything is done, so the card disappears", () => {
    expect(gettingStarted("acme", { profile: { goal: "x", business_model: "b2b" }, siteChecked: true, leads: 1, mailboxes: 1, campaignsSent: 1 })).toEqual([]);
  });
  it("needs a website or goal and who they sell to before the profile counts", () => {
    expect(profileReady(null)).toBe(false);
    expect(profileReady({ website_url: "https://a.test" })).toBe(false);
    expect(profileReady({ website_url: "https://a.test", profile: { icp: { models: ["b2b"] } } })).toBe(true);
    expect(profileReady({ goal: "Grow", business_model: "local_services" })).toBe(true);
  });
});
