// The notice on a report's Overview when the simulated people all agreed.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { completed, type Interview, type Run } from "@climbos/engine";
import examples from "../../../../packages/engine/shared/examples.json";
import { SamenessNotice } from "./sameness-notice";

const base = (examples as unknown as { run: Run }).run;
const same = (over: Partial<Run["setup"]> = {}): Run => {
  const v = completed(base)[0]!;
  const interview: Interview = { ...v.interview!, clarity: 4, ease: 4, trust: 4, would_return: 4, intent: "act_now", best: "Clear pictures", worst: "Hidden prices", one_change: "Show the prices" };
  return { ...base, setup: { ...base.setup, ...over }, visits: Array.from({ length: 8 }, (_, i) => ({ ...v, id: `V${i}`, interview })) };
};

describe("the sameness notice", () => {
  test("a website test says visitors", () => {
    expect(renderToStaticMarkup(<SamenessNotice run={same()} />)).toContain("These visitors agreed more than real people usually do. Treat the findings as a first look and test again with a broader audience.");
  });
  test("a page test says readers", () => {
    const out = renderToStaticMarkup(<SamenessNotice run={same({ subject: { type: "page", title: "Menu", text: "x", files: [], fields: {} } })} />);
    expect(out).toContain("These readers agreed more than real people usually do.");
  });
  test("nothing shows when people differed or there are too few", () => {
    expect(renderToStaticMarkup(<SamenessNotice run={base} />)).toBe("");
  });
});
