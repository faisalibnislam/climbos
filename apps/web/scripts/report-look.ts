// Takes pictures of finished reports of works read part by part, in the real app and as a shared page and a PDF, to be looked at by a person. It checks nothing itself.
// Usage: cd apps/runner && node --import tsx ../web/scripts/report-look.ts <folder for the pictures> [part of a picture's name]...
//
// Everything is local: the reports are the made-up ones of packages/engine/test/reading-reports.ts, the backend is apps/cloud's own functions in memory, and the web app is a
// development server on a free port with a build folder of its own (.next-report), which is removed at the end. Only the faces come from climbOS's own address for them.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net, { type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ads, article, film, novel, sized } from "../../../packages/engine/test/reading-reports.ts";
import { faceStore, reportHtml, scorecard, gradeScale, versusHtml, type Run } from "../../../packages/engine/src/index.ts";

const web = resolve(import.meta.dirname, ".."), root = resolve(web, "../.."), out = resolve(process.argv[2] ?? "report-pictures"), only = process.argv.slice(3), SECRET = "look-secret", BUILD = ".next-report";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const { chromium } = createRequire(join(root, "apps/runner/package.json"))("playwright") as Any;
const from = createRequire(join(root, "apps/cloud/package.json")), { convexTest } = await import(pathToFileURL(from.resolve("convex-test")).href);
const cloud = (path: string) => import(pathToFileURL(join(root, "apps/cloud/convex", path)).href);
mkdirSync(out, { recursive: true });

// ---- The backend

