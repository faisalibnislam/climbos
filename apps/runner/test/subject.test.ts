import { newRun, personas, type Block, type Brain, type Reply, type Request, type Run, type Subject } from "@climbos/engine";
import { SCENE_HOST } from "@climbos/scenes";
import sharp from "sharp";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { pdfPages } from "../src/subject.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server, site } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const SCENE = `https://${SCENE_HOST}/`;

/** A plain PDF with one line of text on each page. */
function makePdf(pages: number): Uint8Array {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, n) => `${4 + n * 2} 0 R`).join(" ")}] /Count ${pages} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let n = 0; n < pages; n++) {
    const words = `BT /F1 48 Tf 72 680 Td (Page ${n + 1}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + n * 2} 0 R >>`, `<< /Length ${words.length} >>\nstream\n${words}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objects.map((o, n) => { const here = out.length; out += `${n + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Answers for the reader and the analyst without Claude. The reader scrolls once, then leaves. */
function fakeBrain(): Brain & { asked: Request[] } {
  const asked: Request[] = [], script = [act("scroll_down", "Reading on"), act("leave", "Seen enough", { leave_reason: "satisfied" })];
  return {
    asked,
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) return reply([{ type: "text", text: JSON.stringify(fakeAnswer((r.schema as Any).properties, JSON.stringify(r.messages.at(-1)?.content))) }], "end_turn");
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview");
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? interviewAnswer : script[Math.min(turn, script.length - 1)]!) as never }], "tool_use");
    },
  };
}

let web: Awaited<ReturnType<typeof server>>, proxy: Proxy, engine: Browser;
const open: { close(): void }[] = [];
beforeAll(async () => { web = await server(site); proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); web.close(); });
afterEach(() => { for (const o of open.splice(0)) o.close(); });

/** The parts of the cloud a runner needs for a test of a page. `assets` are the uploaded files it can hand out. */
async function cloudFor(subject: Subject, assets: Record<string, Uint8Array>) {
  const run = newRun("0D9F2C4E-1111-4222-8333-000000000002", { url: SCENE, mode: "blind", task: "", devices: "desktop", personas: personas.filter((p) => p.need === "none").slice(0, 1), signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject });
  const files = await server((r) => {
    const name = r.path.slice("/asset/".length), bytes = r.path.startsWith("/asset/") ? assets[name] : undefined;
    return bytes ? { type: "application/octet-stream", body: Buffer.from(bytes) as never } : { type: "application/json", body: '{"storageId":"f1"}' };
  });
  open.push(files);
  const db = { body: JSON.stringify({ ...run, visits: [] }), visits: new Map<string, string>(), asked: [] as string[] };
  const lease = "lease1";
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null,
    "runs.asset": (a) => { db.asked.push(a.asset); return assets[a.asset] ? `${files.base}/asset/${a.asset}` : null; },
  };
  const { CloudError } = await import("@climbos/cloud/client");
  const cloud = (async (fn: string, a: Any) => {
    if ((a.lease ?? a.by?.lease) !== lease) throw new CloudError("lost_lease", "Another runner has this test.");
    return table[fn]!(a);
  }) as never;
  const claimed = { lease, uuid: run.id, body: db.body, visits: [], command: null, previous: null } as unknown as Claimed;
  const result = () => ({ ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v)) }) as Run;
  return { cloud, claimed, db, result };
}

