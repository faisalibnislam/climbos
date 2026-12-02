// What the assistant knows about the page on screen: the route's record, and the selection a list page publishes.
import { describe, expect, it } from "vitest";
import { clearAssistantSelection, contextFromRoute, currentPageContext, pageText, publishAssistantSelection, suggestionsFor } from "./page-context";

const ID = "11111111-1111-4111-8111-111111111111";

describe("page context", () => {
  it("reads the workspace, area and open record from the route", () => {
    const c = contextFromRoute(`/app/acme/leads/companies/${ID}?tab=intel`);
    expect(c).toMatchObject({ slug: "acme", area: "leads", title: "Company", record: { type: "company", id: ID } });
    expect(suggestionsFor(c)).toContain("Why is this company hot?");
    expect(contextFromRoute("/admin/directory/duplicates")).toMatchObject({ slug: null, area: "admin", title: "Admin › Directory" });
  });

  it("adds a list page's selection for that route only, and forgets it", () => {
    publishAssistantSelection("/app/acme/leads/companies", { selection: { type: "company", ids: ["a", "b"] }, visible: { type: "company", ids: ["a", "b", "c"] } });
    const c = currentPageContext("/app/acme/leads/companies?sort=score");
    expect(c.selection?.ids).toEqual(["a", "b"]);
    expect(pageText(c)).toBe("Page: Companies (/app/acme/leads/companies)\nSelected: 2 companies: a, b\nVisible: 3 companies: a, b, c");
    expect(suggestionsFor(c)[0]).toBe("Enrich the 2 selected companies");
    expect(currentPageContext("/app/acme/leads/contacts").selection).toBeNull();
    clearAssistantSelection("/app/acme/leads/companies");
    expect(currentPageContext("/app/acme/leads/companies").selection).toBeNull();
  });

  it("reads Signals' view and a company's tab from the address", () => {
    expect(contextFromRoute("/app/acme/leads/signals?view=intent")).toMatchObject({ route: "/app/acme/leads/signals", title: "Buying intent", view: "intent" });
    expect(contextFromRoute("/app/acme/leads/signals?view=tenders").title).toBe("Tenders");
    expect(contextFromRoute("/app/acme/leads/signals")).toMatchObject({ title: "Signals", view: null });
    expect(contextFromRoute(`/app/acme/leads/companies/${ID}?tab=technologies`)).toMatchObject({ record: { type: "company", id: ID }, view: "technologies" });
  });
});
