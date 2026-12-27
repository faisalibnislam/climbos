// @vitest-environment happy-dom
// An empty file is called empty, whatever it was meant to be: "save it as MP4" sends the person the wrong way.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("./call", () => ({ call: vi.fn(), refresh: () => {}, useData: () => ({}), useAct: () => ({}) }));
const { refuseFile } = await import("./test-types"), { readPicture } = await import("./picture"), { pdfPictures } = await import("./pdf-pictures"), { readWork } = await import("./read-work"), { addMedia, mediaOf, newMedia } = await import("./media");

const says = (name: string) => `${name} is empty, so choose another file.`, empty = (name: string, type = "") => new File([], name, { type });
const refusal = (work: Promise<unknown>) => work.then(() => "nothing", (e: Error) => e.message);
test("a film, a song and a recording", () => {
  for (const [kind, name, type] of [["video", "dinners.mp4", "video/mp4"], ["song", "kitchen.mp3", "audio/mpeg"], ["spoken", "bakers", ""]] as const) { const key = newMedia(); addMedia("t1" as never, key, empty(name, type), kind); expect(mediaOf(key)).toMatchObject({ name, refused: says(name) }); expect(mediaOf(key).preparing).toBeUndefined(); }
});
test("a text, a picture and a PDF", async () => {
  expect(await refusal(readWork(empty("novel.docx"), { form: "novel" }))).toBe(says("novel.docx"));
  expect(await refusal(readPicture(empty("logo.png", "image/png"), 800))).toBe(says("logo.png"));
  expect(await refusal(pdfPictures(empty("prices.pdf", "application/pdf"), { side: 800, most: 3 }))).toBe(says("prices.pdf"));
});
test("a file that would upload, for every type that takes one", () => {
  for (const [type, name, mime] of [["page", "menu.png", "image/png"], ["newsletter", "spring.eml", "message/rfc822"], ["sequence", "first.html", "text/html"], ["deck", "deck.pptx", ""], ["socialAd", "ad.mp4", "video/mp4"], ["prototype", "screens.pdf", "application/pdf"]] as const) expect(refuseFile(empty(name, mime), 0, type)).toBe(says(name));
  // What is wrong with the kind of file comes first: another one of it wouldn't help.
  expect(refuseFile(empty("menu.exe", "application/x-msdownload"), 0, "page")).toContain("Page");
});
