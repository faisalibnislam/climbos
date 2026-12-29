// Email tests played by the runner: the reader finds the email in the inbox scene, the audit reads the email itself,
// and the free email checks run with a fake DNS. No real Claude, DNS or mail server.
import { readFile } from "node:fs/promises";
import { inboxActs, kindOf, newRun, personas, prefersDark, type Block, type Brain, type Persona, type Reply, type Request, type Run, type Setup, type Subject } from "@climbos/engine";
import { emailOf } from "@climbos/email";
import type { Dns } from "@climbos/email/node";
import { scene, SCENE_HOST, SCENE_URL, type Scene, type SceneFile } from "@climbos/scenes";
import sharp from "sharp";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { dayOfTest, scenes, subjectAuditor } from "../src/subject.ts";
import { Worker, type Claimed } from "../src/worker.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fixture = (name: string) => readFile(new URL(`../../../packages/email/test/fixtures/${name}`, import.meta.url));

/** A DNS that answers from a table and counts what it was asked. Every name it doesn't know has no records. */
function fakeDns(): Dns & { asked: string[] } {
  const txt: Record<string, string[]> = {
    "mail.example.com": ["v=spf1 include:_spf.example.net -all"],
    "s1._domainkey.mail.example.com": ["v=DKIM1; k=rsa; p=MIGfMA0"],
    "_dmarc.mail.example.com": ["v=DMARC1; p=reject"],
  };
  const asked: string[] = [];
  return {
    asked,
    txt: async (name) => { asked.push(`txt ${name}`); return txt[name] ?? []; },
    mx: async (name) => { asked.push(`mx ${name}`); return name === "mail.example.com" ? [{ exchange: "mx.example.com", priority: 10 }] : []; },
  };
}

/** Answers for the reader and the analyst without Claude, from a script of acts. */
function fakeBrain(script: Any[]): Brain & { asked: Request[] } {
  const asked: Request[] = [];
  return {
    asked,
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) {
        // An email's findings each say which part of the email they are about.
        const answer = fakeAnswer((r.schema as Any).properties, JSON.stringify(r.messages.at(-1)?.content));
        for (const f of (answer.findings ?? []) as Any[]) f.part = "body";
        return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
      }
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview");
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? interviewAnswer : script[Math.min(turn, script.length - 1)]!) as never }], "tool_use");
    },
  };
}

let proxy: Proxy, engine: Browser;
const open: { close(): void }[] = [];
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
afterEach(() => { for (const o of open.splice(0)) o.close(); });

const signed = (): Subject => ({ type: "newsletter", title: "Signed offer", files: [{ name: "signed.eml", mime: "message/rfc822", size: 1, asset: "e1" }], fields: { seed: "0a1b2c3d", brand: "example.com" } });
const reader = (dark: boolean): Persona => personas.find((p) => p.need === "none" && prefersDark(p) === dark)!;

/** The parts of the cloud a runner needs for an email test, with the email as its one file. */
async function cloudFor(subject: Subject, assets: Record<string, Uint8Array>, who: Persona) {
  const run = newRun("0D9F2C4E-1111-4222-8333-000000000009", { url: SCENE_URL, mode: "blind", task: "", devices: "desktop", personas: [who], signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject });
  const files = await server((r) => {
    const name = r.path.slice("/asset/".length), bytes = r.path.startsWith("/asset/") ? assets[name] : undefined;
    return bytes ? { type: "application/octet-stream", body: Buffer.from(bytes) as never } : { type: "application/json", body: '{"storageId":"f1"}' };
  });
  open.push(files);
  const db = { body: JSON.stringify({ ...run, visits: [] }), visits: new Map<string, string>() };
  const lease = "lease1";
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null,
    "runs.asset": (a) => (assets[a.asset] ? `${files.base}/asset/${a.asset}` : null),
  };
  const cloud = (async (fn: string, a: Any) => table[fn]!(a)) as never;
  const claimed = { lease, uuid: run.id, body: db.body, visits: [], command: null, previous: null } as unknown as Claimed;
  const result = () => ({ ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v)) }) as Run;
  return { cloud, claimed, result };
}

/** Where an element of a scene page is on a desktop screen, so the fake reader can click it. */
async function centre(s: Scene, path: string, selector: string) {
  const context = await engine.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== SCENE_HOST) return await route.abort();
      const f = url.pathname === "/" ? { mime: "text/html", bytes: new TextEncoder().encode(s.html) } : s.files.get(url.pathname);
      return f ? await route.fulfill({ contentType: f.mime, body: Buffer.from(f.bytes) }) : await route.fulfill({ status: 404, body: "" });
    });
    const tab = await context.newPage();
    await tab.goto(new URL(path, SCENE_URL).href);
    const r = (await tab.locator(selector).first().boundingBox())!;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  } finally { await context.close(); }
}

