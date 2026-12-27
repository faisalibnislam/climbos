// What a report is headed with and what its file is called after. Every export of one project was “My tests report.html”.
import { expect, test, vi } from "vitest";
import { filedAs, fileSafe, headed } from "./called";
vi.mock("server-only", () => ({}));

const mine = { host: "~k3f9a2m7q1xz", project: "My tests" };
test("a file is called after what was tested, and a website's after its address", () => {
  expect(filedAs(mine, { type: "story", title: "Salt Road", fields: { form: "shortStory" } })).toBe("Salt Road");
  expect(filedAs({ ...mine, name: "Third draft" }, { type: "story", title: " ", fields: { form: "shortStory" } })).toBe("Third draft");
  expect(filedAs(mine, { type: "spoken", title: "", fields: { form: "episode" } })).toBe("Podcast episode");
  expect(filedAs({ host: "larkfield.example" }, undefined)).toBe("larkfield.example");
  expect(filedAs(mine)).toBe("My tests");
  expect(headed({ type: "video" })).toBe("Video");
});
test("the name is one that every file system takes", () => {
  expect(fileSafe("AC/DC: live? <\"best\"> of | 2024\\*")).toBe("AC DC live best of 2024");
  expect(fileSafe("..\u202egpj.exe\n..")).toBe("gpj.exe");
  expect([fileSafe("..."), fileSafe(""), fileSafe("///")]).toEqual(["Test", "Test", "Test"]);
  expect(fileSafe("مرحبا بالعالم 🙂")).toBe("مرحبا بالعالم 🙂");
  for (const long of ["a".repeat(400), "👩‍👩‍👧".repeat(200), "é".repeat(300)]) { const name = `${fileSafe(long)} report.html`; expect(new TextEncoder().encode(name).length).toBeLessThan(200); expect(name.isWellFormed()).toBe(true); }
  expect(() => encodeURIComponent(fileSafe("half \ud83d of one"))).not.toThrow();
});
test("the server sends it as it is written, and in plain letters for older programs", async () => {
  const { reportResponse } = await import("@/server/report"), sent = (name: string, what?: string) => reportResponse("<p>", name, "html", what).headers.get("content-disposition");
  expect(sent("larkfield.example")).toBe('attachment; filename="larkfield.example-report.html"');
  expect(sent("L’été (2)", "slides")).toBe(`attachment; filename="L__t___2_-slides.html"; filename*=UTF-8''L%E2%80%99%C3%A9t%C3%A9%20%282%29%20slides.html`);
});