const kept = new Map(["tsconfig.json", "next-env.d.ts"].map((f) => [f, readFileSync(join(web, f), "utf8")])), port = () => new Promise<number>((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port: p } = s.address() as AddressInfo; s.close(() => done(p)); }); });
const nextPort = await port(), site = `http://localhost:${nextPort}`, EMAIL = "ann@climbos.test";
Object.assign(process.env, { WEB_SECRET: SECRET, MAIL: "off", SEAL_KEY: Buffer.alloc(32, 7).toString("base64url"), SITE_URL: site });
const folder = join(root, "apps/cloud/convex"), modules = Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]s$/.test(f) && !f.endsWith(".d.ts")).map((f) => [`../convex/${f}`, () => cloud(f)]));
const { internal: i } = await cloud("_generated/api.js"), { totpAt } = await cloud("lib.ts"), { createTeam } = await cloud("teams.ts"), t = convexTest((await cloud("schema.ts")).default, modules);
await t.run(async (c: Any) => { await c.db.insert("users", { email: EMAIL, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
await t.mutation(i.auth.start, { email: EMAIL, ip: "look" });
const mail = await t.run(async (c: Any) => (await c.db.query("outbox").collect()).filter((m: Any) => /^\d{6}/.test(m.subject)).at(-1));
const signed = await t.action(i.auth.choose, { email: EMAIL, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: "look", client: "web", device: "Look" }), { secret } = await t.mutation(i.auth.beginTotp, { token: signed.token });
await t.mutation(i.auth.confirmTotp, { token: signed.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });

const versions = ads().map((a) => a.run), going = ((r: Run): Run => ({ ...r, id: "going", status: "running", analysis: undefined, visits: r.visits.map((v, n) => (n > 6 ? { ...v, status: { waiting: {} }, steps: [], interview: undefined, leaveReason: "not_leaving" } : v.steps.length < 5 ? v : { ...v, status: { browsing: {} }, interview: undefined, leaveReason: "not_leaving", steps: v.steps.slice(0, 5) })) }) as Run)(novel().run);
const stored: { run: Run; pair?: { pair: string; side: number; relation: string } }[] = [novel().run, article().run, film().run, sized(45, 50).run, going].map((run) => ({ run }));
stored.push(...versions.map((run, side) => ({ run, pair: { pair: "11111111-1111-4111-8111-111111111111", side, relation: "versions" } })));
const uuid = (run: Run) => `00000000-0000-4000-8000-${String(stored.findIndex((s) => s.run.id === run.id) + 1).padStart(12, "0")}`;
await t.run(async (c: Any) => {
  const user = await c.db.query("users").withIndex("by_email", (q: Any) => q.eq("email", EMAIL)).unique(), team = user.lastTeam ?? (await createTeam(c, user._id, "Ann’s team")), now = Date.now();
  await c.db.patch(user._id, { lastTeam: team });
  for (const { run, pair } of stored) {
    const n = run.visits.length, done = run.visits.filter((v) => "finished" in v.status).length, live = run.status === "running";
    const id = await c.db.insert("runs", { team, by: user._id, uuid: uuid(run), source: "web", place: "cloud", host: "saltroad.example", status: live ? "running" : "finished", subject: run.setup.subject!.type, title: run.setup.subject!.title, visitors: n, done, charged: 1_200_000, held: 0, limit: 10_000_000, attempts: 0, date: now - 600_000, updatedAt: now, score: scorecard(run)?.overall, scale: gradeScale(run), body: JSON.stringify({ ...run, id: uuid(run), visits: [] }), ...(live ? { stage: "Visitors are browsing", lease: "l", leaseUntil: now + 9e6 } : {}), ...pair }).catch(async (e: Error) => { throw new Error(`The backend didn’t take ${run.id}: ${e.message}`); });
    for (const v of run.visits) await c.db.insert("visits", { run: id, visit: v.id, body: JSON.stringify(v), updatedAt: now });
  }
});
let line: Promise<unknown> = Promise.resolve();
const inTurn = <T>(go: () => Promise<T>): Promise<T> => { const next = line.then(go, go); line = next.catch(() => {}); return next; };
const backend = http.createServer((q, r) => void (async () => {
  const parts: Buffer[] = [];
  for await (const p of q) parts.push(p as Buffer);
  const a: Response = await inTurn(() => t.fetch(new URL(q.url!, "http://local").pathname, { method: q.method, headers: { authorization: q.headers.authorization ?? "", "content-type": "application/json" }, body: Buffer.concat(parts).toString() }));
  r.writeHead(a.status, { "content-type": "application/json" }).end(await a.text());
})().catch((e: unknown) => { console.error(e); r.writeHead(500).end(); }));
await new Promise<void>((done) => backend.listen(0, "127.0.0.1", done));

// ---- The web app, and a browser in front of it

const next = spawn(process.execPath, [createRequire(join(web, "package.json")).resolve("next/dist/bin/next"), "dev", "-p", String(nextPort)], { cwd: web, detached: true, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "development", NEXT_DIST_DIR: BUILD, NEXT_TELEMETRY_DISABLED: "1", CLOUD_URL: `http://127.0.0.1:${(backend.address() as AddressInfo).port}`, WEB_SECRET: SECRET, SITE_URL: site, CLIMBOS_COMING: "1" } as unknown as NodeJS.ProcessEnv });
const close = () => { try { process.kill(-next.pid!, "SIGKILL"); } catch { /* gone */ } backend.close(); backend.closeAllConnections(); rmSync(join(web, BUILD), { recursive: true, force: true }); for (const [f, was] of kept) if (readFileSync(join(web, f), "utf8") !== was) writeFileSync(join(web, f), was); };
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { close(); process.exit(1); });
let said = "";
await new Promise<void>((done, failed) => { const read = (d: Buffer) => { said += d; if (/Ready in/.test(said)) done(); }; next.stdout!.on("data", read); next.stderr!.on("data", read); next.on("exit", () => failed(new Error(said))); });
const browser = await chromium.launch();
/** One picture: of a page of the app, or of a page that stands alone. */
async function take(file: string, where: string | { html: string }, width: number, theme: "light" | "dark") {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce" }), page = await context.newPage();
  await context.addCookies([{ name: "climbos", value: signed.token, url: site }, { name: "theme", value: theme, url: site }]);
  page.on("console", (m: Any) => { if (m.type() === "error" && !/hydrat|Failed to load/i.test(m.text())) console.log(`${file}: ${m.text().slice(0, 300)}`); });
  page.on("response", (r: Any) => { if (r.status() >= 400 && !r.url().includes("/api/favicon/")) console.log(`${file}: ${r.status()} ${r.url()}`); });
  page.on("pageerror", (e: Any) => console.log(`${file}: ${e.message.slice(0, 300)}`));
  if (typeof where === "string") {
    await page.goto(where, { timeout: 120_000 });
    await page.waitForFunction(() => document.querySelector("[data-report],[data-selectable],.rf,#live-stage,input[type=range]") !== null, undefined, { timeout: 20_000 }).catch(() => console.log(`${file}: nothing was drawn`));
    await page.waitForTimeout(1500);
    // The app scrolls inside its panel. A window as tall as what is in it shows everything at once.
    const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].map((e) => e.scrollHeight)));
    await page.setViewportSize({ width, height: Math.min(9000, tall + 260) });
    await page.waitForTimeout(500);
  } else { await page.setContent(where.html.replace("img-src data:", "img-src https: data:"), { waitUntil: "load" }); await page.waitForTimeout(400); }
  // Nothing may be wider than the window.
  const over = await page.evaluate((w: number) => [...document.querySelectorAll(".rf *, [data-report] *")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.right > w + 1 && getComputedStyle(e).position !== "absolute" && !e.closest(".rf-scroll,.rf-wide,.wide,.rp-side,.rf-tip,[class*=overflow-x]"); }).slice(0, 3).map((e) => `${e.tagName}.${(e as HTMLElement).className}`), width);
  if (over.length) console.log(`${file}: wider than the window: ${over.join(", ")}`);
  await page.screenshot({ path: join(out, `${file}.png`), fullPage: typeof where !== "string" });
  await context.close();
}
try {
  const test = (r: { id: string }, tab = "") => `${site}/app/tests/${uuid(r as Run)}${tab && `?tab=${tab}`}`, face = (id: string) => faceStore(id), ID = { novel: "novel", article: "article", film: "film", long: "sized-45-50", going: "going" };
  const pages: [string, string | { html: string }][] = [
    ["novel-overview", test({ id: ID.novel })], ["article-overview", test({ id: ID.article })], ["film-overview", test({ id: ID.film })], ["ad-versions", `${site}/app/compare/11111111-1111-4111-8111-111111111111`], ["ad-overview", test(versions[0]!)], ["long-overview", test({ id: ID.long })],
    ["novel-findings", test({ id: ID.novel }, "findings")], ["novel-reader", `${test({ id: ID.novel }, "visitors")}&visitor=V01&step=4`], ["novel-groups", test({ id: ID.novel }, "groups")], ["novel-checks", test({ id: ID.novel }, "technical")], ["novel-live", test({ id: ID.going })],
    ["novel-shared", { html: reportHtml(novel().run, { face }) }], ["novel-white-label", { html: reportHtml(novel().run, { face, brand: { company: "Harbour Books", color: "#23527c", website: "harbour.example", footer: "" } }) }], ["ad-versions-shared", { html: versusHtml(versions[0]!, versions[1]!, "versions", { face, more: [versions[2]!] }) }],
  ];
  for (const [name, where] of pages) for (const width of [375, 768, 1280]) for (const theme of ["light", "dark"] as const) {
    const file = `${name}-${width}-${theme}`;
    if (only.length && !only.some((o) => file.includes(o))) continue;
    // The page reloads when somebody saves a file while it is drawn, so a picture that fails is taken again.
    for (let tries = 3; tries > 0; tries--) try { await take(file, where, width, theme); break; } catch (e) { console.log(`${file}: ${tries > 1 ? "again, " : ""}${String(e).slice(0, 200)}`); }
  }
  if (!only.length || only.some((o) => "novel-pdf".includes(o))) { const page = await browser.newPage(); await page.setContent(reportHtml(novel().run, { pdf: true })); await page.pdf({ path: join(out, "novel.pdf"), format: "A4", printBackground: true, margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } }); }
} finally { await browser.close(); close(); }
process.exit(0);
