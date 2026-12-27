// Which way a PDF is made: the server prints it, unless the Mac app asks for the page to print it itself.
import { beforeEach, expect, test, vi } from "vitest";

const made = vi.hoisted(() => ({ asked: [] as unknown[], printed: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/session", () => ({ token: async () => "t" }));
vi.mock("@/server/lost", () => ({ lost: () => {} }));
vi.mock("@/server/report", () => ({
  exportHtml: async (_: object, __: string, o: object) => { made.asked.push(o); return { html: "<p>report", host: "larkmoor.example" }; }, exportSlides: async () => ({ html: "<p>slides", host: "larkmoor.example" }), exportAccess: vi.fn(), exportPair: vi.fn(), exportStudy: vi.fn(),
  pdfOf: async () => { made.printed++; return new Uint8Array([37, 80]); }, reportResponse: (body: string | Uint8Array<ArrayBuffer>, _: string, format: string, what: string) => new Response(body, { headers: { format, what } }),
}));
const { GET } = await import("./route"), get = async (q: string) => { const r = await GET(new Request(`https://climbos.test/api/export/u1?team=t1&${q}`), { params: Promise.resolve({ id: "u1" }) }); return [r.headers.get("format"), r.headers.get("what"), await r.text()]; };
beforeEach(() => { made.asked.length = 0; made.printed = 0; });

test("the Mac app gets the very page the server would print", async () => {
  expect(await get("format=pdf&print=1")).toEqual(["html", "report", "<p>report"]); expect(await get("format=slides-pdf&print=1")).toEqual(["html", "slides", "<p>slides"]);
  expect(made).toMatchObject({ printed: 0, asked: [{ pdf: true }] });
});
test("everybody else gets a PDF, and a web page stays a web page", async () => {
  expect((await get("format=pdf"))[0]).toBe("pdf"); expect(made.printed).toBe(1);
  expect((await get("format=html&print=1"))[0]).toBe("html"); expect(made.asked).toMatchObject([{ pdf: true }, { pdf: false }]);
});