/** The scene the runner would draw for this email, to find where things are. */
async function drawn(subject: Subject, bytes: Uint8Array) {
  const files: SceneFile[] = [{ name: subject.files[0]!.name, mime: subject.files[0]!.mime, bytes }];
  return scene(subject, files, "desktop", await emailOf(subject, files));
}

describe("email tests in the runner", () => {
  test("a newsletter reader clicks the email's row in the inbox and opens it", async () => {
    const eml = new Uint8Array(await fixture("signed.eml")), subject = signed(), row = await centre(await drawn(subject, eml), "/", 'a.row[href="/email"]');
    const { cloud, claimed, result } = await cloudFor(subject, { e1: eml }, reader(false));
    await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: fakeDns() }).play(claimed, fakeBrain([act("click", "That one", { ...row, target: "Signed offer" }), act("leave", "Seen it", { leave_reason: "satisfied" })]));
    const run = result();
    expect(run.status).toBe("finished");
    const visit = run.visits[0]!;
    expect(visit.steps.some((s) => new URL(s.url).pathname === "/email")).toBe(true);
    expect(inboxActs(visit).opened).toBe(true);
  });

  test("the audit reads the email, not the inbox, and runs the email checks with the DNS it is given", async () => {
    const eml = new Uint8Array(await fixture("signed.eml")), subject = signed(), s = await drawn(subject, eml), dns = fakeDns();
    const { audit, homeDesktop } = await subjectAuditor(engine, s, kindOf({ subject } as Setup), subject, { dns })({ url: SCENE_URL } as Setup, () => {}, new AbortController().signal);
    expect(audit.pages[0]!.text).toContain("Signed offer html");
    // The inbox list's other emails aren't in it.
    const other = /<title>([^<]+)<\/title>/.exec(new TextDecoder().decode(s.files.get("/other/1")!.bytes))![1]!;
    expect(audit.pages[0]!.text).not.toContain(other.replace(/&(amp|lt|gt|quot|#39);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[c]!));
    expect(audit.pages[0]!.url).toBe(new URL("/email", SCENE_URL).href);
    // Only the message: its subject line, sender and body, none of the mail app's own words.
    expect(audit.pages[0]!.text).toContain("Signed offer");
    expect(audit.pages[0]!.text).toContain("shop@mail.example.com");
    for (const own of ["Starred", "Drafts", "Report spam", "Reply", "Search mail", "‹ Inbox"]) expect(audit.pages[0]!.text).not.toContain(own);
    const ids = audit.checks.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["spf", "dkim", "dmarc", "mx", "spamWords"]));
    expect(Object.fromEntries(audit.checks.filter((c) => ["spf", "dkim", "dmarc", "mx"].includes(c.id)).map((c) => [c.id, c.result]))).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass", mx: "pass" });
    expect(dns.asked).toContain("txt s1._domainkey.mail.example.com");
    expect(homeDesktop.length).toBeGreaterThan(1000);
  });

  test("an email file the cloud can't hand out fails the test before any reader, instead of playing a blank email", async () => {
    for (const assets of [{}, { e1: new TextEncoder().encode("x".repeat(11 * 1024 * 1024)) }] as Record<string, Uint8Array>[]) {
      const brain = fakeBrain([act("leave", "Nothing", { leave_reason: "satisfied" })]);
      const { cloud, claimed, result } = await cloudFor(signed(), assets, reader(false));
      await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: fakeDns() }).play(claimed, brain);
      const run = result();
      expect([run.status, run.failure]).toEqual(["failed", "The email couldn’t be read. Start a new test."]);
      expect(brain.asked).toEqual([]);
      expect(run.visits.every((v) => !v.steps.length)).toBe(true);
    }
  });

  test("a pasted email with no file still plays", async () => {
    const subject: Subject = { type: "coldEmail", title: "Quick question", text: "Hi Sam,\n\nWould a short call help?", files: [], fields: { fromAddress: "ana@mail.example.com", seed: "0a1b2c3d" } };
    const { cloud, claimed, result } = await cloudFor(subject, {}, reader(false));
    await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: fakeDns() }).play(claimed, fakeBrain([act("leave", "Nothing", { leave_reason: "satisfied" })]));
    expect(result().status).toBe("finished");
    expect(result().audit!.pages[0]!.text).toContain("Would a short call help?");
  });

  test("a website-style subject without an email gets only the kind's checks and no DNS", async () => {
    const subject: Subject = { type: "page", title: "Menu", text: "Soup", fields: {}, files: [] }, dns = fakeDns();
    const { audit } = await subjectAuditor(engine, scene(subject, [], "desktop"), kindOf({ subject } as Setup), subject, { dns })({ url: SCENE_URL } as Setup, () => {}, new AbortController().signal);
    expect([audit.checks.map((c) => c.id), dns.asked, audit.pages[0]!.url]).toEqual([["cut", "pictures", "leftovers"], [], SCENE_URL]);
  });

  test("a hostile email reaches nothing outside the scene and leaves the app's top bar as it is", async () => {
    const subject: Subject = { type: "newsletter", title: "Hello", files: [{ name: "hostile.html", mime: "text/html", size: 1, asset: "h" }], fields: { fromAddress: "a@shop.example", seed: "0a1b2c3d" } };
    const top = async (html: Uint8Array) => {
      const s = await drawn({ ...subject, files: [{ ...subject.files[0]!, name: "x.html" }] }, html);
      const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", s);
      try {
        await b.open(new URL("/email", SCENE_URL).href);
        const { jpeg } = await b.picture();
        return { blocked: b.blocked, pixels: await sharp(jpeg).extract({ left: 0, top: 0, width: 1280, height: 56 }).raw().toBuffer() };
      } finally { await b.close(); }
    };
    const hostile = await top(new Uint8Array(await fixture("hostile.html"))), plain = await top(new TextEncoder().encode("<p>Hello</p>"));
    expect(hostile.blocked).toEqual([]);
    let diff = 0;
    for (let n = 0; n < plain.pixels.length; n++) diff += Math.abs(plain.pixels[n]! - hostile.pixels[n]!);
    expect(diff / plain.pixels.length).toBeLessThan(3);
  });

  test("a reader who reads in dark mode gets prefers-color-scheme: dark", async () => {
    const s = await drawn(signed(), new Uint8Array(await fixture("signed.eml")));
    for (const scheme of ["dark", "light"] as const) {
      const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", s, scheme);
      try {
        await b.open(SCENE_URL);
        expect(await b.run<boolean>("return matchMedia('(prefers-color-scheme: dark)').matches")).toBe(scheme === "dark");
      } finally { await b.close(); }
    }
  });

  test("the worker opens a dark reader's browser in dark mode", async () => {
    const eml = new Uint8Array(await fixture("signed.eml")), subject = signed();
    const { cloud, claimed, result } = await cloudFor(subject, { e1: eml }, reader(true));
    const seen: string[] = [];
    const worker = new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: fakeDns() });
    const brain = fakeBrain([act("leave", "Nothing for me", { leave_reason: "satisfied" })]), send = brain.send;
    // The first picture the reader sees is the inbox: its top bar is dark. The audit's own pictures stay light.
    brain.send = async (r, signal) => {
      const picture = JSON.stringify(r.messages).match(/"data":"([A-Za-z0-9+/=]{200,})"/)?.[1];
      if (picture && !seen.length && r.tools.some((t) => t.name === "act")) { const { data } = await sharp(Buffer.from(picture, "base64")).extract({ left: 0, top: 0, width: 200, height: 40 }).greyscale().raw().toBuffer({ resolveWithObject: true }); seen.push(String(data.reduce((a, v) => a + v, 0) / data.length)); }
      return await send(r, signal);
    };
    await worker.play(claimed, brain);
    expect(result().status).toBe("finished");
    expect(seen).toHaveLength(1);
    expect(Number(seen[0])).toBeLessThan(80);
  });

  test("Send on the reply page is stopped, and the sent page is never asked for", async () => {
    const eml = new Uint8Array(await fixture("signed.eml")), subject = signed(), s = await drawn(subject, eml);
    const row = await centre(s, "/", 'a.row[href="/email"]'), reply = await centre(s, "/email", 'header.bar a[href="/email/reply"]');
    const box = await centre(s, "/email/reply", "textarea"), sendAt = await centre(s, "/email/reply", "button.send");
    // Through the route handler: every file the browser asks the scene for.
    const asked: string[] = [], files = new Map(s.files);
    const counted: Scene = { ...s, after: () => counted, files: Object.assign(files, { get: (k: string) => { asked.push(k); return Map.prototype.get.call(files, k) as SceneFile | undefined; } }) };
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", counted);
    try {
      await b.open(new URL("/email/reply", SCENE_URL).href);
      await b.click(box);
      await b.type("Yes please, tell me more.");
      await b.click(sendAt);
      await b.settle(Date.now());
      expect(b.takeEvents().stopped).not.toBeNull();
      expect(new URL((await b.state()).url).pathname).toBe("/email/reply");
    } finally { await b.close(); }
    expect(asked).toContain("/email/reply");
    expect(asked).not.toContain("/email/sent");
    expect(b.blocked).toEqual([]);

    // A whole reader: open, reply, type, send. The step on the reply page is stopped, and it counts as a reply.
    const { cloud, claimed, result } = await cloudFor(subject, { e1: eml }, reader(false));
    await new Worker({ cloud, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: fakeDns() }).play(claimed, fakeBrain([
      act("click", "Open it", { ...row, target: "Signed offer" }), act("click", "Reply", { ...reply, target: "Reply" }),
      act("type", "Writing back", { ...box, target: "Your reply", text: "Yes please, tell me more." }), act("click", "Send", { ...sendAt, target: "Send" }),
      act("leave", "Done", { leave_reason: "satisfied" }),
    ]));
    const visit = result().visits[0]!;
    expect(visit.steps.some((st) => st.stoppedAt != null && new URL(st.url).pathname === "/email/reply")).toBe(true);
    expect(visit.steps.some((st) => new URL(st.url).pathname === "/email/sent")).toBe(false);
    expect(inboxActs(visit).replied).toBe(true);
  });
});

