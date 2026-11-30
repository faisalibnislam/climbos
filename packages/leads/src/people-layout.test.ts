import { describe, expect, it } from "vitest";
import { extractPage, looksLikeName } from "./extract";
import { splitName } from "./names";

// A person as Elementor lays them out (greengen.com/leadership/): image, a heading with the
// name, a paragraph with the title, inside generic columns with no team classes.
const elementorPerson = (name: string, role: string) => `
  <div class="elementor-column elementor-col-33"><div class="elementor-widget-wrap">
    <div class="elementor-widget elementor-widget-image"><div class="elementor-widget-container"><img src="x.webp" alt=""></div></div>
    <div class="elementor-widget elementor-widget-heading"><div class="elementor-widget-container">
      <h2 class="elementor-heading-title"><a href="#elementor-action">${name} </a></h2></div></div>
    <div class="elementor-widget elementor-widget-text-editor"><div class="elementor-widget-container"><p>${role}</p></div></div>
  </div></div>`;
// The image-box widget: h3 title and p description.
const imageBox = (name: string, role: string) => `
  <div class="elementor-image-box-wrapper"><figure><img src="y.webp"></figure><div class="elementor-image-box-content">
    <h3 class="elementor-image-box-title"><a href="#popup">${name}</a></h3><p class="elementor-image-box-description">${role}</p></div></div>`;

const page = (body: string) => `<html><head><title>Leadership</title></head><body>
  <nav><ul><li><a href="/about-us/">About Us</a></li><li><a href="/leadership/">Leadership</a></li></ul></nav>
  <main><h1>Leadership</h1><h2>Founders</h2>${body}</main>
  <footer><p>Home</p><p>Contact Us</p></footer></body></html>`;

describe("people on page-builder sites", () => {
  it("finds names in headings with the job title that follows (GreenGen's leadership page)", () => {
    const html = page(
      elementorPerson("Bradford H. Dockser", "Chief Executive Officer; Co-Founder") +
        elementorPerson("Ric SanDoval", "Executive Vice President + Chief Operating Officer; Co-Founder") +
        elementorPerson("Amir Mortazavi, PhD", "Director, Systems Engineering + Artificial Intelligence") +
        elementorPerson("Katie O’Shea", "Director, Marketing") +
        elementorPerson("Mandy Lam, CPA", "Chief Financial Officer") +
        elementorPerson("Mark Krog", "Vice President, Public Sector") +
        imageBox("Gov. Chet Culver", "Senior Advisor") +
        imageBox("Dominic Ramos-Ruiz", "Senior Advisor") +
        imageBox("Ret. Lt. Gen. Omar J. Jones IV", "Advisory Board Chair") +
        imageBox("Col. Rick Gonder (USA Retired), PMP", "Senior Advisor"),
    );
    const people = extractPage(html, "https://greengen.com/leadership/", "US").people;
    expect(people.map((p) => `${p.name} | ${p.role}`)).toEqual([
      "Bradford H. Dockser | Chief Executive Officer; Co-Founder",
      "Ric SanDoval | Executive Vice President + Chief Operating Officer; Co-Founder",
      "Amir Mortazavi | Director, Systems Engineering + Artificial Intelligence",
      "Katie O’Shea | Director, Marketing",
      "Mandy Lam | Chief Financial Officer",
      "Mark Krog | Vice President, Public Sector",
      "Chet Culver | Senior Advisor",
      "Dominic Ramos-Ruiz | Senior Advisor",
      "Omar J. Jones IV | Advisory Board Chair",
      "Rick Gonder | Senior Advisor",
    ]);
  });

  it("never turns ordinary headings into people", () => {
    const services = page(`
      <h2>Energy Efficiency</h2><p>We cut energy use across portfolios.</p>
      <h2>Data Centers</h2><p>Director-level reporting for every site.</p>
      <h3>Public Sector</h3><p>Chief among our clients are cities.</p>
      <h3>Green Building</h3><p>Senior Advisor</p>`);
    expect(extractPage(services, "https://greengen.com/expertise/", "US").people).toEqual([]);
    // Two name-and-title pairs on a page that isn't about the team: not enough to trust.
    const two = page(elementorPerson("Jane Doe", "Chief Executive Officer") + elementorPerson("John Roe", "Director, Sales"));
    expect(extractPage(two, "https://acme.com/news/award/", "US").people).toEqual([]);
    expect(extractPage(two, "https://acme.com/about-us/", "US").people.map((p) => p.name)).toEqual(["Jane Doe", "John Roe"]);
  });

  it("reads real names and leaves job titles out", () => {
    expect(looksLikeName("Katie O’Shea")).toBe("Katie O’Shea");
    expect(looksLikeName("Ian McDonald")).toBe("Ian McDonald");
    expect(looksLikeName("Amir Mortazavi, PhD")).toBe("Amir Mortazavi");
    expect(looksLikeName("Gov. Chet Culver")).toBe("Chet Culver");
    expect(looksLikeName("Sammy Davis Jr.")).toBe("Sammy Davis Jr.");
    expect(looksLikeName("Senior Advisor")).toBeNull();
    expect(looksLikeName("Vice President, Public Sector")).toBeNull();
    expect(looksLikeName("Chief Financial Officer")).toBeNull();
    expect(splitName("Omar J. Jones IV")).toMatchObject({ first: "Omar", last: "Jones" });
    expect(splitName("Sammy Davis Jr.")).toMatchObject({ first: "Sammy", last: "Davis" });
    expect(splitName("Col. Rick Gonder (USA Retired), PMP")).toMatchObject({ first: "Rick", last: "Gonder" });
  });
});
