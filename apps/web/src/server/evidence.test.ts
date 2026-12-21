// Customer notes for Create visitors, with a stand-in backend and a stand-in Claude: what is read, what reaches Claude,
// what is kept, and that uploaded notes are deleted right after they are read.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MOST_EVIDENCE } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Note = { id: string; name: string; mime: string; body: Uint8Array };
const db = { notes: new Map<string, Note>(), calls: [] as { fn: string; args: Record<string, unknown> }[], asked: [] as Record<string, unknown>[] };
const fake: Record<string, (a: Record<string, unknown>) => unknown> = {
  "assets.evidence": (a) => (a.ids as string[]).flatMap((id) => { const n = db.notes.get(id); return n ? [{ id, name: n.name, mime: n.mime, url: `https://files.invalid/${id}` }] : []; }),
  "assets.drop": (a) => { let gone = 0; for (const id of a.ids as string[]) if (db.notes.delete(id)) gone++; return gone; },
};
vi.mock("./cloud", async () => {
  class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }
  return {
    CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test",
    cloud: async (fn: string, args: Record<string, unknown>) => { db.calls.push({ fn, args }); return fake[fn]!(args); },
  };
});
const { gatherEvidence } = await import("./evidence");
const { writePeople } = await import("./people");
const who = { token: "t", team: "team1" as never };