describe("the inbox while someone goes through it", () => {
  const letter = (): Setup => ({ url: SCENE_URL, mode: "motivation", task: "", personas: [personas[0]!], subject: { type: "newsletter", title: "Spring sale", text: "Boots are in.", files: [], fields: { fromName: "Pine Shop", seed: "ab" } } } as unknown as Setup);
  const list = async (b: CloudBrowser) => (await b.run<{ row: string; unread: boolean; when: string }[]>("return [...document.querySelectorAll('a.row')].map((r) => ({ row: r.getAttribute('href'), unread: r.classList.contains('unread'), when: r.querySelector('.when').textContent }));"))!;
  test("an email that was opened is read, one that was deleted is gone, and another reader starts afresh", async () => {
    const engine = await launch(proxy), s = scenes(letter(), [], undefined, { day: "2027-07-14" })("desktop");
    try {
      const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", s);
      await b.open(SCENE_URL);
      expect((await list(b)).find((r) => r.row === "/email")).toMatchObject({ unread: true });
      expect((await list(b)).map((r) => r.when)).toContain("Mon");
      await b.open(new URL("/email", SCENE_URL).href);
      // The way back goes through the browser's own history, which must not bring the old list.
      await b.back();
      expect((await list(b)).find((r) => r.row === "/email")).toMatchObject({ unread: false });
      await b.open(new URL("/email/deleted", SCENE_URL).href); await b.open(SCENE_URL);
      expect((await list(b)).map((r) => r.row)).not.toContain("/email");
      await b.open(new URL("/folder/trash", SCENE_URL).href);
      expect((await list(b)).map((r) => r.row)).toEqual(["/email"]);
      await b.close();
      const next = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", s);
      await next.open(SCENE_URL);
      expect((await list(next)).find((r) => r.row === "/email")).toMatchObject({ unread: true });
      await next.close();
    } finally { await engine.close(); }
  }, 60_000);
  test("the day of a test is the day where its browsers are, whenever it is drawn", () => {
    expect([dayOfTest("2027-03-08T02:00:00Z"), dayOfTest("2027-03-08T15:00:00Z")]).toEqual(["2027-03-07", "2027-03-08"]);
  });
});

