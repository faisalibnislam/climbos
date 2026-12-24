// Confirmed findings in the exported report: "Hit by both groups" or "Hit by one group" after the severity, and the note, only for a test with a second group.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run;
const marked = (seen: (1 | 2)[], quick = false, failed?: string): E.Run => ({
  ...structuredClone(run),
  setup: { ...structuredClone(run.setup), ...(quick ? { quick: true } : {}) },
  analysis: { ...structuredClone(run.analysis!), findings: seen.map((s, n) => ({ ...run.analysis!.findings[n % run.analysis!.findings.length]!, id: `F${n + 1}`, title: `Problem ${n + 1}`, seen: s })) },
  confirm: { visits: run.visits.slice(0, 3).map((v, n) => ({ ...v, id: `C0${n + 1}` })), findings: [], ...(failed ? { failed } : {}) },
});
const unmarked = (quick = false): E.Run => ({ ...structuredClone(run), setup: { ...structuredClone(run.setup), ...(quick ? { quick: true } : {}) } });

describe("the seen tag in an exported report", () => {
  it("follows the severity of each finding, with the note under Findings", () => {
    const html = E.reportHtml(marked([2, 1]));
    const first = html.slice(html.indexOf('id="F1"'), html.indexOf('id="F2"')), second = html.slice(html.indexOf('id="F2"'));
    expect(first).toMatch(new RegExp(`${E.title("severity", run.analysis!.findings[0]!.severity)} · <span[^>]*>Hit by both groups<span class=rf-sr>[^<]*</span></span> · `));
    expect(second).toMatch(/ · <span[^>]*>Hit by one group<span class=rf-sr>[^<]*<\/span><\/span> · /);
    expect(first).toContain("A second group of 3 simulated people hit it too. The same AI plays both groups, so this is not proof from real people.");
    expect(second).toContain("Only the first group hit it. Rare problems can still be real.");
    expect(html).toContain("1 of 2 findings was also hit by a second group of 3 simulated people.");
  });

  it("a quick check marks its fixes and carries the note", () => {
    const html = E.reportHtml(marked([2, 1, 2], true));
    expect(html.match(/>Hit by both groups<span/g)).toHaveLength(2);
    expect(html.match(/>Hit by one group<span/g)).toHaveLength(1);
    expect(html).toContain("2 of 3 findings were also hit by a second group of 3 simulated people.");
    // The overview on screen draws the same quick check: a green or gray tag, its reason read out by screen readers.
    const shown = E.overview(marked([2, 1, 2], true));
    expect(shown).toMatch(/<span [^>]*style="[^"]*var\(--good\)[^"]*">Hit by both groups<span class=rf-sr>: A second group of 3 simulated people hit it too\. The same AI plays both groups, so this is not proof from real people\.<\/span><\/span>/);
    expect(shown).toMatch(/<span [^>]*style="[^"]*var\(--muted\)[^"]*">Hit by one group<span class=rf-sr>: Only the first group hit it\. Rare problems can still be real\.<\/span><\/span>/);
  });

  it("says why nothing is marked when the groups couldn't be compared", () => {
    // Even findings that somehow carry a mark show none.
    const html = E.reportHtml(marked([2, 1], false, "No")) + E.reportHtml(marked([2, 1], true, "No"));
    expect(html).toContain("The second group couldn’t be compared, so findings aren’t marked.");
    expect(html).not.toMatch(/Hit by (both groups|one group)/);
  });

  it("a test without a second group reads exactly as before", () => {
    for (const quick of [false, true]) {
      const before = unmarked(quick), html = E.reportHtml(before);
      expect(html).not.toMatch(/Hit by (both groups|one group)|second group/);
      // A stray mark on a finding shows nothing without the second group.
      const stray: E.Run = { ...before, analysis: { ...before.analysis!, findings: before.analysis!.findings.map((f) => ({ ...f, seen: 2 as const })) } };
      expect(E.reportHtml(stray)).toBe(html);
    }
  });
});
