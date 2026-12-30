// The made-up report in the preview of a team's branding.
import { expect, test, vi } from "vitest";
import sharp from "sharp";
import { usualLook } from "@climbos/engine/brand";
vi.mock("server-only", () => ({}));
const { sampleReport } = await import("./look-sample");

const saved = { on: false, company: "Studio", color: "#112233", website: "https://studio.example", footer: "By Studio", look: usualLook("#112233"), pictures: {}, drawn: {}, fonts: {}, wordings: {}, usual: {} } as never;
test("shows what is typed over what is saved, as a page and as a PDF, also while the branding is off", async () => {
  const page = await sampleReport(saved, { medium: "report" }); expect(page).toContain("Studio"); expect(page).toContain("--accent:light-dark(#112233"); expect(page).toContain("By Studio");
  const typed = await sampleReport(saved, { medium: "report", brand: { company: "New <b>name</b>", color: "#aa0000", footer: "" } }); expect(typed).toContain("New &lt;b&gt;name&lt;/b&gt;"); expect(typed).toContain("light-dark(#aa0000"); expect(typed).not.toContain("By Studio");
  const pdf = await sampleReport(saved, { medium: "pdf" }); expect(pdf).not.toBe(page); for (const html of [page, typed, pdf]) expect(html).not.toMatch(/climbos|claude/i);
});
test("takes the unsaved look and the team's files, all of it inside the page", async () => {
  const png = await sharp({ create: { width: 40, height: 10, channels: 4, background: "#aa0000" } }).png().toBuffer(); vi.stubGlobal("fetch", async (url: string) => (expect(url).toMatch(/^https:\/\/files\.example\//), { ok: true, arrayBuffer: async () => new Uint8Array(png).buffer, headers: new Headers({ "content-type": url.endsWith("font") ? "font/woff2" : "image/png" }) }));
  const dressed = { ...(saved as object), look: { ...usualLook("#112233"), text: "own" }, pictures: { wide: "https://files.example/wide", preview: "https://files.example/preview" }, fonts: { text: { url: "https://files.example/font", name: "Mine" } } } as never;
  const part = { report: { intro: "Hello <i>there</i>", order: ["technical", "findings", "compare", "groups", "visitors", "overview", "questions"], button: { label: "Book a call", url: "https://studio.example/call" } }, color: { button: "#8b4ec4" } };
  for (const medium of ["report", "pdf"] as const) { const html = await sampleReport(dressed, { medium, part }); for (const x of ["Hello &lt;i&gt;there&lt;/i&gt;", "Book a call", "data:image/webp;base64,", "font-family:'Mine'", "src:url(data:font/woff2;base64,", "#8b4ec4"]) expect(html).toContain(x); expect(html).not.toContain("files.example"); }
  vi.unstubAllGlobals();
});
test("a color that isn't one is refused in a sentence", async () => {
  await expect(sampleReport(saved, { medium: "report", brand: { color: "red" } })).rejects.toThrow("Use # and six"); await expect(sampleReport(saved, { medium: "report", part: { color: { ink: "red" } } })).rejects.toThrow("Use # and six");
});
