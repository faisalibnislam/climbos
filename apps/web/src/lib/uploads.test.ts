// Files a Page test uploads: progress, refusals, taking a file away before or during its upload, a broken answer, and trying again.
// The cloud and the browser's upload are stand-ins; nothing leaves the test.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/call", () => ({ call, Problem: class Problem extends Error { constructor(readonly code: string, message: string) { super(message); } } }));
const read = vi.hoisted(() => vi.fn(async (_file: File): Promise<string[] | null> => null));
vi.mock("./file-lines", () => ({ linesOf: read }));
const { blank, draft } = await import("@/screens/app");
const { afterStart, pickType } = await import("@/screens/new-test-types");
const { addFiles, removeFile, retryFile } = await import("./uploads");

/** A stand-in for the browser's upload request. */
class FakeXHR {
  static all: FakeXHR[] = [];
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null;
  status = 0; responseText = ""; url = ""; body: unknown = null; aborted = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader() {}
  send(body: unknown) { this.body = body; FakeXHR.all.push(this); }
  abort() { this.aborted = true; this.onabort?.(); }
  answer(status: number, text: string) { this.status = status; this.responseText = text; this.onload?.(); }
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const files = () => draft.now.subject!.files;
const pdf = (name = "brief.pdf") => new File([new Uint8Array(100)], name, { type: "application/pdf" });
/** A promise the test resolves when it wants. */
function later<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

beforeEach(() => {
  FakeXHR.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  call.mockReset();
  call.mockImplementation(async (fn: string) => (fn === "assets.uploadUrl" ? "https://files.test/upload" : fn === "assets.add" ? "asset1" : null));
  draft.now = { ...blank(), type: "page", subject: { type: "page", title: "", text: "", files: [] } };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("uploads", () => {
  test("show their progress, then keep the cloud's id", async () => {
    addFiles("team1" as never, [pdf()]);
    expect(files()).toMatchObject([{ name: "brief.pdf", progress: 0 }]);
    await settle();
    const x = FakeXHR.all[0]!;
    expect(x.url).toBe("https://files.test/upload");
    x.upload.onprogress!({ lengthComputable: true, loaded: 50, total: 100 });
    expect(files()[0]!.progress).toBe(0.5);
    x.answer(200, JSON.stringify({ storageId: "stored1" }));
    await settle();
    expect(call).toHaveBeenCalledWith("assets.add", { team: "team1", file: "stored1", name: "brief.pdf", mime: "application/pdf", size: 100 });
    expect(files()[0]).toMatchObject({ id: "asset1", progress: 1 });
    expect(files()[0]!.error).toBeUndefined();
  });

  test("a document is read for its blanks while it uploads, and nothing else is", async () => {
    const found = later<string[] | null>(), add = (type: "deck" | "proposal") => { draft.now = { ...pickType(blank(), type) }; addFiles("team1" as never, [pdf()]); };
    read.mockReset(); read.mockImplementation(() => found.promise);
    addFiles("team1" as never, [pdf()]);
    expect(files()[0]).not.toHaveProperty("reading");
    add("proposal");
    expect(files()[0]).toMatchObject({ reading: true });
    // Another type is shown by the time it is read.
    draft.now = pickType(draft.now, "deck");
    found.resolve(["Dear [Name]"]);
    await vi.waitFor(() => expect(draft.now.others?.proposal?.files[0]).toMatchObject({ lines: ["Dear [Name]"] }));
    expect(draft.now.others!.proposal!.files[0]!.reading).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockImplementation(async () => { throw new Error("no"); });
    add("deck");
    await vi.waitFor(() => expect(files()[0]).toMatchObject({ lines: null }));
  });

  test("a file the page can't show is refused at once and never uploads", async () => {
    addFiles("team1" as never, [new File(["x"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })]);
    await settle();
    expect(files()[0]).toMatchObject({ refused: true, error: "A Page test can show PDFs, pictures and pasted text. Upload one of those instead." });
    expect(call).not.toHaveBeenCalled();
    expect(FakeXHR.all).toHaveLength(0);
  });

  test("taken away before its upload starts: nothing is sent or kept", async () => {
    const where = later<string>();
    call.mockImplementation(async (fn: string) => (fn === "assets.uploadUrl" ? where.promise : "asset1"));
    addFiles("team1" as never, [pdf()]);
    const key = files()[0]!.key;
    removeFile(key);
    expect(files()).toHaveLength(0);
    where.resolve("https://files.test/upload");
    await settle();
    expect(FakeXHR.all).toHaveLength(0);
    expect(call).not.toHaveBeenCalledWith("assets.add", expect.anything());
  });

  test("taken away while it uploads: the upload stops and nothing is kept", async () => {
    addFiles("team1" as never, [pdf()]);
    await settle();
    removeFile(files()[0]!.key);
    expect(FakeXHR.all[0]!.aborted).toBe(true);
    await settle();
    expect(files()).toHaveLength(0);
    expect(call).not.toHaveBeenCalledWith("assets.add", expect.anything());
  });

  test("taken away once its bytes have arrived: the cloud is still told, so the daily sweep finds the file", async () => {
    addFiles("team1" as never, [pdf()]);
    await settle();
    FakeXHR.all[0]!.answer(200, JSON.stringify({ storageId: "stored1" }));
    removeFile(files()[0]!.key);
    await settle();
    expect(files()).toHaveLength(0);
    expect(call).toHaveBeenCalledWith("assets.add", expect.objectContaining({ team: "team1", file: "stored1" }));
  });

  test("an upload that finishes while another type is shown is there when the person comes back", async () => {
    addFiles("team1" as never, [pdf()]);
    await settle();
    draft.now = pickType(draft.now, "searchAd");
    FakeXHR.all[0]!.answer(200, JSON.stringify({ storageId: "stored1" }));
    await settle();
    expect(files()).toHaveLength(0);
    draft.now = pickType(draft.now, "page");
    expect(files()).toMatchObject([{ name: "brief.pdf", id: "asset1", progress: 1 }]);
  });

  test("starting another type lets an upload go on: its draft is still there", async () => {
    addFiles("team1" as never, [pdf()]);
    await settle();
    draft.now = afterStart(pickType(draft.now, "searchAd"));
    expect(FakeXHR.all[0]!.aborted).toBe(false);
    FakeXHR.all[0]!.answer(200, JSON.stringify({ storageId: "stored1" }));
    await settle();
    draft.now = pickType(draft.now, "page");
    expect(files()).toMatchObject([{ name: "brief.pdf", id: "asset1", progress: 1 }]);
  });

  test("an answer that isn't the cloud's fails plainly instead of uploading for ever, and can be tried again", async () => {
    addFiles("team1" as never, [pdf()]);
    await settle();
    FakeXHR.all[0]!.answer(200, "<html>Bad gateway</html>");
    await settle();
    expect(files()[0]).toMatchObject({ error: "The upload didn’t finish. Try again." });
    expect(files()[0]!.id).toBeUndefined();
    retryFile("team1" as never, files()[0]!.key);
    expect(files()[0]).toMatchObject({ progress: 0 });
    expect(files()[0]!.error).toBeUndefined();
    await settle();
    expect(FakeXHR.all).toHaveLength(2);
    FakeXHR.all[1]!.answer(200, JSON.stringify({ storageId: "stored2" }));
    await settle();
    expect(files()[0]).toMatchObject({ id: "asset1", progress: 1 });
  });
});
