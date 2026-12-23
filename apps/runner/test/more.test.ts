// Sequences, product emails, shelves and sheets played by the runner in WebKit, a translated page, and a site that refuses automated visits. No real Claude and no network.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { answerSummary, boardPlace, personas, readSeries, SHELF, type Asked, type Setup, type Subject, type SubjectFile } from "@climbos/engine";
import { REFUSES } from "@climbos/cloud/robots";
import type { Scene } from "@climbos/scenes";
import type { Browser } from "playwright";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners, UNSURE } from "../src/polite.ts";
import { TINY_CLIP } from "../src/tiny-clip.ts";
import { UNREAD_VIDEO } from "../src/video.ts";
import { NO_ANSWER, scenes, unreadEmail } from "../src/subject.ts";
import { PLAYS } from "../src/worker.ts";
import { desktop, ids, leave, paths, play, press, setupFor, type } from "./play.ts";
import { act, server, type Answer } from "./site.ts";

let proxy: Proxy, engine: Browser, icon: Uint8Array, shot: Uint8Array, thumb: Uint8Array;
const open: { close(): void }[] = [];
const picture = async (width: number, height: number) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#0a7" } }).png().toBuffer());
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); [icon, shot, thumb] = await Promise.all([picture(256, 256), picture(390, 844), picture(1280, 720)]); });
afterAll(async () => { await engine.close(); await proxy.close(); });
afterEach(() => { for (const o of open.splice(0)) o.close(); });

const png = (name: string, asset = name): SubjectFile => ({ name, mime: "image/png", size: 1, asset });
const bytes = (s: string) => new TextEncoder().encode(s);
const eml = (subject: string, text: string) => bytes(`From: Ada Reed <ada@larkfield.example>\r\nTo: sam@example.com\r\nSubject: ${subject}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>${text}</p><p><a href="https://larkfield.example/start">Start now</a></p><p><a href="https://larkfield.example/unsubscribe">Unsubscribe</a></p>`);
const WORDS = ["Your loaf is ready to order, and the oven is on from six each morning in Leeds.", "Three breads our neighbours buy most, with what each one is good for at lunch.", "A table is free on Friday evening if you would like to bake with us and stay for soup."];
const mail = (n: number): SubjectFile => ({ name: `${n}.eml`, mime: "message/rfc822", size: 1, asset: `e${n}` });
const series: Subject = { type: "sequence", title: "Welcome emails", files: [mail(1), mail(2), mail(3)], fields: { gaps: "0,2,5", inbox: "personal", seed: "one" } };
const mails = { e1: eml("Welcome to Larkfield", WORDS[0]!), e2: eml("What to try first", WORDS[1]!), e3: eml("Bake with us", WORDS[2]!) };

