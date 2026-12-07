// Published landing pages as static files (landing-static.ts): the document around the page, the forms' settings for
// the relay, and the CSS picker that keeps only the rules a page uses.
import { describe, expect, it } from "vitest";
import { familyNames, formsManifest, pageDocument, pickCss, selectorUsed, splitSelectors, type FontFace } from "./landing-static";

describe("pageDocument", () => {
  it("escapes the title and description, links only relative files and sets the theme colour", () => {
    const html = pageDocument({ title: `Spring <sale> & "more"`, description: "Big savings", siteName: "Acme", themeColor: "#2f3c29", body: "<main>Hi</main>", css: "_a/abc.css" });
    expect(html).toContain("<title>Spring &lt;sale&gt; &amp; &quot;more&quot;</title>");
    expect(html).toContain(`<meta name="description" content="Big savings">`);
    expect(html).toContain(`<meta name="theme-color" content="#2f3c29">`);
    expect(html).toContain(`<link rel="stylesheet" href="_a/abc.css">`);
    expect(html).toContain(`<script src="_a/climbos-page.js" defer></script>`);
    expect(html).not.toMatch(/(href|src)="\//);
    expect(pageDocument({ title: "x", siteName: "y", themeColor: "red", body: "", css: null })).not.toContain("theme-color");
  });
});

describe("formsManifest", () => {
  it("lists each lead form's fields, marketing box and thank-you, also inside columns", () => {
    const data = {
      root: { props: {} },
      content: [
        { type: "Hero", props: { id: "h" } },
        { type: "LeadForm", props: { id: "lead", showName: true, showPhone: false, showMessage: true, marketingText: "News from {business}", successMessage: " Thanks! " } },
        { type: "Columns", props: { id: "c", one: [{ type: "LeadForm", props: { id: "small", showPhone: true, marketingText: "  ", successMessage: "" } }] } },
      ],
    };
    expect(formsManifest(data as never)).toEqual({
      lead: { fields: ["email", "name", "message"], marketing: true, success: "Thanks!" },
      small: { fields: ["email", "phone"], marketing: false, success: "Thanks, we'll be in touch soon." },
    });
  });
});

describe("pickCss", () => {
  const on = new Set([".a", ".b", ".group .x", "[hidden]"]);
  const matches = (s: string) => on.has(s);

  it("splits selector lists on top-level commas only", () => {
    expect(splitSelectors(`.a, :is(.b, .c), [data-x="1,2"]`)).toEqual([".a", ":is(.b, .c)", `[data-x="1,2"]`]);
    expect(familyNames(`"Inter", 'Inter Fallback', system-ui`)).toEqual(["Inter", "Inter Fallback", "system-ui"]);
  });

  it("keeps rules for what the page has, with hover and pseudo-elements, and the base rules", () => {
    expect(selectorUsed(".a:hover", matches)).toBe(true);
    expect(selectorUsed(".group:hover .x", matches)).toBe(true);
    expect(selectorUsed(".b::placeholder", matches)).toBe(true);
    expect(selectorUsed(".nope", matches)).toBe(false);
    expect(selectorUsed("*, ::before, ::after", matches)).toBe(true);
    expect(selectorUsed(":root, :host", matches)).toBe(true);
    expect(selectorUsed(".nope, .a", matches)).toBe(true);
    // querySelector can't read it: kept rather than losing styling.
    expect(selectorUsed(".weird", () => { throw new Error("bad"); })).toBe(true);
  });

  it("keeps groups with a kept rule inside, sets fonts aside and drops imports", () => {
    const rules = [
      { cssText: "@import url(x.css);" },
      { cssText: `@font-face { font-family: "Inter"; src: url("/media/inter.woff2") format("woff2"); }` },
      { cssText: ".a { color: red; }", selectorText: ".a" },
      { cssText: ".z { color: blue; }", selectorText: ".z" },
      { cssText: "@media (min-width: 40rem) { .b { margin: 0; } .z { margin: 1px; } }", cssRules: [{ cssText: ".b { margin: 0; }", selectorText: ".b" }, { cssText: ".z { margin: 1px; }", selectorText: ".z" }] },
      { cssText: "@media print { .z { display: none; } }", cssRules: [{ cssText: ".z { display: none; }", selectorText: ".z" }] },
      { cssText: "@property --tw-x { syntax: '*'; inherits: false; }" },
    ];
    const fonts: FontFace[] = [];
    const css = pickCss(rules, matches, fonts);
    expect(css).toBe(".a { color: red; }\n@media (min-width: 40rem) {\n.b { margin: 0; }\n}\n@property --tw-x { syntax: '*'; inherits: false; }");
    expect(fonts).toEqual([{ cssText: rules[1]!.cssText, family: "Inter", urls: ["/media/inter.woff2"] }]);
  });
});
