// Confirmed findings on screen: which tests confirm by default, and the tag a finding carries.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Run } from "@climbos/engine";
import { confirmDefault } from "./app";
import { confirmNote, SeenFor, SeenNote, SeenTag } from "./seen-tag";

const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const f = example.run.analysis!.findings[0]!;

describe("confirming findings by default", () => {
  test("only a quick check of a newsletter or cold email", () => {
    expect(confirmDefault("newsletter", "quick")).toBe(true);
    expect(confirmDefault("coldEmail", "quick")).toBe(true);
    expect(confirmDefault("website", "quick")).toBe(false);
    expect(confirmDefault("page", "quick")).toBe(false);
    expect(confirmDefault("newsletter", "full")).toBe(false);
    expect(confirmDefault("coldEmail", "versions")).toBe(false);
  });
});

describe("the Confirm findings note", () => {
  test("says what the second group costs once it is known", () => {
    expect(confirmNote(0.4213)).toBe("3 more simulated people try it, and findings both groups hit are marked. About 45 credits more.");
    expect(confirmNote(null)).toBe("3 more simulated people try it, and findings both groups hit are marked. …");
  });
});

describe("the seen tag", () => {
  test("says which groups hit it, with the reason for hover and screen readers", () => {
    const twice = renderToStaticMarkup(<SeenTag seen={2} />), once = renderToStaticMarkup(<SeenTag seen={1} />);
    expect(twice).toContain("Hit by both groups");
    expect(twice).toContain("A second group of 3 simulated people hit it too. The same AI plays both groups, so this is not proof from real people.");
    expect(once).toContain("Hit by one group");
    expect(once).toContain("Only the first group hit it. Rare problems can still be real.");
  });

  test("shows only on a test with a second group", () => {
    const confirm = { visits: [], findings: [] };
    expect(renderToStaticMarkup(<SeenFor run={{ ...example.run, confirm }} finding={{ ...f, seen: 2 }} />)).toContain("Hit by both groups");
    expect(renderToStaticMarkup(<SeenFor run={{ ...example.run, confirm }} finding={{ ...f, seen: 1 }} />)).toContain("Hit by one group");
    // An older report, or one whose groups couldn't be compared, shows nothing.
    expect(renderToStaticMarkup(<SeenFor run={example.run} finding={{ ...f, seen: 2 }} />)).toBe("");
    expect(renderToStaticMarkup(<SeenFor run={{ ...example.run, confirm }} finding={f} />)).toBe("");
    expect(renderToStaticMarkup(<SeenFor run={{ ...example.run, confirm: { ...confirm, failed: "No" } }} finding={{ ...f, seen: 2 }} />)).toBe("");
  });
});

describe("the note on the overview", () => {
  const marked = (quick: boolean, failed?: string): Run => ({
    ...example.run, setup: { ...example.run.setup, quick: quick || undefined }, analysis: { ...example.run.analysis!, findings: [{ ...f, seen: 2 }, { ...f, id: "F9", seen: 1 }] },
    confirm: { visits: example.run.visits.slice(0, 3).map((v, n) => ({ ...v, id: `C0${n + 1}` })), findings: [], ...(failed ? { failed } : {}) },
  });
  test("says how many findings the second group saw too", () => {
    expect(renderToStaticMarkup(<SeenNote run={marked(false)} />)).toContain("1 of 2 findings was also hit by a second group of 3 simulated people.");
    expect(renderToStaticMarkup(<SeenNote run={marked(false, "No")} />)).toContain("The second group couldn’t be compared, so findings aren’t marked.");
  });
  test("is left to the quick check's own overview, and absent without a second group", () => {
    expect(renderToStaticMarkup(<SeenNote run={marked(true)} />)).toBe("");
    expect(renderToStaticMarkup(<SeenNote run={example.run} />)).toBe("");
  });
});