/** A PDF with these lines of text: one page, or one page for each list of lines. */
function pdf(lines: string[], pages: string[][] = [lines]) {
  const stream = (ls: string[]) => { const c = `BT /F1 12 Tf 72 720 Td ${ls.map((l, i) => `${i ? "0 -16 Td " : ""}(${l}) Tj`).join(" ")} ET`; return `<< /Length ${c.length} >>\nstream\n${c}\nendstream`; };
  // 1 catalog, 2 pages, 3 font, then a page and its text for each page.
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, n) => `${4 + 2 * n} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((ls, n) => [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + 2 * n} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, stream(ls)])];
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
const note = (id: string, name: string, mime: string, body: string | Uint8Array) => db.notes.set(id, { id, name, mime, body: typeof body === "string" ? new TextEncoder().encode(body) : body });
/** What Claude answers with: no people needed to see the request. */
const sse = (value: unknown) => [
  { type: "message_start", message: { model: "m", usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: JSON.stringify(value) } },
  { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" },
].map((e) => `data: ${JSON.stringify(e)}\n`).join("");

beforeEach(() => {
  db.notes.clear(); db.calls = []; db.asked = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://files.invalid/")) {
      const n = db.notes.get(url.split("/").at(-1)!);
      return n ? new Response(n.body as BodyInit) : new Response("gone", { status: 404 });
    }
    if (url === "http://runner.invalid/v1/messages") { db.asked.push(JSON.parse(String(init!.body)) as Record<string, unknown>); return new Response(sse({ people: [] })); }
    throw new Error(`No network in tests: ${url}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("customer notes", () => {
  test("pasted text, a text file, a CSV and a PDF are read, cleaned, and the files deleted", async () => {
    note("a1", "calls.txt", "text/plain", "Ana said the app saved her an hour a week. Reach her at ana@cafe.pt.");
    note("a2", "survey.csv", "text/csv", "answer,phone\n\"Too expensive for a small shop\",+351 912 345 678\n");
    note("a3", "interviews.pdf", "application/pdf", pdf(["They left because delivery was slow.", "Call 415 555 0100"]));
    const r = await gatherEvidence(who, { text: "Most of our customers run one café.", files: ["a1", "a2", "a3"] });
    for (const said of ["Most of our customers run one café.", "saved her an hour a week", "Too expensive for a small shop", "They left because delivery was slow."]) expect(r.text).toContain(said);
    for (const gone of ["ana@cafe.pt", "912 345 678", "415 555 0100"]) expect(r.text).not.toContain(gone);
    expect(r.removed).toBe(3);
    expect(db.notes.size).toBe(0);
    expect(db.calls.find((c) => c.fn === "assets.drop")?.args.ids).toEqual(["a1", "a2", "a3"]);
    expect(r.basedOn).toMatch(/^Written from pasted notes and 3 files, about \d+ words\. 3 contact details left out\.$/);
  });

  test("the one line kept says what it was based on, never what was pasted, and file names stay out", async () => {
    note("a1", "Interview with Maria Lopez.txt", "text/plain", "Maria wanted invoices in Portuguese.");
    const r = await gatherEvidence(who, { text: "Joe Bloggs told us the setup took a day.", files: ["a1"] });
    expect(r.basedOn).not.toMatch(/Maria|Joe|setup|invoices|Interview/);
    expect(r.basedOn).not.toMatch(/\n/);
    expect(r.basedOn.length).toBeLessThanOrEqual(200);
    expect((await gatherEvidence(who, { text: "Short note." })).basedOn).toBe("Written from pasted notes, about 2 words.");
    note("a2", "scan.pdf", "application/pdf", pdf([]));
    expect((await gatherEvidence(who, { text: "Short note.", files: ["a2"] })).basedOn).toBe("Written from pasted notes, about 2 words.");
  });

  test("a long text is clipped, and the line says so", async () => {
    const r = await gatherEvidence(who, { text: "customers want quick answers ".repeat(4000) });
    expect(r.text.length).toBeLessThanOrEqual(MOST_EVIDENCE);
    expect(r.basedOn).toContain("the first 60,000 characters");
  });

  test("a file that is gone stops it with a plain sentence, and the others are still deleted", async () => {
    note("a1", "calls.txt", "text/plain", "Fine.");
    await expect(gatherEvidence(who, { files: ["a1", "missing"] })).rejects.toThrow("A file you added is gone. Add it again.");
    expect(db.notes.size).toBe(0);
  });

  test("a PDF without text, or notes that are only contact details, say so plainly", async () => {
    note("a1", "scan.pdf", "application/pdf", pdf([]));
    await expect(gatherEvidence(who, { files: ["a1"] })).rejects.toThrow(/no text to read.*paste/i);
    note("a2", "broken.pdf", "application/pdf", "not a pdf at all");
    await expect(gatherEvidence(who, { files: ["a2"] })).rejects.toThrow("climbOS couldn’t read the text in broken.pdf. Paste the text instead.");
    expect(db.notes.size).toBe(0);
    await expect(gatherEvidence(who, { text: "ann@x.com +1 415 555 0100" })).rejects.toThrow(/no text to read/i);
  });

  test("a long PDF is read to page 300 at most", async () => {
    note("a1", "long.pdf", "application/pdf", pdf([], Array.from({ length: 305 }, (_, n) => [`Page ${n + 1} said quick setup matters.`])));
    const r = await gatherEvidence(who, { files: ["a1"] });
    expect(r.text).toContain("Page 300 said");
    expect(r.text).not.toContain("Page 301 said");
  });

  test("a stopped request stops reading a PDF between pages", async () => {
    note("a1", "long.pdf", "application/pdf", pdf([], Array.from({ length: 20 }, (_, n) => [`Page ${n + 1}`])));
    const stop = new AbortController();
    stop.abort();
    await expect(gatherEvidence(who, { files: ["a1"] }, stop.signal)).rejects.toThrow();
    expect(db.notes.size).toBe(0);
  });

  test("a text file saved as UTF-16 reads as text", async () => {
    const text = "Clientes dizem: entrega lenta, preço justo.", le = new Uint8Array(2 + text.length * 2), be = new Uint8Array(2 + text.length * 2);
    le.set([0xff, 0xfe]); be.set([0xfe, 0xff]);
    for (let n = 0; n < text.length; n++) { const c = text.charCodeAt(n); le[2 + 2 * n] = c & 255; le[3 + 2 * n] = c >> 8; be[2 + 2 * n] = c >> 8; be[3 + 2 * n] = c & 255; }
    note("a1", "le.txt", "text/plain", le); note("a2", "be.csv", "text/csv", be);
    const r = await gatherEvidence(who, { files: ["a1", "a2"] });
    expect(r.text).toBe(`${text}\n\n---\n\n${text}`);
  });

  test("only files found for notes are deleted, and files left unread are named in the line", async () => {
    note("a1", "calls.txt", "text/plain", "Fine.");
    await expect(gatherEvidence(who, { files: ["a1", "missing"] })).rejects.toThrow("gone");
    expect(db.calls.find((c) => c.fn === "assets.drop")?.args.ids).toEqual(["a1"]);
    note("a2", "survey.csv", "text/csv", "More notes.");
    const r = await gatherEvidence(who, { text: "word ".repeat(30_000), files: ["a2"] });
    expect(r.basedOn).toMatch(/^Written from pasted notes, about [\d,]+ words \(the first 60,000 characters\)\. 1 file not read: too much text\.$/);
    expect(db.notes.size).toBe(0);
  });

  test("Create visitors sends the cleaned notes to Claude and gives back only the one line", async () => {
    note("a1", "calls.txt", "text/plain", "Customers in Porto said delivery took three weeks. ana@cafe.pt");
    const r = await writePeople("t", "team1", "", 2, "claude-opus-5-5", new AbortController().signal, { text: "They pay by card.", files: ["a1"] });
    expect(r).toEqual({ people: [], basedOn: expect.stringMatching(/^Written from pasted notes and 1 file/) });
    const sent = JSON.stringify(db.asked[0]);
    expect(sent).toContain("delivery took three weeks");
    expect(sent).toContain("They pay by card.");
    expect(sent).not.toContain("ana@cafe.pt");
    expect(sent).toMatch(/Never copy a name/);
    expect(sent).toContain("People like the customers in these notes");
    expect(db.notes.size).toBe(0);
  });

  test("Create visitors without notes asks as before and keeps no line", async () => {
    const r = await writePeople("t", "team1", "Nurses in Spain", 2, "claude-opus-5-5", new AbortController().signal);
    expect(r).toEqual({ people: [] });
    expect(JSON.stringify(db.asked[0])).not.toMatch(/Never copy a name/);
    expect(db.calls.map((c) => c.fn)).not.toContain("assets.evidence");
  });
});
