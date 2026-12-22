// The spread card under the people choice on the New test page.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn, type Persona } from "@climbos/engine";
import { SpreadCard } from "./spread-card";

const base = builtIn[0]!.people[0]!;
const crowd = (n: number, over: Partial<Persona> = {}): Persona[] => Array.from({ length: n }, (_, i) => ({ ...base, id: `p${i}`, ...over }));

describe("the spread card", () => {
  test("shows the four rows", () => {
    const out = renderToStaticMarkup(<SpreadCard people={crowd(6)} devices="mixed" />);
    for (const t of ["Ages", "Countries", "Devices", "Skill"]) expect(out).toContain(`>${t}<`);
  });
  test("names the lopsided part in an amber note", () => {
    const out = renderToStaticMarkup(<SpreadCard people={crowd(10, { age: 65 })} devices="mixed" />);
    expect(out).toContain("All 10 are 60+.");
    expect(out).toContain("text-amber");
  });
  test("doesn't warn about a device that what is tested decides", () => {
    const show = (fixed: boolean) => renderToStaticMarkup(<SpreadCard people={crowd(10, { age: 65 })} devices="desktop" fixed={fixed} />);
    expect(show(false)).toContain("All 10 are on computers.");
    expect(show(true)).not.toContain("are on computers");
    expect(show(true)).toContain("All 10 are 60+.");
    expect(show(true)).toContain(">Devices<");
  });
  test("says how many audiences it spans, and uses the kind's words", () => {
    expect(renderToStaticMarkup(<SpreadCard people={crowd(6)} devices="mixed" audiences={3} />)).toContain("Across 3 audiences");
    expect(renderToStaticMarkup(<SpreadCard people={crowd(6)} devices="mixed" words={{ one: "reader", many: "readers" }} />)).toContain("6 readers");
  });
  test("never shows gender or income", () => {
    const out = renderToStaticMarkup(<SpreadCard people={crowd(6, { gender: "zzgenderx" })} devices="mixed" />);
    expect(out).not.toMatch(/zzgenderx|gender|income/i);
  });
});
