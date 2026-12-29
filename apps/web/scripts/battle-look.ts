// Takes pictures of a Competitor battle, to be looked at by a person: the form in its states, the live screen, reports of two and of six websites, the shared page with and without names, the slides and the PDF. It checks nothing itself.
// Usage: cd apps/runner && node --import tsx ../web/scripts/battle-look.ts <folder for the pictures> [part of a picture's name]...
//
// Everything is local: the reports are the made-up ones of packages/engine/test/battle-reports.ts, the backend is apps/cloud's own functions in memory, and the web app is a
// development server on a free port with a build folder of its own (.next-battle), which is removed at the end. No website is opened: names and screens are answered here. Only the faces come from climbOS's own address for them.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net, { type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pair, six } from "../../../packages/engine/test/battle-reports.ts";
import { faceStore, reportHtml, slidesHtml, gradeScale, withoutCompetitors, type Run } from "../../../packages/engine/src/index.ts";

const web = resolve(import.meta.dirname, ".."), root = resolve(web, "../.."), out = resolve(process.argv[2] ?? "battle-pictures"), only = process.argv.slice(3), SECRET = "look-secret", BUILD = ".next-battle";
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

const going = ((r: Run): Run => ({ ...r, id: "going", status: "running", analysis: undefined, visits: r.visits.map((v, n) => (n > 5 ? { ...v, status: { waiting: {} }, steps: [], interview: undefined, chose: undefined, leaveReason: "not_leaving" } : n < 2 ? v : { ...v, status: { browsing: {} }, interview: undefined, chose: undefined, leaveReason: "not_leaving", patienceLeft: 60, steps: v.steps.slice(0, n + 1) })) }) as Run)(six());
const stored: { run: Run }[] = [pair(), six(), going].map((run) => ({ run }));
const uuid = (run: Run) => `00000000-0000-4000-8000-${String(stored.findIndex((s) => s.run.id === run.id) + 1).padStart(12, "0")}`;
await t.run(async (c: Any) => {
  const user = await c.db.query("users").withIndex("by_email", (q: Any) => q.eq("email", EMAIL)).unique(), team = user.lastTeam ?? (await createTeam(c, user._id, "Ann’s team")), now = Date.now();
  await c.db.patch(user._id, { lastTeam: team }); await c.db.patch(team, { balance: 90_000_000 });
  for (const { run } of stored) {
    const n = run.visits.length, done = run.visits.filter((v) => "finished" in v.status).length, live = run.status === "running";
    const id = await c.db.insert("runs", { team, by: user._id, uuid: uuid(run), source: "web", place: "cloud", host: "larkmoor.example", status: live ? "running" : "finished", battle: true, visitors: n, done, charged: 1_200_000, held: 0, limit: 10_000_000, attempts: 0, date: now - 600_000, updatedAt: now, scale: gradeScale(run), body: JSON.stringify({ ...run, id: uuid(run), visits: [] }), ...(live ? { stage: "Visitors are browsing", lease: "l", leaseUntil: now + 9e6 } : {})}).catch(async (e: Error) => { throw new Error(`The backend didn’t take ${run.id}: ${e.message}`); });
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
/** A made-up screen of a website, so a report has something to show: its name, a color of its own and a few boxes. */
const screen = (name: string) => { const [visit, n] = name.replace(".jpg", "").split("-"), run = six(), s = run.visits.find((v) => v.id === visit)?.steps[Number(n) - 1], site = run.setup.battle!.sites.find((x) => x.id === s?.site), hue = site ? (site.id.charCodeAt(0) * 47) % 360 : 90; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800" width="1280" height="800"><rect width="1280" height="800" fill="#fff"/><rect width="1280" height="90" fill="hsl(${hue} 35% 38%)"/><text x="50" y="58" font-family="Georgia" font-size="34" fill="#fff">${(site?.name ?? "Your list").replaceAll("&", "&amp;")}</text>${[0, 1, 2].map((i) => `<rect x="${50 + i * 400}" y="150" width="360" height="300" rx="8" fill="hsl(${hue} 30% ${88 - i * 6}%)"/><rect x="${50 + i * 400}" y="480" width="240" height="22" fill="#bbb"/><rect x="${50 + i * 400}" y="520" width="120" height="22" fill="#ddd"/>`).join("")}</svg>`; };
const NAMES: Record<string, string> = { "larkmoor.example": "Larkmoor Tea", "quillbeck.example": "Quillbeck", "umberfield.example": "Umberfield Fine Teas and Household Provisions" };
type Go = { url: string; does?: (page: Any) => Promise<void>; /** A dialog, which stands in the middle of the window. */ dialog?: true };
/** One picture: of a page of the app, or of a page that stands alone. */
async function take(file: string, where: Go | { html: string }, width: number, theme: "light" | "dark") {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce" }), page = await context.newPage();
  await context.addCookies([{ name: "climbos", value: signed.token, url: site }, { name: "theme", value: theme, url: site }]);
  page.on("console", (m: Any) => { if (m.type() === "error" && !/hydrat|Failed to load/i.test(m.text())) console.log(`${file}: ${m.text().slice(0, 300)}`); });
  page.on("response", (r: Any) => { if (r.status() >= 400 && !r.url().includes("/api/favicon/")) console.log(`${file}: ${r.status()} ${r.url()}`); });
  page.on("pageerror", (e: Any) => console.log(`${file}: ${e.message.slice(0, 300)}`));
  await page.route("**/api/images/**", (r: Any) => r.fulfill({ contentType: "image/svg+xml", body: screen(decodeURIComponent(new URL(r.request().url()).pathname.split("/").at(-1)!)) }));
  // The names of websites are answered here, so nothing is opened.
  await page.route("**/api/rpc", (r: Any) => { const said = r.request().postData() ?? ""; if (!said.includes("tests.siteName")) return r.fallback(); const host = /https?:\/\/([^"/]+)/.exec(said)?.[1] ?? ""; return r.fulfill({ contentType: "application/json", body: JSON.stringify({ value: { name: NAMES[host] ?? "", leads: null } }) }); });
  if ("url" in where) {
    await page.goto(where.url, { timeout: 120_000 });
    await page.waitForFunction(() => document.querySelector("[data-report],[data-selectable],.rf,#live-stage,input[type=range],[data-head]") !== null, undefined, { timeout: 20_000 }).catch(() => console.log(`${file}: nothing was drawn`));
    await page.waitForTimeout(1500);
    await where.does?.(page);
    if (where.dialog) { await page.screenshot({ path: join(out, `${file}.png`) }); await context.close(); return; }
    // The app scrolls inside its panel. A window as tall as what is in it shows everything at once.
    const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].map((e) => e.scrollHeight)));
    await page.setViewportSize({ width, height: Math.min(9000, tall + 260) });
    await page.waitForTimeout(500);
  } else { await page.setContent(where.html.replace("img-src data:", "img-src https: data:"), { waitUntil: "load" }); await page.waitForTimeout(400); }
  // Nothing may be wider than the window.
  const over = await page.evaluate((w: number) => [...document.querySelectorAll(".rf *, [data-report] *")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.right > w + 1 && getComputedStyle(e).position !== "absolute" && !e.closest(".rf-scroll,.rf-wide,.wide,.rp-side,.rf-tip,[class*=overflow-x]"); }).slice(0, 3).map((e) => `${e.tagName}.${(e as HTMLElement).className}`), width);
  if (over.length) console.log(`${file}: wider than the window: ${over.join(", ")}`);
  await page.screenshot({ path: join(out, `${file}.png`), fullPage: "html" in where });
  await context.close();
}
try {
  const test = (r: Run, more = ""): Go => ({ url: `${site}/app/tests/${uuid(r)}${more}` }), face = (id: string) => faceStore(id), picture = (name: string) => (name ? `data:image/svg+xml;base64,${Buffer.from(screen(name)).toString("base64")}` : "");
  const type = async (page: Any, label: string, value: string) => { await page.getByLabel(label, { exact: true }).fill(value); await page.getByLabel(label, { exact: true }).blur(); };
  /** Opens the form the way a person does and fills it in. */
  const form = (step: number, others: string[], more?: (page: Any) => Promise<void>): Go => ({ url: `${site}/app/new`, does: async (page) => {
    await page.getByRole("tab", { name: "Websites" }).click(); await page.getByRole("button", { name: /^Competitor battle/ }).click();
    if (others.length) {
      await type(page, "Website", "larkmoor.example");
      for (const [n, o] of others.entries()) { if (n) await page.getByRole("button", { name: "Add another competitor" }).click(); await type(page, `Competitor ${n + 1}`, o); }
      await page.getByRole("button", { name: /^A birthday present/ }).click(); await type(page, "Budget", "under $40"); await type(page, "Needed by", "Friday");
    }
    await more?.(page);
    for (let n = 1; n < step; n++) await page.getByRole("button", { name: "Next" }).click();
    await page.waitForTimeout(500);
  } });
  const FIVE = ["quillbeck.example", "umberfield.example/shop", "coppervane.example", "tinkettle.example", "oldacre.example"], brand = { company: "Harbour Studio", color: "#23527c", website: "harbour.example", footer: "" };
  const pages: [string, Go | { html: string }][] = [
    ["picker", { url: `${site}/app/new`, does: async (page) => { await page.getByRole("tab", { name: "Websites" }).click(); } }], ["form-empty", form(1, [])], ["form-two", form(1, ["quillbeck.example"])], ["form-six", form(1, FIVE)], ["form-twice", form(1, ["quillbeck.example", "www.larkmoor.example/en"])], ["form-buyers", form(2, ["quillbeck.example"])], ["form-check", form(3, FIVE)],
    ["live", test(going)], ["report-two", test(pair())], ["report-six", test(six())], ["buyer", test(six(), "?tab=visitors&visitor=V01&step=4")], ["findings", test(six(), "?tab=findings")],
    ["share", { ...test(six()), dialog: true, does: async (page) => { await page.getByRole("button", { name: "Share", exact: true }).click(); const on = page.getByRole("switch", { name: "Share with a link" }); await on.waitFor(); if ((await on.getAttribute("aria-checked")) === "false") await on.click(); await page.getByText("Hide competitors’ names").waitFor(); await page.waitForTimeout(400); } }],
    ["shared", { html: reportHtml(six(), { face, picture }) }], ["shared-hidden", { html: reportHtml(withoutCompetitors(six()), { face, picture }) }], ["shared-white-label", { html: reportHtml(pair(), { face, brand }) }], ["slides-hidden", { html: slidesHtml(withoutCompetitors(six()), { face, picture }) }],
  ];
  for (const [name, where] of pages) for (const width of [375, 768, 1280]) for (const theme of ["light", "dark"] as const) {
    const file = `${name}-${width}-${theme}`;
    if (only.length && !only.some((o) => file.includes(o))) continue;
    // The page reloads when somebody saves a file while it is drawn, so a picture that fails is taken again.
    for (let tries = 3; tries > 0; tries--) try { await take(file, where, width, theme); break; } catch (e) { console.log(`${file}: ${tries > 1 ? "again, " : ""}${String(e).slice(0, 200)}`); }
  }
  for (const [name, html] of [["report-six", reportHtml(six(), { pdf: true, face, picture: (n, use) => (use === "step" ? "" : picture(n)) })], ["report-hidden", reportHtml(withoutCompetitors(six()), { pdf: true, face, picture: (n, use) => (use === "step" ? "" : picture(n)) })], ["slides", slidesHtml(six(), { face, picture })]] as const) if (!only.length || only.some((o) => `${name}-pdf`.includes(o))) {
    const page = await browser.newPage(); await page.setContent(html.replace("img-src data:", "img-src https: data:"), { waitUntil: "load" });
    await page.pdf({ path: join(out, `${name}.pdf`), printBackground: true, ...(name === "slides" ? { preferCSSPageSize: true } : { format: "A4", margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } }) }); await page.close();
  }
} finally { await browser.close(); close(); }
process.exit(0);
