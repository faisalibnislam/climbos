// The door of a shared link as a visitor meets it: the password page, what is behind it, and the PDF. The backend is stood in for by one that checks passes as the real one does.
import { NextRequest } from "next/server";
import sharp from "sharp";
import { cleanLook, usualLook } from "@climbos/engine";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { six } from "../../../../packages/engine/test/battle-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("./lost", () => ({ lost: () => {} }));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const SHARE = "s".repeat(32), PASS = `1799999999999.${"m".repeat(43)}`, RIGHT = "blue river 42";
const { visits, ...body } = six(), stored = { body: JSON.stringify(body), visits: visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), words: null, parts: null, fromAd: false, hidesNames: false, name: "Our secret nickname", host: "larkmoor.example" };
const take = (critic: string) => ({ critic, body: JSON.stringify({ critic, verdict: "Clear.", first: "Name the reader.", points: [] }) });
const review = { title: "Behind the review", kind: "question", createdAt: 1, seats: ["copy", "offer"], ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), material: JSON.stringify({ title: "Jackets", text: "Warm", shots: [{ id: "S1", device: "desktop", at: "top" }] }), advice: JSON.stringify({ do_first: "Name the reader first", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "" }), takes: [take("copy"), take("offer")], shots: ["S1"], compared: null, made: null, replies: [] };
const db = { kind: "report" as "report" | "study" | "review" | "none", locked: true, download: false, brand: null as Any | null, many: false, kept: null as string | null, slow: false, asked: [] as { fn: string; args: Any }[], printed: [] as string[], wide: false };
const shut = (a: Any) => db.locked && a.pass !== PASS, door = () => ({ locked: true, brand: db.brand });
const fake: Record<string, (a: Any) => unknown> = {
  "shares.view": (a) => (a.share !== SHARE ? null : db.kind === "report" ? (shut(a) ? door() : { ...stored, words: a.language ? "{}" : null, study: null, brand: db.brand, download: db.download }) : db.kind === "study" ? (shut(a) ? door() : { study: { uuid: "st", host: "larkmoor.example", project: null, createdAt: 1, weight: "equal", matching: null, parts: [{ uuid: "p1", name: "Parents", set: "x" }] }, brand: db.brand, download: db.download }) : null),
  "shares.part": (a) => (shut(a) ? null : stored), "shares.image": (a) => (shut(a) ? null : "https://store.invalid/pic"),
  "reviews.view": (a) => (db.kind !== "review" || a.share !== SHARE ? null : shut(a) ? door() : { ...review, brand: db.brand, download: db.download }), "reviews.sharedImage": (a) => (shut(a) || db.kind !== "review" ? null : "https://store.invalid/pic"), "desk.view": () => null,
  "links.enter": (a) => (a.share !== SHARE || db.kind === "none" ? { ok: false, why: "gone" } : !db.locked ? { ok: false, why: "open" } : db.many ? { ok: false, why: "many" } : a.password.trim() === RIGHT ? { ok: true, pass: PASS } : { ok: false, why: "wrong" }),
  "links.file": (a) => (shut(a) || !db.download ? null : { url: db.kept }), "links.makeFile": () => { if (db.slow) throw new (class extends Error { code = "slow_down"; })("Asked for many times."); return "https://store.invalid/up"; }, "links.keepFile": () => null,
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: (n: string) => (n === "RUNNER_URL" ? "https://runner.invalid" : "x"), site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.asked.push({ fn, args }); try { return structuredClone(await fake[fn]!(args)); } catch (e) { throw (e as Any).code ? new CloudError((e as Any).code, (e as Error).message) : e; } } }; });
beforeEach(() => {
  Object.assign(db, { kind: "report", locked: true, download: false, brand: null, many: false, kept: null, slow: false, asked: [], printed: [] });
  vi.stubGlobal("fetch", async (url: string, o?: { body?: unknown }) => { if (url === "https://runner.invalid/pdf") { db.printed.push(String(o!.body)); return new Response("%PDF new"); } if (url === "https://store.invalid/up") return Response.json({ storageId: "f1" }); if (url === "https://store.invalid/kept") return new Response("%PDF kept"); return new Response("pic", { headers: { "content-type": "image/jpeg" } }); });
});
const { GET, POST } = await import("../app/r/[share]/[[...image]]/route"), { proxy } = await import("@/proxy");
const at = (image?: string, share = SHARE) => ({ params: Promise.resolve({ share, ...(image ? { image: image.split("/") } : {}) }) });
const get = (o: { q?: string; image?: string; pass?: string; host?: string; share?: string } = {}) => GET(new Request(`https://climbos.test/r/x${o.q ?? ""}`, { headers: { host: o.host ?? "climbos.test", ...(o.host ? { "x-report-host": o.host } : {}), ...(o.pass ? { cookie: `other=1; link-pass=${o.pass}` } : {}) } }), at(o.image, o.share));
const post = (password: string | null, o: { q?: string; host?: string; from?: string | null; site?: string; share?: string; type?: string } = {}) => POST(new Request(`https://climbos.test/r/x${o.q ?? ""}`, { method: "POST", body: password === null ? "" : new URLSearchParams({ password }).toString(), headers: { host: o.host ?? "climbos.test", "content-type": o.type ?? "application/x-www-form-urlencoded", ...(o.host ? { "x-report-host": o.host } : {}), ...(o.from === null ? {} : { origin: o.from ?? `https://${o.host ?? "climbos.test"}` }), ...(o.site ? { "sec-fetch-site": o.site } : {}) } }), at(undefined, o.share));
const NOTHING = /larkmoor|secret|tins|buyers|battle|jackets|review|parents|report/i;

