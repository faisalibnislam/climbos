// The button that saves the accessibility report: on a website's Technical tab and nowhere else.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { type Run, type Subject } from "@climbos/engine";
import { Technical, wholeReport } from "./report";
import { accessAddress, accessName } from "./report-technical-extra";

vi.mock("server-only", () => ({}));
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const html = (r: Run, file?: { id: string }) => renderToStaticMarkup(<Technical run={r} place="cloud" file={file} />);
const about = (type: Subject["type"]): Run => ({ ...run, setup: { ...run.setup, subject: { type, title: "A deck", files: [], fields: {} } } });

await wholeReport();

describe("the accessibility report's button", () => {
  test("shows on a website's Technical tab, once there is a report to ask for", () => { expect(html(run, { id: "a" })).toContain("Accessibility report"); expect(html(run)).not.toContain("Accessibility report"); });
  test("isn't there for a deck or a page", () => { for (const t of ["deck", "page"] as const) expect(html(about(t), { id: "a" })).not.toContain("Accessibility report"); });
  test("asks for one test's file, or for the whole study's", () => {
    expect(accessAddress("t1", { id: "a" })).toBe("/api/export/a?team=t1&format=access");
    expect(accessAddress("t1", { id: "s", study: true })).toBe("/api/export/s?team=t1&format=access&study=1");
    expect(accessName(run)).toMatch(/^accessibility-[\w.-]+-\d{4}-\d\d-\d\d\.html$/);
  });
});
