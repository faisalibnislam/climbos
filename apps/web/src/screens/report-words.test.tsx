// A Page report says readers where a website report says visitors.
import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Run } from "@climbos/engine";
import { Chart, Groups } from "./report";

const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
// The analyst's own notes are the report's data, written in the run's words; they are left out so only climbOS's sentences are checked.
const site = example.run, page = { ...site, analysis: { ...site.analysis!, groupNotes: [] }, setup: { ...site.setup, url: "https://scene.climbos.invalid/", subject: { type: "page" as const, title: "Menu", text: "Soups", files: [], fields: {} } } };

test("the Groups tab of a page report talks about readers", () => {
  const out = renderToStaticMarkup(<Groups run={page} />);
  expect(out).toContain(">Readers<");
  expect(out).not.toMatch(/\bvisitors?\b/i);
});

test("the Groups tab of a website report is unchanged", () => {
  const out = renderToStaticMarkup(<Groups run={site} />);
  expect(out).toContain(">Visitors<");
  expect(out).toContain("Problem exits are visitors who left");
});

test("the five lines keep the space inside their border: the engine's own reset comes before it", () => {
  const css = renderToStaticMarkup(<Chart html="" />), reset = css.lastIndexOf(".rf dl"), box = css.lastIndexOf(".rf .rf-exec dl{");
  expect(box).toBeGreaterThan(reset);
  expect(css.slice(box)).toMatch(/^\.rf \.rf-exec dl\{margin:14px 0 0;padding:4px 18px\}/);
});