describe("tests of a page", () => {
  test("a reader reads the scene to the interview, and nothing outside it is asked for", async () => {
    const before = web.requests.length;
    const subject: Subject = { type: "page", title: "Spring menu", text: "Soup of the day\n\nFresh bread <script>alert(1)</script>", files: [{ name: "menu.pdf", mime: "application/pdf", size: 1000, asset: "a1" }], fields: {} };
    const { cloud, claimed, db, result } = await cloudFor(subject, { a1: makePdf(2) });
    const brain = fakeBrain();
    await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100 }).play(claimed, brain);
    const run = result();
    expect(run.status).toBe("finished");
    expect(db.asked).toEqual(["a1"]);
    expect(run.audit!.pages).toHaveLength(1);
    expect(run.audit!.pages[0]!.url).toBe(SCENE);
    expect(run.audit!.pages[0]!.text).toContain("Fresh bread <script>alert(1)</script>");
    expect(run.audit!.pages[0]!.text).not.toContain("missing");
    expect(run.audit!.checks).toEqual([]);
    const visit = run.visits[0]!;
    expect(visit.steps.map((s) => s.act.action)).toEqual(["scroll_down", "leave"]);
    expect(visit.steps.every((s) => s.url.startsWith(SCENE))).toBe(true);
    expect(visit.interview?.purpose).toBe(interviewAnswer.purpose);
    // The reader saw the page as a page, not a website.
    expect(JSON.stringify(brain.asked.find((r) => r.tools.length)?.system)).toContain("reading study");
    expect(web.requests.length).toBe(before);
  });

  test("a missing file still plays, and the page says it's missing", async () => {
    const subject: Subject = { type: "page", title: "Flyer", files: [{ name: "flyer.png", mime: "image/png", size: 10, asset: "gone" }], fields: {} };
    const { cloud, claimed, db, result } = await cloudFor(subject, {});
    await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100 }).play(claimed, fakeBrain());
    const run = result();
    expect(db.asked).toEqual(["gone"]);
    expect(run.status).toBe("finished");
    expect(run.audit!.pages[0]!.text).toContain("This file is missing: flyer.png");
    expect(run.visits[0]!.interview).toBeTruthy();
  });

  test("a scene never reaches the network", async () => {
    // Every kind of request a page can make, to this computer and to a made-up outside site. None may leave the browser.
    const before = web.requests.length, out = "https://outside.example", png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c33" } }).png().toBuffer();
    const html = `<!doctype html><html><head><title>Scene</title><link rel=stylesheet href="${out}/style.css"><script src="${out}/x.js"></script></head><body style="margin:0">
<a href="${out}/next" style="display:block;width:200px;height:40px">Next</a><img id=own src="/f/dot.png"><img src="${web.base}/pot.png"><img src="${out}/a.png">
<iframe src="${out}/frame"></iframe><script>fetch("${out}/leak").catch(() => {}); new WebSocket("wss://outside.example/ws");</script></body></html>`;
    const scene = { html, files: new Map([["/f/dot.png", { name: "dot.png", mime: "image/png", bytes: new Uint8Array(png) }]]) };
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", scene);
    try {
      await b.open(SCENE);
      expect(await b.run<number>("return document.getElementById('own').naturalWidth")).toBe(40);
      // A link out goes nowhere and the reader stays on the page.
      await b.click({ x: 100, y: 20 });
      await b.settle(Date.now());
      expect((await b.state()).url).toBe(SCENE);
      expect(b.takeEvents().loadError).toBeNull();
      await expect(b.open(`${web.base}/`)).rejects.toThrow();
    } finally { await b.close(); }
    expect(web.requests.length).toBe(before);
    expect(new Set(b.blocked)).toEqual(new Set([...["/style.css", "/x.js", "/next", "/a.png", "/frame", "/leak"].map((p) => out + p), `${web.base}/pot.png`, `${web.base}/`]));
  });
});

describe("PDF pages", () => {
  test("each page becomes a picture 1280 pixels wide", async () => {
    const { pages, total } = await pdfPages(makePdf(2), 30, engine);
    expect([pages.length, total]).toEqual([2, 2]);
    for (const p of pages) {
      const m = await sharp(p).metadata();
      expect([m.format, m.width, m.height]).toEqual(["png", 1280, Math.round((792 * 1280) / 612)]);
    }
    // Text was drawn, so the page isn't blank.
    expect((await sharp(pages[0]!).stats()).channels[0]!.min).toBeLessThan(128);
  });
  test("stops at the most pages and still counts them all", async () => {
    const { pages, total } = await pdfPages(makePdf(35), 30, engine);
    expect([pages.length, total]).toEqual([30, 35]);
  });
  test("works without a browser of its own", async () => {
    const { pages, total } = await pdfPages(makePdf(1));
    expect([pages.length, total]).toEqual([1, 1]);
  });
  test("a file that isn't a PDF fails", async () => {
    await expect(pdfPages(new TextEncoder().encode("not a pdf"), 30, engine)).rejects.toThrow();
  });
});