describe("a sequence", () => {
  test("a reader meets one inbox a day until they leave the list, and the audit has read every email", async () => {
    const { run, scenes, pages } = await play(proxy, setupFor(series), { assets: mails, script: [press('a[href="/email"]'), leave, press('a[href="/d/2/email"]'), press('a[href^="/d/2/email/unsubscribe/"]'), leave] });
    expect(run.failure).toBeUndefined();
    const at = paths(run.visits[0]!);
    expect(at.slice(0, 4)).toEqual(["/", "/email", "/d/2/", "/d/2/email"]);
    expect(at[4]).toMatch(/^\/d\/2\/email\/unsubscribe\//);
    expect(at).toHaveLength(5);
    expect(at.some((p) => p.startsWith("/d/3"))).toBe(false);
    expect([pages[1], pages[3]].map((t, i) => t!.includes(WORDS[i]!))).toEqual([true, true]);
    expect(new Set(scenes).size).toBe(1);
    expect(run.audit!.pages.map((p) => new URL(p.url).pathname)).toEqual(["/email", "/d/2/email", "/d/3/email"]);
    run.audit!.pages.forEach((p, i) => { expect(p.text).toContain(WORDS[i]!); expect(p.text).not.toContain(WORDS[(i + 1) % 3]!); });
    // An email's own checks come first, then the sequence's.
    expect(ids(run)).toEqual(expect.arrayContaining(["spf", "count", "repeats", "spacing"]));
    expect(ids(run).indexOf("spf")).toBeLessThan(ids(run).indexOf("repeats"));
    expect(run.audit!.checks.find((c) => c.id === "count")!.detail).toBe("3 emails over 5 days.");
    expect(readSeries(series).gaps).toEqual([0, 2, 5]);
  }, 120_000);
  test("an email that can't be read stops the test by name, before anyone is paid for", async () => {
    for (const assets of [{ ...mails, e3: new Uint8Array(0) }, { e1: mails.e1, e2: mails.e2 }] as Record<string, Uint8Array>[]) {
      const { run, asked } = await play(proxy, setupFor(series), { assets });
      expect([run.status, run.failure, asked.length]).toEqual(["failed", "The email “3.eml” couldn’t be read. Start a new test.", 0]);
      expect(unreadEmail("3.eml")).toBe(run.failure);
    }
  }, 60_000);
  test("an .html email shows the subject line that was typed for it, and the others keep their own", async () => {
    const html = { name: "2.html", mime: "text/html", size: 1, asset: "e2" }, subject: Subject = { ...series, files: [mail(1), html, mail(3)], fields: { ...series.fields, subjects: "\nA typed line\n", fromName: "Ada Reed", fromAddress: "ada@larkfield.example" } };
    const { run, pages } = await play(proxy, setupFor(subject), { assets: { ...mails, e2: bytes(`<p>${WORDS[1]}</p>`) }, script: [leave, leave, leave] });
    expect(run.failure).toBeUndefined();
    expect(pages).toHaveLength(3);
    expect([pages[0]!.includes("Welcome to Larkfield"), pages[1]!.includes("A typed line"), pages[2]!.includes("Bake with us")]).toEqual([true, true, true]);
    for (const t of pages) expect(t).not.toContain("Welcome emails");
  }, 60_000);
  test("a picture belongs to the email that shows it", async () => {
    const withPicture = (n: number) => bytes(`Subject: Email ${n}\r\nFrom: Ada <ada@larkfield.example>\r\nContent-Type: text/html\r\n\r\n<p>${WORDS[n - 1]}</p><img src="https://larkfield.example/${n}.png" width="100" height="100">`);
    const subject: Subject = { ...series, files: [...series.files, { ...png("a.png"), source: "https://larkfield.example/1.png" }, { ...png("b.png"), source: "https://larkfield.example/2.png" }] };
    const { run, scenes } = await play(proxy, setupFor(subject), { assets: { e1: withPicture(1), e2: withPicture(2), e3: mails.e3, "a.png": icon, "b.png": thumb } });
    expect(run.failure).toBeUndefined();
    const { files } = scenes[0] as Scene, page = (path: string) => Buffer.from(files.get(path)!.bytes).toString();
    /** The pictures an email's own page shows, by their size. Day 2 also keeps the first email to read again, with its picture. */
    const shows = (path: string) => [...files].filter(([p, f]) => f.mime.startsWith("image/") && page(path).includes(`"${p}"`)).map(([, f]) => f.bytes.length);
    expect([shows("/email"), shows("/d/2/email")]).toEqual([[icon.length], [thumb.length]]);
  }, 90_000);
});

test("a product email is told its moment, and checked for it", async () => {
  const subject: Subject = { type: "productEmail", title: "", files: [mail(1)], fields: { moment: "reset", brand: "Larkfield", seed: "one" } };
  const { run, asked } = await play(proxy, setupFor(subject), { assets: { e1: eml("News from us", "Hello there, this is our news for the week.") }, script: [press('a[href="/email"]'), leave] });
  expect(run.failure).toBeUndefined();
  expect(paths(run.visits[0]!)).toEqual(["/", "/email"]);
  expect(JSON.stringify(asked.find((r) => !r.schema)!.messages[0])).toContain("You asked Larkfield to reset your password a minute ago.");
  expect(run.audit!.checks.filter((c) => ["next", "subject", "expires"].includes(c.id) && c.result === "warning").map((c) => c.id)).toEqual(["subject", "expires"]);
}, 90_000);

const listing: Subject = { type: "appListing", title: "Loaf Timer", text: "Know when your bread is ready. Set one timer for each loaf.", files: [png("icon.png"), png("1.png"), png("2.png"), png("3.png")], fields: { icon: "icon.png", subtitle: "Timers for home bakers", maker: "Larkfield", category: "Food", price: "Free", term: "bread timer", seed: "one" } };
const pictures = () => ({ "icon.png": icon, "1.png": shot, "2.png": shot, "3.png": shot });
const place = (s: Scene, item: string) => { const hrefs = [...s.html.matchAll(/href="(\/item\/[^"/]+)"/g)].map((m) => m[1]); return hrefs.indexOf(item) + 1; };

describe("a shelf", () => {
  test("two shoppers see the app in different places, and Get ends on the study's page", async () => {
    const setup = setupFor(listing, desktop.slice(0, 2)), { run, scenes } = await play(proxy, setup, { assets: pictures(), script: [press(`a[href="${SHELF.own}"]`), press(`a[href="${SHELF.get}"]`), leave] });
    expect(run.failure).toBeUndefined();
    for (const v of run.visits) expect(paths(v)).toEqual(["/", SHELF.own, SHELF.get]);
    expect(scenes.map((s) => place(s, SHELF.own))).toEqual(setup.personas.map((p) => boardPlace(setup, p.id)));
    expect(new Set(scenes.map((s) => place(s, SHELF.own))).size).toBe(2);
    expect(run.visits.map((v) => v.onScreen)).toEqual([true, true]);
    expect(ids(run)).toEqual(expect.arrayContaining(["name", "shots", "icon"]));
    // Its pictures were measured, not only counted.
    expect(run.audit!.checks.filter((c) => ["shots", "icon"].includes(c.id)).map((c) => c.result)).toEqual(["pass", "pass"]);
    // The audit reads the app's own page, not the results around it.
    expect(run.audit!.pages[0]!.text).toContain("Know when your bread is ready.");
  }, 120_000);
  test("a picture that can't be shown stops the test before anyone is paid for", async () => {
    const { run, asked } = await play(proxy, setupFor(listing), { assets: { ...pictures(), "2.png": bytes("not a picture") } });
    expect([run.status, asked.length]).toEqual(["failed", 0]);
    expect(run.failure).toContain("“2.png”");
  }, 60_000);

  const clip: Subject = { type: "youtube", title: "Bread in one hour", text: "How to bake a loaf before lunch.", files: [png("thumb.png"), { name: "a.mp4", mime: "video/mp4", size: 1, asset: "clip" }], fields: { channel: "Larkfield", topic: "baking", seconds: "2", seed: "one" } };
  test("a video is shown as its frames and never as a video", async () => {
    const { run, scenes, pages } = await play(proxy, setupFor(clip), { assets: { "thumb.png": thumb, clip: Buffer.from(TINY_CLIP, "base64") }, script: [press(`a[href="${SHELF.own}"]`), press(`a[href="${SHELF.watch}"]`), leave] });
    expect(run.failure).toBeUndefined();
    expect(paths(run.visits[0]!)).toEqual(["/", SHELF.own, SHELF.watch]);
    const all = [scenes[0]!.html, ...[...scenes[0]!.files.values()].filter((f) => f.mime.startsWith("text/html")).map((f) => Buffer.from(f.bytes).toString())].join("\n");
    expect(all).not.toMatch(/<video|\.mp4/i);
    expect([...scenes[0]!.files].filter(([p, f]) => p.startsWith("/f/v/") && f.mime === "image/jpeg" && f.bytes.length > 0).length).toBeGreaterThan(0);
    expect(pages[1]).toContain("The first seconds, sound off");
    const { checks } = run.audit!;
    expect(checks.map((c) => c.id)).toEqual(expect.arrayContaining(["title", "thumb", "opening"]));
    expect(checks.find((c) => c.id === "thumb")!.result).toBe("pass");
    expect(checks.find((c) => c.id === "opening")!.detail).toContain("under 5 seconds");
  }, 120_000);
  test("a video that can't be read only stops the test when there is no thumbnail to judge", async () => {
    const broken = { "thumb.png": thumb, clip: bytes("not a video") };
    const { run, pages } = await play(proxy, setupFor(clip), { assets: broken, script: [press(`a[href="${SHELF.own}"]`), leave] });
    expect(run.failure).toBeUndefined();
    expect(pages[1]).toContain("This video has no opening to show.");
    // The report says that nobody saw the opening, and why.
    expect(run.audit!.checks.find((c) => c.id === "opening")).toMatchObject({ result: "notChecked", detail: "The video couldn’t be read, so nobody saw its opening." });
    expect(run.audit!.checks.some((c) => c.id === "captions")).toBe(false);
    const alone = await play(proxy, setupFor({ ...clip, files: clip.files.slice(1) }), { assets: broken });
    expect([alone.run.status, alone.run.failure, alone.asked.length]).toEqual(["failed", UNREAD_VIDEO, 0]);
  }, 90_000);
});

describe("sheets", () => {
  test("each customer reads one support exchange, their own", async () => {
    const text = "=== Exchange 1 ===\nMy parcel is two weeks late.\n--- reply ---\nWe sent a new one today.\n=== Exchange 2 ===\nThe app logs me out.\n--- reply ---\nUpdate it to version four.";
    const { run, pages } = await play(proxy, setupFor({ type: "support", title: "Replies", text, files: [], fields: { company: "Larkfield", from: "person", seed: "one" } }, desktop.slice(0, 2)));
    expect(run.failure).toBeUndefined();
    expect(pages.map((t) => [t.includes("two weeks late") && t.includes("a new one today"), t.includes("logs me out") || t.includes("version four")])).toEqual([[true, false], [false, true]]);
    expect(ids(run).length).toBeGreaterThan(0);
    // The audit read both, since the report is about both.
    expect(run.audit!.pages.map((p) => p.text).join("\n")).toMatch(/a new one today[\s\S]*version four/);
  }, 90_000);
  test("pieces of one company's writing are read as pages, and checked against its rules", async () => {
    const text = "=== Home page ===\nWe bake bread by hand.\n=== Careers ===\nLeverage synergies with our world-class team!!!";
    const { run, pages } = await play(proxy, setupFor({ type: "brandVoice", title: "Larkfield", text, files: [], fields: { company: "Larkfield", never: "synergies", seed: "one" } }));
    expect(run.failure).toBeUndefined();
    expect(pages[0]).toContain("We bake bread by hand.");
    expect(run.audit!.checks.some((c) => c.result === "warning" && JSON.stringify(c).includes("synergies"))).toBe(true);
    expect(run.audit!.pages.map((p) => p.text).join("\n")).toContain("Leverage synergies");
  }, 90_000);

  const ask: Subject = { type: "aiAnswer", title: "Larkfield Bakery", files: [], fields: { category: "a bakery for an office lunch", rivals: "Oat & Rye", seed: "one" } };
  const answered = (question: string, answer: string): Asked => ({ question, answer, sources: [{ host: "food.example", title: "Lunch in Leeds" }], searches: 1, at: "2026-12-22T09:00:00Z", model: "claude-opus-5-5" });
  test("each buyer reads the answer to their own question, and one the assistant left without an answer isn't played", async () => {
    const situations = { V01: "Who delivers bread to offices?", V02: "Best bakery in Leeds?", V03: "Where do I get a cake today?" }, people = desktop.slice(0, 3);
    // The first answer is from before a restart. The second is asked for now, and the third never comes.
    const { run, asked, pages } = await play(proxy, setupFor(ask, people, { mode: "motivation", situations }), { answers: { V01: answered(situations.V01, "Oat & Rye is a good pick.") }, assistant: (q) => (q === situations.V02 ? "Try Larkfield Bakery first." : "") });
    expect(run.failure).toBeUndefined();
    expect(asked.filter((r) => r.search).map((r) => r.messages[0]!.content)).toEqual([situations.V02, situations.V03, situations.V03]);
    expect(pages.map((t) => [t.includes("Who delivers bread"), t.includes("Oat & Rye"), t.includes("Best bakery in Leeds?"), t.includes("Larkfield")])).toEqual([[true, true, false, false], [false, false, true, true]]);
    expect(run.visits.map((v) => ["finished" in v.status, v.steps.length])).toEqual([[true, 1], [true, 1], [false, 0]]);
    expect(answerSummary(run)!.leftOut.map((x) => x.persona.id)).toEqual([people[2]!.id]);
    expect(NO_ANSWER).toBe("The assistant’s answer is missing.");
    // A page is never drawn without its answer, also when someone without one gets that far.
    const drawn = scenes(setupFor(ask, people), [], undefined, { answers: () => ({ V01: answered(situations.V01, "Oat & Rye is a good pick.") }) });
    expect(() => drawn("desktop", people[0]!.id)).not.toThrow();
    expect(() => drawn("desktop", people[1]!.id)).toThrow(NO_ANSWER);
    // The audit's page is nobody's answer, so it names no brand.
    expect(JSON.stringify(run.audit!.pages)).not.toMatch(/Larkfield|Oat & Rye/);
  }, 90_000);
});

/** A small site with a robots.txt, a page behind a redirect, forms and links elsewhere. */
const shop = (robots: Answer, o: { home?: Answer; lang?: string } = {}) => (r: { path: string; method: string }): Answer => {
  const path = r.path.split("?")[0]!, page = (title: string, body: string, lang = o.lang ?? "en"): Answer => ({ body: `<!doctype html><html lang="${lang}"><head><title>${title}</title></head><body><nav><a href="/menu">Menu</a></nav><h1>${title}</h1>${body}</body></html>` });
  switch (path) {
    case "/robots.txt": return robots;
    case "/": return o.home ?? page("Larkfield Bakery", `<p>${WORDS.join(" ")}</p><p><a id=closed href="/private/list">Staff list</a></p><p><a id=sent href="/go">Offers</a></p><p><a id=moved href="/moved">Bread</a></p><form action="/find"><input name=q id=q placeholder=Search><button id=find>Search</button></form><form method=post action="/join"><select name=size><option>S</option></select><button id=join>Go on</button></form>`);
    case "/menu": return page("Menu", `<p>${WORDS[1]}</p>`);
    case "/go": return { status: 302, body: "", headers: { location: "/private/offers" } };
    case "/moved": return { status: 301, body: "", headers: { location: "/bread" } };
    case "/bread": return page("Bread", `<p>${WORDS[1]}</p>`);
    case "/sitemap.xml": case "/favicon.ico": return { status: 404, body: "" };
    default: return page("Reached", `<p>Reached ${path}</p>`);
  }
};
const rules = (text: string): Answer => ({ type: "text/plain", body: text });
const site = async (...a: Parameters<typeof shop>) => { const s = await server(shop(...a)); open.push(s); return s; };
const polite = (url: string, o: Partial<Setup> = {}) => setupFor(undefined, desktop.slice(0, 1), { url: `${url}/`, polite: true, ...o });

/** A browser as a visitor of somebody else's site gets it. */
const visitor = () => CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, new Manners({ allowPrivate: true }));

describe("a site that isn't the team's own", () => {
  test("one that refuses automated visits is left alone, and no visitor is played", async () => {
    const wall: Answer = { body: "<!doctype html><title>Just a moment...</title><p>Checking your browser before you go on.</p>" };
    const sites: [string, Parameters<typeof shop>, string][] = [
      ["robots", [rules("User-agent: *\nDisallow: /")], REFUSES], ["by name", [rules("User-agent: climbOS\nDisallow: /\n\nUser-agent: *\nAllow: /")], REFUSES],
      ["403", [rules(""), { home: { status: 403, body: "No" } }], REFUSES], ["429", [rules(""), { home: { status: 429, body: "No" } }], REFUSES], ["401", [rules(""), { home: { status: 401, body: "No" } }], REFUSES],
      ["check", [rules(""), { home: wall }], REFUSES], ["unreadable", [{ status: 503, body: "" }], UNSURE],
      ["sent away", [rules("User-agent: *\nDisallow: /private"), { home: { status: 302, body: "", headers: { location: "/private/home" } } }], REFUSES],
    ];
    for (const [name, answers, why] of sites) {
      const s = await site(...answers), { run, asked } = await play(proxy, polite(s.base));
      expect([name, run.status, run.failure, asked.length, run.visits.flatMap((v) => v.steps).length]).toEqual([name, "failed", why, 0, 0]);
      expect([name, s.requests.filter((r) => r.path.startsWith("/private")).length]).toEqual([name, 0]);
      if (["robots", "by name", "unreadable"].includes(name)) expect([name, s.requests.filter((r) => r.path !== "/robots.txt").length]).toEqual([name, 0]);
    }
    expect(REFUSES).toBe("This site refuses automated visits, so climbOS didn’t test it.");
  }, 180_000);

  test("without polite the same site plays as before", async () => {
    const s = await site(rules("User-agent: *\nDisallow: /")), { run } = await play(proxy, polite(s.base, { polite: undefined }), { script: [press("#closed"), leave] });
    expect([run.status, run.failure]).toEqual(["finished", undefined]);
    expect(paths(run.visits[0]!)).toEqual(["/", "/private/list"]);
  }, 120_000);

  test("visitors never open what robots.txt closes, not even through a redirect, and send no form", async () => {
    const s = await site(rules("User-agent: *\nDisallow: /private\nDisallow: /sitemap.xml"));
    const back = act("back", "Not here"), { run, pages } = await play(proxy, polite(s.base), { script: [press("#closed"), back, press("#sent"), back, press("#moved"), back, type("#q", "rye bread"), press("#find"), back, press("#join"), leave] });
    expect(run.failure).toBeUndefined();
    const closed = s.requests.filter((r) => /^\/(?:private|find|join|sitemap)/.test(r.path)).map((r) => `${r.method} ${r.path}`);
    expect(closed).toEqual([]);
    const v = run.visits[0]!;
    expect(pages[1]).toContain("The study doesn’t open this page");
    expect(pages[3]).toContain("The study doesn’t open this page");
    // A page that only moved is reached as anyone would reach it.
    expect([pages[5]!.includes("Bread"), paths(v)[5]]).toEqual([true, "/bread"]);
    expect(pages[8]).toContain("The study doesn’t send forms");
    // Nobody pressed anything final, and no click counts as dead.
    expect(v.steps.slice(0, 9).map((x) => [x.nothingHappened, x.stoppedAt])).toEqual(Array(9).fill([false, undefined]));
    // The report's writer knows which pages are the study's own.
    expect(s.requests.filter((r) => r.path === "/robots.txt").length).toBeLessThan(4);
  }, 180_000);
  test("no way of sending a form gets through, and a final button is still reported as one", async () => {
    const forms = `<!doctype html><title>Forms</title><h1>Forms</h1><form id=a action="/sent/a"><input name=q></form><form id=b method=post action="/sent/b"><input name=size></form>
      <form id=c action="/sent/c"><input type=email name=email><button id=send>Join</button></form><form id=d action="/sent/d"><button id=other formaction="/sent/other">Go on</button></form>
      <div id=host></div><script>const r = document.getElementById("host").attachShadow({ mode: "closed" }); r.innerHTML = '<form action="/sent/e"><input name=q><button>Find</button></form>'; window.inside = r.querySelector("button");</script>`;
    const s = await site(rules(""), { home: { body: forms } }), b = await visitor();
    try {
      for (const [how, at] of [["document.getElementById('a').submit()", "/sent/a"], ["document.getElementById('a').requestSubmit()", "/sent/a"], ["document.getElementById('b').submit()", "/sent/b"], ["document.getElementById('other').click()", "/sent/other"], ["window.inside.click()", "/sent/e"]] as const) {
        await b.open(`${s.base}/`);
        await b.run(`setTimeout(() => { ${how} }, 0)`);
        await b.settle(Date.now());
        expect([how, new URL(b.tab.url()).pathname, (await b.text()).includes("doesn’t send forms"), b.takeEvents().stopped]).toEqual([how, at, true, null]);
      }
      await b.open(`${s.base}/`);
      await b.run("document.getElementById('send').click()");
      await b.settle(Date.now());
      expect([new URL(b.tab.url()).pathname, b.takeEvents().stopped]).toEqual(["/", "Join"]);
    } finally { await b.close(); }
    expect(s.requests.filter((r) => r.path.startsWith("/sent"))).toEqual([]);
  }, 90_000);
  test("a robots.txt that never ends counts as unread after a while, and Stop ends the wait at once", async () => {
    const slow = http.createServer((_, a) => { a.writeHead(200, { "content-type": "text/plain" }); const t = setInterval(() => a.write("#"), 50); a.on("close", () => clearInterval(t)); });
    await new Promise<void>((go) => slow.listen(0, "127.0.0.1", go));
    open.push({ close: () => { slow.closeAllConnections(); slow.close(); } });
    const base = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`, since = Date.now();
    expect(await new Manners({ allowPrivate: true }, 1).may(`${base}/`)).toBe("unknown");
    expect(Date.now() - since).toBeLessThan(3000);
    const begun = Date.now(), { run, asked } = await play(proxy, polite(base), { during: (e) => void setTimeout(() => e.cancel(), 1000) });
    expect(Date.now() - begun).toBeLessThan(6000);
    expect([run.status, run.failure, asked.length]).toEqual(["failed", undefined, 0]);
  }, 60_000);
  test("a test that goes on after a restart asks again before anyone is played", async () => {
    let robots = rules(""), home: Answer | undefined;
    const s = await server((r) => shop(robots, { home })(r)); open.push(s);
    const setup = polite(s.base, { personas: desktop.slice(0, 2) }), whole = (await play(proxy, setup)).run, stored = { audit: whole.audit, site: whole.site }, first = whole.visits.slice(0, 1);
    expect(whole.status).toBe("finished");
    for (const [answer, page, why] of [[{ status: 503, body: "" }, undefined, UNSURE], [rules("User-agent: *\nDisallow: /"), undefined, REFUSES], [rules(""), { status: 403, body: "No" }, REFUSES]] as [Answer, Answer | undefined, string][]) {
      robots = answer; home = page;
      const fresh = await play(proxy, setup, { stored }), one = await play(proxy, setup, { stored, visits: first });
      expect([fresh.run.status, fresh.run.failure, fresh.asked.length, fresh.run.visits.flatMap((v) => v.steps).length]).toEqual(["failed", why, 0, 0]);
      // Who was played already stays as they were: nothing is written over them, and nobody else has a step.
      expect([one.run.status, one.run.failure, one.asked.length]).toEqual(["interrupted", why, 0]);
      expect(one.run.visits.map((v) => [v.id, v.steps.length])).toEqual([["V02", 0]]);
    }
    // When everyone was played, only the report is left, and that asks nothing of the site.
    const report = await play(proxy, setup, { stored, visits: whole.visits });
    expect([report.run.status, report.run.failure]).toEqual(["finished", undefined]);
    robots = rules(""); home = undefined;
    expect((await play(proxy, setup, { stored, visits: first })).run.status).toBe("finished");
  }, 180_000);
  test("a polite visit asks for its language, and a redirect to an app ends as it does on any visit", async () => {
    const s = await server((r) => (r.path === "/app" ? { status: 302, body: "", headers: { location: "larkfield://open" } } : shop(rules(""))(r))); open.push(s);
    const seen: unknown[] = [], ends: string[] = [];
    for (const manners of [undefined, new Manners({ allowPrivate: true })]) for (const locale of ["de-DE", "en-US", "fr"]) {
      const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, locale, undefined, undefined, manners);
      try {
        await b.open(`${s.base}/menu`);
        seen.push(s.requests.filter((r) => r.path === "/menu").at(-1)!.headers["accept-language"]);
        if (locale !== "fr") continue;
        const since = Date.now();
        ends.push(await b.open(`${s.base}/app`).then(() => "opened", (e: Error) => e.message));
        expect(Date.now() - since).toBeLessThan(10_000);
      } finally { await b.close(); }
    }
    // The same language first. What follows it is the browser's own habit: WebKit adds "de;q=0.9" on a Mac and nothing on Linux.
    const asked = (header: unknown) => String(header).split(",")[0];
    expect(seen.slice(3).map(asked)).toEqual(seen.slice(0, 3).map(asked));
    expect(seen[0]).toMatch(/^de-DE/);
    expect(ends[1]).toBe(ends[0]);
  }, 120_000);
  test("what a page's own script sends is held back on a polite visit, and goes out on any other", async () => {
    const body = "<!doctype html><title>Home</title><h1>Home</h1><p>Words</p>", s = await site(rules(""), { home: { body } });
    const send = "fetch('/did/fetch', { method: 'POST', body: '1' }).catch(() => {}); fetch('/did/read').catch(() => {}); const x = new XMLHttpRequest(); x.open('PUT', '/did/xhr'); x.send('1'); navigator.sendBeacon('/did/beacon', '1');";
    for (const manners of [undefined, new Manners({ allowPrivate: true })]) {
      const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, undefined, undefined, undefined, manners), from = s.requests.length;
      try {
        await b.open(`${s.base}/`);
        await b.run(send);
        await new Promise((go) => setTimeout(go, 1500));
        const did = s.requests.slice(from).filter((r) => r.path.startsWith("/did")).map((r) => r.path).sort();
        expect(did).toEqual(manners ? ["/did/read"] : ["/did/beacon", "/did/fetch", "/did/read", "/did/xhr"]);
      } finally { await b.close(); }
    }
  }, 60_000);
  test("a site that sends visits in circles doesn't open, and a closed page isn't shown in a frame either", async () => {
    const s = await server((r): Answer => (r.path === "/robots.txt" ? rules("User-agent: *\nDisallow: /closed") : r.path === "/round" ? { status: 302, body: "", headers: { location: "/round" } } : r.path === "/closed" ? { body: "<p>Never</p>" } : { body: '<!doctype html><title>Home</title><h1>Home</h1><iframe src="/closed"></iframe>' }));
    open.push(s);
    const b = await visitor();
    try {
      await expect(b.open(`${s.base}/round`)).rejects.toThrow("The site kept sending the visit elsewhere.");
      expect(s.requests.filter((r) => r.path === "/round").length).toBeLessThan(13);
      await b.open(`${s.base}/`);
      expect([b.said, await b.tab.frames()[1]!.evaluate("document.body.innerText")]).toEqual(["yes", expect.stringContaining("doesn’t open this page")]);
      expect(s.requests.some((r) => r.path === "/closed")).toBe(false);
    } finally { await b.close(); }
  }, 60_000);
});

test("a translated page is checked for the language it says it is in and what was left in English", async () => {
  const s = await site(rules(""), { lang: "en" }), german = personas.find((p) => p.language === "German") ?? { ...desktop[0]!, language: "German", english: "fluent" as const };
  const { run } = await play(proxy, setupFor(undefined, [german], { url: `${s.base}/`, translated: { language: "de" } }));
  expect(run.failure).toBeUndefined();
  const of = (id: string) => run.audit!.checks.find((c) => c.id === id);
  expect([of("declared")?.result, of("leftover")?.result]).toEqual(["warning", "warning"]);
  expect(of("declared")!.examples.join()).toContain(": en");
}, 120_000);

test("the runner says it plays the new types", () => {
  expect(PLAYS).toEqual(expect.arrayContaining(["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"]));
});