describe("the password page", () => {
  test.each(["report", "study", "review"] as const)("is all a %s link shows until the password is given, and needs no script", async (kind) => {
    db.kind = kind; const r = await get(), text = await r.text();
    expect(text).toContain("This page needs a password"); expect(text).toMatch(/<form method=post/); expect(text).not.toMatch(NOTHING); expect(text).not.toMatch(/<script|climbos|claude/i);
    expect(r.headers.get("cache-control")).toContain("no-store"); expect(r.headers.get("x-robots-tag")).toContain("noindex"); expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'.*form-action 'self'.*frame-ancestors 'none'/);
    // With "no-referrer" a browser would hide where the form comes from, and it would look like another website's.
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
    expect(await (await get({ pass: PASS })).text()).toMatch(kind === "review" ? /Name the reader first/ : /larkmoor/i);
  });
  test("carries the team's name, logo and color, and what is typed there is never HTML", async () => {
    db.brand = { company: "Ann <b>& Co", color: "#123456", website: "", footer: "", logo: "https://store.invalid/logo" }; const text = await (await get()).text();
    expect(text).toContain("Ann &lt;b&gt;&amp; Co"); expect(text).toContain("#123456"); expect(text).toContain("data:image/png;base64,"); expect(text).not.toMatch(/store\.invalid|climbos|claude/i);
    db.brand = { ...db.brand, logo: null, color: "red;}body{display:none" }; expect(await (await get()).text()).not.toContain("display:none");
  });
  test("carries the team's whole look when it has one: logo, button, fonts and its own icon in the tab", async () => {
    const png = "https://store.invalid/logo", look = cleanLook({ corners: 4, color: { button: "#c2185b" }, report: { intro: "Our words about the result" } }, usualLook("#123456"));
    const real = await sharp({ create: { width: 300, height: 60, channels: 4, background: "#112233" } }).png().toBuffer(), before = globalThis.fetch; vi.stubGlobal("fetch", async (url: string, o?: RequestInit) => (url === png ? new Response(new Uint8Array(real), { headers: { "content-type": "image/png" } }) : before(url, o)));
    db.brand = { company: "Ann & Co", color: "#123456", website: "", footer: "Ann & Co, Leeds", logo: png, look, pictures: { wide: png, icon: png }, drawn: { wide: { width: 300, height: 60, shade: "#112233" } }, fonts: {} };
    const r = await get(), text = await r.text(); expect(text).toMatch(/<img[^>]+data:image\//); expect(text).toContain("#c2185b"); expect(text).toMatch(/<link rel="?icon"? href="\/r\/s+\/icon\.png"/); expect(r.headers.get("content-security-policy")).toContain("img-src 'self' data:");
    expect(text).toContain("This page needs a password"); expect(text).toContain("name=password"); expect(text).not.toMatch(/store\.invalid|climbos|claude|Our words about/i);
    db.brand = { ...db.brand, look: null }; expect(await (await get()).text()).toMatch(/<link rel="?icon"? href="\/r\/s+\/icon\.png"/);
  });
  test("a wrong password says so and lets nobody in; too many, and it says when to come back", async () => {
    const wrong = await post("guess"), text = await wrong.text(); expect(wrong.status).toBe(403); expect(wrong.headers.get("set-cookie")).toBeNull(); expect(text).toContain("That password isn’t right"); expect(text).not.toContain("guess"); expect(text).not.toMatch(NOTHING);
    db.many = true; const many = await post(RIGHT); expect(many.status).toBe(429); expect(many.headers.get("retry-after")).toBe("3600"); expect(await many.text()).toContain("Try again in an hour"); expect(many.headers.get("set-cookie")).toBeNull();
  });
  test("tries are counted for each visitor, by the address Vercel gives", async () => {
    await POST(new Request("https://climbos.test/r/x", { method: "POST", body: "password=guess", headers: { host: "climbos.test", origin: "https://climbos.test", "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.9, 10.0.0.1" } }), at()); expect(db.asked.find((x) => x.fn === "links.enter")!.args.ip).toBe("203.0.113.9");
  });
  test("the right one goes back to the same page with a cookie for this one link", async () => {
    const r = await post(RIGHT, { q: "?lang=es&x=https://evil.example" }), cookie = r.headers.get("set-cookie")!;
    expect(r.status).toBe(303); expect(r.headers.get("location")).toBe(`/r/${SHARE}?lang=es`); expect(cookie).toContain(`link-pass=${PASS};`);
    for (const part of [`Path=/r/${SHARE}`, "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=43200"]) expect(cookie.split("; ")).toContain(part); expect(cookie).not.toMatch(/domain/i); expect(r.headers.get("cache-control")).toContain("no-store");
    expect((await post(RIGHT, { q: "?lang=//evil" })).headers.get("location")).toBe(`/r/${SHARE}`);
  });
  test("works the same on a team's own address", async () => {
    const host = "reports.agency.test", r = await post(RIGHT, { host }); expect(r.headers.get("location")).toBe(`/${SHARE}`); expect(r.headers.get("set-cookie")).toContain(`Path=/${SHARE};`); expect(db.asked.find((x) => x.fn === "links.enter")!.args).toMatchObject({ share: SHARE, host });
    const sent = proxy(new NextRequest(`https://${host}/${SHARE}`, { method: "POST", headers: { host } })); expect(sent.headers.get("x-middleware-rewrite")).toBe(`https://${host}/r/${SHARE}`);
  });
  test("takes no form from another website", async () => {
    for (const o of [{ from: "https://evil.example" }, { from: "null" }, { from: null }, { from: "https://evil.example", site: "cross-site" }, { site: "cross-site" }, { site: "same-site" }]) { const r = await post(RIGHT, o); expect([o, r.status]).toEqual([o, 403]); expect(r.headers.get("set-cookie")).toBeNull(); }
    expect(db.asked.some((x) => x.fn === "links.enter")).toBe(false); expect((await post(RIGHT, { from: null, site: "same-origin" })).status).toBe(303);
  });
  test("a form that is empty, huge or no form costs no try", async () => {
    for (const r of [await post(null), await post("   "), await post("x".repeat(9000)), await post(RIGHT, { type: "text/plain" })]) expect(r.status).toBe(403);
    expect(db.asked.some((x) => x.fn === "links.enter")).toBe(false);
  });
  test("a link that is off, over or never was answers alike; one without a password just opens", async () => {
    db.kind = "none"; expect((await get()).status).toBe(404); expect((await post(RIGHT)).status).toBe(404); expect((await post(RIGHT, { share: "nope" })).status).toBe(404); expect(await (await post(RIGHT)).text()).toBe(await (await get()).text());
    db.kind = "report"; db.locked = false; const r = await post("anything"); expect([r.status, r.headers.get("location"), r.headers.get("set-cookie")]).toEqual([303, `/r/${SHARE}`, null]);
  });
});

describe("what lies behind it", () => {
  test("a language, a picture and a PDF asked for directly are refused", async () => {
    expect(await (await get({ q: "?lang=es" })).text()).toContain("This page needs a password");
    for (const kind of ["report", "study", "review"] as const) { db.kind = kind; const r = await get({ image: kind === "review" ? "S1" : "V01-01.jpg" }); expect([kind, r.status, await r.text()]).toEqual([kind, 404, ""]); }
    db.kind = "report"; db.download = true; const pdf = await get({ image: "report.pdf" }); expect([pdf.status, pdf.headers.get("location")]).toEqual([303, `/r/${SHARE}`]); expect(db.printed).toEqual([]);
  });
  test("a picture somebody was let in to see isn't handed to the next without a password, and no browser keeps it", async () => {
    const name = /\/r\/s+\/([\w.-]+)"/.exec(await (await get({ pass: PASS })).text())![1]!, r = await get({ image: name, pass: PASS }); expect(r.status).toBe(200); expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect((await get({ image: name })).status).toBe(404); db.locked = false; expect((await get({ image: name })).headers.get("cache-control")).toContain("max-age");
  });
  test("every read carries the pass, and one that can't be a pass is left at the door", async () => {
    db.kind = "study"; await get({ pass: PASS }); expect(db.asked.map((x) => [x.fn, x.args.pass])).toEqual([["shares.view", PASS], ["shares.part", PASS]]);
    db.asked = []; await get({ pass: "x'; drop" }); expect(db.asked.every((x) => !("pass" in x.args))).toBe(true);
  });
});

describe("the PDF", () => {
  beforeEach(() => { db.locked = false; });
  test("is offered and given only when the team allows it", async () => {
    expect(await (await get()).text()).not.toMatch(/report\.pdf/); expect((await get({ image: "report.pdf" })).status).toBe(404); expect(db.printed).toEqual([]);
    db.download = true; expect(await (await get()).text()).toContain(`<a href="/r/${SHARE}/report.pdf">Download as PDF</a>`); expect(await (await get({ q: "?lang=es" })).text()).toContain(`href="/r/${SHARE}/report.pdf?lang=es">PDF</a>`); expect(await (await get({ host: "reports.agency.test" })).text()).toContain(`href="/${SHARE}/report.pdf"`);
  });
  test.each(["report", "study", "review"] as const)("of a %s says what the page says and carries all it shows", async (kind) => {
    Object.assign(db, { kind, download: true, brand: { company: "Agency", color: "#123456", website: "", footer: "", logo: null } }); const r = await get({ image: "report.pdf" });
    expect([r.status, r.headers.get("content-type"), await r.text()]).toEqual([200, "application/pdf", "%PDF new"]); expect(r.headers.get("content-disposition")).toMatch(/^attachment; .*\.pdf/); expect(r.headers.get("cache-control")).toContain("no-store");
    expect(db.printed).toHaveLength(1); expect(db.printed[0]).toContain("Agency"); expect(db.printed[0]).not.toMatch(/climbos|claude|store\.invalid|src="\/|Download as PDF/i); expect(decodeURIComponent(r.headers.get("content-disposition")!)).not.toMatch(/nickname/);
    expect(db.asked.find((x) => x.fn === "links.keepFile")!.args).toMatchObject({ share: SHARE, file: "f1" });
  });
  test("is kept: the next one asks for the same file, and any change makes it another", async () => {
    db.download = true; await get({ image: "report.pdf" }); const first = db.asked.find((x) => x.fn === "links.file")!.args.hash; expect(first).toMatch(/^[\w-]{43}$/);
    db.asked = []; db.kept = "https://store.invalid/kept"; const again = await get({ image: "report.pdf" }); expect(await again.text()).toBe("%PDF kept"); expect(db.printed).toHaveLength(1); expect(db.asked.find((x) => x.fn === "links.file")!.args.hash).toBe(first); expect(db.asked.some((x) => x.fn === "links.makeFile" || x.fn === "shares.image")).toBe(false);
    db.asked = []; db.brand = { company: "New name", color: "#123456", website: "", footer: "", logo: null }; await get({ image: "report.pdf" }); expect(db.asked.find((x) => x.fn === "links.file")!.args.hash).not.toBe(first);
  });
  test("asked for too often it waits, and a runner that is down is said so", async () => {
    Object.assign(db, { download: true, slow: true }); const r = await get({ image: "report.pdf" }); expect(r.status).toBe(429); expect(await r.text()).toContain("Try again in an hour"); expect(db.printed).toEqual([]);
    db.slow = false; vi.stubGlobal("fetch", async () => new Response(null, { status: 500 })); expect((await get({ image: "report.pdf" })).status).toBe(503);
  });
});

test("a program is told that a link has a password, a last day and downloads, and never the password", async () => {
  const { linkSaid } = await import("./link-said"), link = { share: SHARE, host: null };
  expect(linkSaid(link)).toEqual({ url: `https://climbos.test/r/${SHARE}`, password: false, last_day: null, downloads: false });
  expect(linkSaid({ ...link, host: "reports.agency.test", access: { password: true, last: { day: "2027-01-31", zone: "Asia/Dhaka", over: false }, download: true } })).toEqual({ url: `https://reports.agency.test/${SHARE}`, password: true, last_day: { date: "2027-01-31", time_zone: "Asia/Dhaka" }, downloads: true });
});
