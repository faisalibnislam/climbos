// The button that saves the accessibility report: on a website's Technical tab and nowhere else, with the team's own name on the file when it has one.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { type Run, type Subject } from "@climbos/engine";
import { Technical } from "./report";
import { accessFile } from "./report-technical-extra";

vi.mock("server-only", () => ({}));
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const html = (r: Run) => renderToStaticMarkup(<Technical run={r} place="cloud" />);
const about = (type: Subject["type"]): Run => ({ ...run, setup: { ...run.setup, subject: { type, title: "A deck", files: [], fields: {} } } });

describe("the accessibility report's button", () => {
  test("shows on a website's Technical tab", () => { expect(html(run)).toContain("Accessibility report"); });
  test("isn't there for a deck or a page", () => { for (const t of ["deck", "page"] as const) expect(html(about(t))).not.toContain("Accessibility report"); });
  test("saves one file, named after the site and the day", () => {
    const f = accessFile(run, null);
    expect(f.name).toMatch(/^accessibility-[\w.-]+-\d{4}-\d\d-\d\d\.html$/);
    expect(f.html).toContain("<h1>Accessibility report</h1>");
    expect(f.html).toContain("Made with climbOS");
  });
  test("carries the team's own name only while its branding is on", () => {
    const b = { company: "Lark Studio", color: "#123456", website: "lark.example", footer: "", logo: null };
    expect(accessFile(run, { ...b, on: true }).html).toContain("Lark Studio");
    expect(accessFile(run, { ...b, on: true }).html).not.toMatch(/climbos/i);
    expect(accessFile(run, { ...b, on: false }).html).not.toContain("Lark Studio");
  });
});
