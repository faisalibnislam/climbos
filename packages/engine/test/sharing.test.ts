import { expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run;
const brand: E.Brand = { company: "Acme Studio", color: "#225588", website: "acme.example", footer: "Acme Studio, Berlin" };

test("a report can leave parts out, but always says how it was made", () => {
  const all = E.reportHtml(run), some = E.reportHtml(run, { parts: ["findings"] });
  expect(all).toContain('id="visitors"');
  expect(some).toContain('id="findings"');
  expect(some).not.toContain('id="visitors"');
  expect(some).not.toContain('id="technical-checks"');
  expect(some).toContain('id="how-this-was-made"');
  expect(E.cleanParts(["visitors", "made-up", "findings"])).toEqual(["findings", "visitors"]);
  expect(E.cleanParts([])).toBeUndefined();
  expect(E.cleanParts([...E.REPORT_PARTS])).toBeUndefined();
});

test("slides: one self-contained deck, white-labelled when branded", () => {
  const plain = E.slidesHtml(run), branded = E.slidesHtml(run, { brand });
  expect(plain).toContain("Made with climbOS");
  expect(plain).not.toMatch(/<script/i);
  expect(plain.match(/class="slide /g)!.length).toBeGreaterThan(4);
  expect(plain).toContain("How this was made");
  expect(branded).toContain("Acme Studio");
  expect(branded.toLowerCase()).not.toContain("climbos");
  expect(branded).not.toContain("Claude");
  const short = E.slidesHtml(run, { parts: ["technical"] });
  expect(short).toContain("Technical checks");
  expect(short).not.toContain("Fix these first");
});
