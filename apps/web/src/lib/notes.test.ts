// Files of customer notes for Create visitors: which are taken, their progress, and that none is left behind
// when it is taken away, when the sheet closes, or after Claude read it. The cloud and the browser's upload are stand-ins.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/call", () => ({ call, Problem: class Problem extends Error { constructor(readonly code: string, message: string) { super(message); } } }));
const { noteFiles } = await import("./notes");

class FakeXHR {
  static all: FakeXHR[] = [];
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null;
  status = 0; responseText = ""; url = ""; type = ""; aborted = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader(_name: string, value: string) { this.type = value; }
  send() { FakeXHR.all.push(this); }
  abort() { this.aborted = true; this.onabort?.(); }
  answer(status: number, text: string) { this.status = status; this.responseText = text; this.onload?.(); }
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const file = (name: string, type = "") => new File(["They wanted it cheaper."], name, { type });
let ids = 0;

beforeEach(() => {
  FakeXHR.all = []; ids = 0;
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  call.mockReset();
  call.mockImplementation(async (fn: string) => (fn === "assets.uploadUrl" ? "https://files.test/upload" : fn === "assets.add" ? `asset${++ids}` : null));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** Uploads each file to the end. */
async function finish() { await settle(); for (const x of FakeXHR.all) x.answer(200, JSON.stringify({ storageId: "stored" })); await settle(); }

describe("customer note files", () => {
  test("text, CSV and PDF upload with the right type, even when the browser gives none", async () => {
    const n = noteFiles("team1" as never, () => {});
    n.add([file("calls.txt", "text/plain"), file("survey.csv"), file("survey2.csv", "application/vnd.ms-excel"), file("interviews.pdf", "application/pdf")]);
    expect(n.ready()).toBe(false);
    await finish();
    expect(FakeXHR.all.map((x) => x.type)).toEqual(["text/plain", "text/csv", "text/csv", "application/pdf"]);
    expect(call.mock.calls.filter((c) => c[0] === "assets.add").map((c) => (c[1] as { mime: string }).mime)).toEqual(["text/plain", "text/csv", "text/csv", "application/pdf"]);
    expect(n.ids()).toEqual(["asset1", "asset2", "asset3", "asset4"]);
    expect(n.ready()).toBe(true);
  });

  test("other files and an eleventh are refused at once and never upload", async () => {
    const n = noteFiles("team1" as never, () => {});
    n.add([file("notes.docx", "application/msword"), ...Array.from({ length: 11 }, (_, k) => file(`n${k}.txt`, "text/plain"))]);
    expect(n.files()[0]).toMatchObject({ error: "climbOS reads customer notes from .txt, .csv and .pdf files." });
    expect(n.files()[11]).toMatchObject({ error: "Add at most 10 files of notes." });
    await finish();
    expect(FakeXHR.all).toHaveLength(10);
    expect(n.ready()).toBe(false); // a refused file stays listed until it's taken away
    n.remove(n.files()[0]!.key); n.remove(n.files().at(-1)!.key);
    expect(n.ready()).toBe(true);
  });

  test("a file taken away after its upload is deleted in the cloud", async () => {
    const n = noteFiles("team1" as never, () => {});
    n.add([file("calls.txt", "text/plain")]);
    await finish();
    n.remove(n.files()[0]!.key);
    await settle();
    expect(call).toHaveBeenCalledWith("assets.drop", { team: "team1", ids: ["asset1"] });
    expect(n.files()).toEqual([]);
  });

  test("closing without writing deletes every uploaded file and stops the rest", async () => {
    const n = noteFiles("team1" as never, () => {});
    n.add([file("a.txt", "text/plain"), file("b.txt", "text/plain")]);
    await settle();
    FakeXHR.all[0]!.answer(200, JSON.stringify({ storageId: "stored" }));
    await settle();
    n.forget();
    await settle();
    expect(FakeXHR.all[1]!.aborted).toBe(true);
    expect(call).toHaveBeenCalledWith("assets.drop", { team: "team1", ids: ["asset1"] });
    expect(n.files()).toEqual([]);
  });

  test("after Claude read them, the list empties without another delete", async () => {
    const n = noteFiles("team1" as never, () => {});
    n.add([file("a.txt", "text/plain")]);
    await finish();
    n.used();
    await settle();
    expect(n.files()).toEqual([]);
    expect(call).not.toHaveBeenCalledWith("assets.drop", expect.anything());
  });
});
