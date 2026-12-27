// @vitest-environment happy-dom
// Where a PDF is made: on the Mac in an app that prints, and on the server everywhere else and whenever the Mac can't.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mac = vi.hoisted(() => ({ prints: false, asked: [] as [string, object][], fails: false }));
vi.mock("./mac", () => ({ macDoes: async () => mac.prints, askMac: async (name: string, args: object) => { mac.asked.push([name, args]); if (mac.fails) throw new Error("no"); return true; } }));
const { download } = await import("./download");
let fetched: string[] = [], saved: string[] = [], broken = false;
beforeEach(() => {
  Object.assign(mac, { prints: false, fails: false }); mac.asked.length = 0; fetched = []; saved = []; broken = false;
  vi.stubGlobal("fetch", async (at: string) => { fetched.push(at); return broken && at.endsWith("print=1") ? new Response("no", { status: 502 }) : new Response("<p>report"); });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const PDF = "/api/export/u1?team=t1&format=pdf&zone=UTC", SLIDES = "/api/export/u1?team=t1&format=slides-pdf";

test("a Mac that prints gets the page, and the server makes no PDF", async () => {
  mac.prints = true;
  await download(PDF, "Larkmoor report.pdf"); await download(SLIDES, "Larkmoor slides.pdf");
  expect(fetched).toEqual([`${PDF}&print=1`, `${SLIDES}&print=1`]); expect(saved).toEqual([]);
  expect(mac.asked).toEqual([["print", { html: "<p>report", name: "Larkmoor report.pdf" }], ["print", { html: "<p>report", name: "Larkmoor slides.pdf" }]]);
});
test("a browser, an older app and any other file go the usual way", async () => {
  await download(PDF, "a.pdf");
  mac.prints = true; await download("/api/export/u1?team=t1&format=html", "a.html"); await download("/api/export/u1?team=t1&format=slides", "b.html");
  expect(fetched).toEqual([PDF, "/api/export/u1?team=t1&format=html", "/api/export/u1?team=t1&format=slides"]); expect(saved).toEqual(["a.pdf", "a.html", "b.html"]); expect(mac.asked).toEqual([]);
});
test("where the Mac can't, the server still does", async () => {
  mac.prints = true; mac.fails = true; await download(PDF, "a.pdf");
  broken = true; await download(PDF, "b.pdf");
  expect(fetched).toEqual([`${PDF}&print=1`, PDF, `${PDF}&print=1`, PDF]); expect(saved).toEqual(["a.pdf", "b.pdf"]);
});
