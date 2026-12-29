// The made-up report in the preview of a team's branding.
import { expect, test, vi } from "vitest";
import { usualLook } from "@climbos/engine/brand";
vi.mock("server-only", () => ({}));
const { sampleReport } = await import("./look-sample");

const saved = { on: false, company: "Studio", color: "#112233", website: "https://studio.example", footer: "By Studio", look: usualLook("#112233"), pictures: {}, drawn: {}, fonts: {}, wordings: {}, usual: {} } as never;
test("shows what is typed over what is saved, as a page and as a PDF, also while the branding is off", async () => {
  const page = await sampleReport(saved, { medium: "report" }); expect(page).toContain("Studio"); expect(page).toContain("--accent:light-dark(#112233"); expect(page).toContain("By Studio");
  const typed = await sampleReport(saved, { medium: "report", brand: { company: "New <b>name</b>", color: "#aa0000", footer: "" } }); expect(typed).toContain("New &lt;b&gt;name&lt;/b&gt;"); expect(typed).toContain("light-dark(#aa0000"); expect(typed).not.toContain("By Studio");
  const pdf = await sampleReport(saved, { medium: "pdf" }); expect(pdf).not.toBe(page); for (const html of [page, typed, pdf]) expect(html).not.toMatch(/climbos|claude/i);
});
test("a color that isn't one is refused in a sentence", async () => {
  await expect(sampleReport(saved, { medium: "report", brand: { color: "red" } })).rejects.toThrow("Use # and six"); await expect(sampleReport(saved, { medium: "report", part: { color: { ink: "red" } } })).rejects.toThrow("Use # and six");
});
