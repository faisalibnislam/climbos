// A Page test is played on the scene's address. Exports name the page instead, never that address.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import { reportHtml, versusHtml, sideNames } from "../index.ts";
import { slidesHtml } from "../slides.ts";
import type { Run } from "../types.ts";

const SCENE = "https://scene.climbos.invalid/";
const site = (raw as unknown as { run: Run }).run;
const paged = (r: Run): Run => {
  const { site: _site, ...rest } = r;
  return { ...rest, setup: { ...r.setup, url: SCENE, subject: { type: "page", title: "Spring flyer", text: "Come to the fair", files: [], fields: {} } } } as Run;
};

describe("names in exports", () => {
  const run = paged(site), { analysis: _a, ...bare } = run;
  it("a page's report and slides say its title", () => {
    for (const html of [reportHtml(run), reportHtml(bare as Run), slidesHtml(run), slidesHtml(bare as Run)]) {
      expect(html).not.toContain("scene.climbos.invalid");
      expect(html).toContain("Spring flyer");
    }
  });
  it("a comparison names a page by its title too", () => {
    expect(sideNames(run, site, "competitor")[0]).toBe("Spring flyer");
    expect(versusHtml(run, site, "competitor")).not.toContain("scene.climbos.invalid");
  });
  it("a website keeps its own name", () => {
    expect(sideNames(site, site, "competitor")[0]).toBe(new URL(site.setup.url).hostname.replace(/^www\./, ""));
  });
});
