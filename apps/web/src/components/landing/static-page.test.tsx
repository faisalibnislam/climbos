// @vitest-environment jsdom
// A published page's static HTML (static-page.tsx): rendered with the editor's own blocks, the lead form as a plain
// HTML form for the relay's page script, the consent wording filled in, and the files named by their content.
import { beforeAll, describe, expect, it, vi } from "vitest";

// The live form's server action (the static form never calls it).
vi.mock("@/app/page-actions", () => ({ submitLandingForm: async () => ({}) }));

// Puck's editor parts (loaded with <Render>) expect a browser's ResizeObserver; jsdom has none.
let buildStaticPage: typeof import("./static-page").buildStaticPage;
let renderPageBody: typeof import("./static-page").renderPageBody;
beforeAll(async () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  ({ buildStaticPage, renderPageBody } = await import("./static-page"));
});

const data = {
  root: { props: {} },
  content: [
    { type: "Hero", props: { id: "hero", headline: "Spring sale", subheadline: "", eyebrow: "", primaryLabel: "", primaryHref: "", secondaryLabel: "", secondaryHref: "", imageUrl: "", imageAlt: "", align: "left", tone: "light" } },
    {
      type: "LeadForm",
      props: { id: "lead", heading: "Get in touch", intro: "", showName: true, showPhone: false, showMessage: false, buttonLabel: "Send", consentText: "I agree to {business} contacting me.", marketingText: "News from {business}, {address}.", privacyUrl: "https://acme.example/privacy", successMessage: "Thanks!", tone: "muted" },
    },
  ],
};
const input = { data: data as never, seo: { title: "Spring", seo_title: null, seo_description: "Save now", theme_color: "#2f3c29" }, workspaceName: "Acme", senderName: "Acme Ltd", postalAddress: "1 High St", ws: "acme", page: "spring" };

describe("static page", () => {
  it("renders the blocks and a plain form for the relay, with the consent wording and footer", () => {
    const body = renderPageBody(input);
    expect(body).toContain("Spring sale");
    expect(body).toMatch(/<form data-climbos-form=""[^>]* method="post"/);
    expect(body).toContain('name="block" value="lead"');
    expect(body).toContain('name="_t"');
    expect(body).toContain('name="company_website"');
    expect(body).toContain("I agree to Acme Ltd contacting me.");
    expect(body).toContain("News from Acme Ltd, 1 High St.");
    expect(body).toContain("data-climbos-thanks");
    expect(body).not.toContain("javascript:");
    expect(body).not.toContain('name="ws"');
  });

  it("builds the document with its stylesheet as a hashed file and the forms' settings", async () => {
    const style = document.createElement("style");
    style.textContent = ".bg-white { background: #fff } .unused-class { color: red }";
    document.head.appendChild(style);
    const page = await buildStaticPage(input);
    const css = page.assets.find((a) => a.name.endsWith(".css"))!;
    expect(css.name).toMatch(/^[a-f0-9]{24}\.css$/);
    const text = atob(css.data);
    expect(text).toContain(".bg-white");
    expect(text).not.toContain(".unused-class");
    expect(page.html).toContain(`href="_a/${css.name}"`);
    expect(page.html).toContain("<title>Spring</title>");
    expect(page.forms).toEqual({ lead: { fields: ["email", "name"], marketing: true, success: "Thanks!" } });
  });
});