test("the small faults of a newsletter's own part are found, and none of the mail app around it", async () => {
  const eml = new TextEncoder().encode(["From: Tea farm <hello@tea.example>", "To: you@example.com", "Subject: Spring teas", "MIME-Version: 1.0", "Content-Type: text/html; charset=utf-8", "",
    `<html><body><p>Hello {{first_name}}, you will recieve your order and the new teas for your kitchen from our farm this week.</p><p>Lorem ipsum dolor sit amet</p><img src="https://tea.example/a.png" width="200" height="100"><p style="font-size:9px">Prices include tax</p><a href="https://tea.example/shop">Click here</a> <a href="mailto:">Write to us</a> <a href="http://localhost:3000/x">Preview</a><p style="font-size:14px">© 2019 Tea farm</p></body></html>`].join("\r\n"));
  const subject = signed(), s = await drawn(subject, eml), { audit } = await subjectAuditor(engine, s, kindOf({ subject } as Setup), subject)({ url: SCENE_URL } as Setup, () => {}, new AbortController().signal);
  const said = (id: string) => audit.checks.filter((c) => c.id === id).map((c) => `${c.result} ${c.examples.join(" | ")}`).join(" & ");
  expect([said("textSize"), said("alt"), said("linkWords"), said("contacts"), said("testLinks"), said("year")]).toEqual(["warning 9 px: “Prices include tax”", "warning a.png", "warning “Click here”", "fail “Write to us”", "fail “Preview” goes to localhost/x", "warning “© 2019”"]);
  // A blank for the name belongs in a newsletter. Filler text doesn't.
  expect(said("leftovers")).toMatch(/^fail “[^|]*Lorem ipsum/); expect(said("leftovers")).not.toContain("| “Hello"); expect(said("slips")).toMatch(/^warning “.*recieve/);
  expect(new Set(audit.checks.map((c) => c.id)).size).toBe(audit.checks.length);
});
