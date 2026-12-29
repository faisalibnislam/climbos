// Takes pictures of New test's quick looks, ideas, prices and shelves and of their reports, in the real app, to be looked at by a person. It also starts one test of each form and plays it to its report, with a stand-in for Claude, and says when one doesn't get there.
// Usage: cd apps/runner && node --import tsx ../web/scripts/ideas-look.ts <folder for the pictures> [forms] [reports] [plays] [part of a picture's name]...
//
// Everything is local: the backend is apps/cloud's own functions in memory, with files kept in memory too, and the web app is a development server on a free port with a build folder of its own (.next-ideas), which is removed at the end.
// Nothing asks the real Claude. Only the faces come from climbOS's own address for them.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net, { type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FORMS, names, packages, rivals } from "../../../packages/engine/test/idea-reports.ts";
import { faceStore, reportHtml, slidesHtml, versusHtml, type Run } from "../../../packages/engine/src/index.ts";

const web = resolve(import.meta.dirname, ".."), root = resolve(web, "../.."), out = resolve(process.argv[2] ?? "ideas-pictures"), args = process.argv.slice(3), WHAT = ["forms", "reports", "plays"], chosen = args.filter((a) => WHAT.includes(a)), only = args.filter((a) => !WHAT.includes(a)), does = (w: string) => !chosen.length || chosen.includes(w), SECRET = "look-secret", BUILD = ".next-ideas";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const fromRunner = createRequire(join(root, "apps/runner/package.json")), { chromium } = fromRunner("playwright") as Any, esbuild = createRequire(fromRunner.resolve("tsx/package.json"))("esbuild") as Any;
const from = createRequire(join(root, "apps/cloud/package.json")), { convexTest } = await import(pathToFileURL(from.resolve("convex-test")).href);
const cloud = (path: string) => import(pathToFileURL(join(root, "apps/cloud/convex", path)).href);
mkdirSync(out, { recursive: true });
let wrong = 0;
const no = (file: string, what: string) => { wrong++; console.log(`✗ ${file}: ${what}`); };

// ---- The backend, with its files and a stand-in for Claude

const kept = new Map(["tsconfig.json", "next-env.d.ts"].map((f) => [f, readFileSync(join(web, f), "utf8")])), port = () => new Promise<number>((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port: p } = s.address() as AddressInfo; s.close(() => done(p)); }); });
const nextPort = await port(), site = `http://localhost:${nextPort}`, EMAIL = "ann@climbos.test", STORE = "https://some-deployment.convex.cloud/api/storage/";
Object.assign(process.env, { WEB_SECRET: SECRET, MAIL: "off", SEAL_KEY: Buffer.alloc(32, 7).toString("base64url"), SITE_URL: site, CLIMBOS_COMING: "1" });
/** What each question of these tests is answered with, a little different for everybody. */
let turn = 0;
function fill(s: Any, name = ""): unknown {
  const n = turn++;
  if (name === "visitor") return "V01";
  if (s.enum) return s.enum[n % s.enum.length];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties as Any).map(([k, x]) => [k, fill(x, k)]));
  if (s.type === "array") return name === "visitors" || name === "understood" ? ["V01", "V02"] : name === "picked" ? [["B", "C"], ["A"], []][n % 3] : [fill(s.items)];
  if (s.type === "number") return { cheap: 10, good: 20, dear: 30, tooDear: 45 }[name as "good"] ?? 3;
  return s.type === "string" ? ({ currency: "USD", name: n % 2 ? "Norrland" : "", plan: n % 3 ? "Pro" : "" } as Record<string, string>)[name] ?? "It says what it is" : s.type === "boolean" ? n % 2 === 0 : ["step", "same_as", "number"].includes(name) ? 0 : 2 + (n % 4);
}
const event = (v: Any) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
function claude(init: RequestInit): Response {
  const body = JSON.parse(String(init.body)) as Any, schema = body.output_config?.format?.schema, said = JSON.stringify(body.messages), name = /The visit is over\./.test(said) ? "interview" : (/Use the (\w+) tool once\./.exec(said)?.[1] ?? body.tools?.[0]?.name), tool = body.tools?.find((t: Any) => t.name === name);
  const text = JSON.stringify(fill(schema ?? tool.input_schema)), block = schema ? { type: "text", text: "" } : { type: "tool_use", id: "t", name, input: {} };
  return new Response([{ type: "message_start", message: { model: body.model, usage: { input_tokens: 400, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: block }, { type: "content_block_delta", index: 0, delta: schema ? { type: "text_delta", text } : { type: "input_json_delta", partial_json: text } },
    { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: schema ? "end_turn" : "tool_use" }, usage: { output_tokens: 90 } }, { type: "message_stop" }].map(event).join(""), { headers: { "content-type": "text/event-stream" } });
}
const folder = join(root, "apps/cloud/convex"), modules = Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]s$/.test(f) && !f.endsWith(".d.ts")).map((f) => [`../convex/${f}`, () => cloud(f)]));
const { internal: i } = await cloud("_generated/api.js"), { totpAt, seal } = await cloud("lib.ts"), { createTeam } = await cloud("teams.ts"), { SEALED_FOR } = await cloud("models.ts"), { DOLLAR } = await cloud("money.ts"), { post } = await cloud("credits.ts"), t = convexTest((await cloud("schema.ts")).default, modules);
/** What was uploaded or is stored, by the last part of its address. */
const files = new Map<string, { bytes: Uint8Array<ArrayBuffer>; type: string }>(), hash = async (b: Uint8Array<ArrayBuffer>) => Buffer.from(await crypto.subtle.digest("SHA-256", b)).toString("base64");
const store = async (c: Any, bytes: Uint8Array<ArrayBuffer>, type: string) => { files.set(await hash(bytes), { bytes, type }); return await c.storage.store(new Blob([bytes], { type })); };
const outside = globalThis.fetch;
globalThis.fetch = (async (to: Any, init: RequestInit = {}) => { const url = String(to?.url ?? to); if (url.startsWith("https://api.anthropic.com/")) return claude(init); if (url.startsWith(STORE)) { const f = files.get(decodeURIComponent(url.slice(STORE.length))); return f ? new Response(f.bytes, { headers: { "content-type": f.type } }) : new Response("", { status: 404 }); } return await outside(to, init); }) as typeof fetch;
await t.run(async (c: Any) => { await c.db.insert("users", { email: EMAIL, name: "", staff: false, recovery: [], mayTest: Date.now(), createdAt: Date.now() }); });
await t.mutation(i.auth.start, { email: EMAIL, ip: "look" });
const mail = await t.run(async (c: Any) => (await c.db.query("outbox").collect()).filter((m: Any) => /^\d{6}/.test(m.subject)).at(-1));
const signed = await t.action(i.auth.choose, { email: EMAIL, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: "look", client: "web", device: "Look" }), { secret } = await t.mutation(i.auth.beginTotp, { token: signed.token });
await t.mutation(i.auth.confirmTotp, { token: signed.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
const team = await t.run(async (c: Any) => {
  const user = await c.db.query("users").withIndex("by_email", (q: Any) => q.eq("email", EMAIL)).unique(), own = user.lastTeam ?? (await createTeam(c, user._id, "Ann’s team"));
  await c.db.patch(user._id, { lastTeam: own });
  await post(c, { team: own, ref: "grant:look", kind: "grant", amount: 900 * DOLLAR, note: "look" });
  await c.db.insert("settings", { key: { sealed: await seal("sk-ant-a-stand-in", SEALED_FOR), tail: "d-in", addedAt: Date.now() }, by: user._id, updatedAt: Date.now(), monthLimit: 10_000 * DOLLAR });
  return own;
});
let line: Promise<unknown> = Promise.resolve();
const inTurn = <T>(go: () => Promise<T>): Promise<T> => { const next = line.then(go, go); line = next.catch(() => {}); return next; };
const backend = http.createServer((q, r) => void (async () => {
  const parts: Buffer[] = [], mine = `http://127.0.0.1:${(backend.address() as AddressInfo).port}/api/storage/`, path = new URL(q.url!, "http://local").pathname;
  for await (const p of q) parts.push(p as Buffer);
  const open = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (path.startsWith("/api/storage/")) {
    if (q.method === "OPTIONS") return void r.writeHead(204, open).end();
    if (q.method === "POST") { const id = await inTurn(() => t.run(async (c: Any) => await store(c, new Uint8Array(Buffer.concat(parts)), String(q.headers["content-type"])))); return void r.writeHead(200, { ...open, "content-type": "application/json" }).end(JSON.stringify({ storageId: id })); }
    const f = files.get(decodeURIComponent(path.slice("/api/storage/".length)));
    return void r.writeHead(f ? 200 : 404, { ...open, "content-type": f?.type ?? "text/plain" }).end(f && Buffer.from(f.bytes));
  }
  const a: Response = await inTurn(() => t.fetch(path, { method: q.method, headers: Object.fromEntries(Object.entries(q.headers).filter(([k]) => !["host", "connection", "content-length", "transfer-encoding"].includes(k)).map(([k, v]) => [k, String(v)])), body: Buffer.concat(parts).toString() }));
  r.writeHead(a.status, { "content-type": "application/json" }).end((await a.text()).replaceAll(STORE, mine));
})().catch((e: unknown) => { console.error(e); r.writeHead(500).end(); }));
await new Promise<void>((done) => backend.listen(0, "127.0.0.1", done));

// ---- The web app, a browser in front of it, and pictures to add

const next = spawn(process.execPath, [createRequire(join(web, "package.json")).resolve("next/dist/bin/next"), "dev", "-p", String(nextPort)], { cwd: web, detached: true, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "development", NEXT_DIST_DIR: BUILD, NEXT_TELEMETRY_DISABLED: "1", CLOUD_URL: `http://127.0.0.1:${(backend.address() as AddressInfo).port}`, WEB_SECRET: SECRET, SITE_URL: site, CLIMBOS_COMING: "1" } as unknown as NodeJS.ProcessEnv });
const close = () => { try { process.kill(-next.pid!, "SIGKILL"); } catch { /* gone */ } backend.close(); backend.closeAllConnections(); rmSync(join(web, BUILD), { recursive: true, force: true }); for (const [f, was] of kept) if (readFileSync(join(web, f), "utf8") !== was) writeFileSync(join(web, f), was); };
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { close(); process.exit(1); });
let said = "";
await new Promise<void>((done, failed) => { const read = (d: Buffer) => { said += d; if (/Ready in/.test(said)) done(); }; next.stdout!.on("data", read); next.stderr!.on("data", read); next.on("exit", () => failed(new Error(said))); });
const browser = await chromium.launch(), maker = await browser.newPage();
const draw = async (w: number, h: number, code: string): Promise<Buffer> => Buffer.from(((await maker.evaluate(([w, h, code]: [number, number, string]) => { const c = document.createElement("canvas"); c.width = w; c.height = h; new Function("c", "w", "h", code)(c.getContext("2d"), w, h); return c.toDataURL("image/png"); }, [w, h, code])) as string).split(",")[1]!, "base64");
const word = (t: string, x: string, y: string, size: number, fill: string) => `c.fillStyle="${fill}";c.font="700 ${size}px Helvetica";c.textAlign="center";c.fillText(${JSON.stringify(t)},${x},${y});`;
const P = {
  logo: await draw(1800, 1100, `c.fillStyle="#2b5f8a";c.beginPath();c.ellipse(900,430,330,170,-0.3,0,7);c.fill();c.fillStyle="#fff";c.beginPath();c.moveTo(700,430);c.quadraticCurveTo(900,250,1150,360);c.quadraticCurveTo(930,410,900,540);c.fill();${word("Norrland", "w/2", "860", 190, "#1f3a4d")}`),
  poster: await draw(1200, 1700, `c.fillStyle="#1d1b3a";c.fillRect(0,0,w,h);for(let i=0;i<14;i++){c.fillStyle=i%2?"#f2a541":"#e8693f";c.beginPath();c.ellipse(120+(i%5)*240,240+Math.floor(i/5)*230,70,90,0,0,7);c.fill()}${word("Lantern Market", "w/2", "1130", 140, "#fff3d6")}${word("Harbour, Fridays from six", "w/2", "1580", 40, "#cfc6e8")}`),
  screen: await draw(1440, 900, `c.fillStyle="#f5fbf6";c.fillRect(0,0,w,h);${word("Tidewell", "170", "80", 46, "#1d4d3a")}c.fillStyle="#58a6c9";c.beginPath();c.arc(1000,500,230,0,7);c.fill();c.fillStyle="#3f8a4d";c.beginPath();c.ellipse(1000,430,60,150,0.4,0,7);c.fill();${word("Water on time.", "420", "430", 84, "#173528")}c.fillStyle="#2f7d4b";c.fillRect(150,520,300,80);${word("Get the app", "300", "572", 34, "#fff")}`),
  pack: await draw(1400, 1800, `c.fillStyle="#fff";c.fillRect(0,0,w,h);c.fillStyle="#24557f";c.fillRect(420,160,560,1480);c.fillStyle="#f6efdf";c.fillRect(420,520,560,560);${word("Norrland", "700", "760", 118, "#24557f")}${word("oat drink", "700", "850", 54, "#24557f")}${word("From one valley", "700", "1000", 46, "#8a5a2b")}`),
  back: await draw(1000, 1300, `c.fillStyle="#24557f";c.fillRect(0,0,w,h);${word("Oats, water, a little salt.", "w/2", "400", 54, "#fff")}${word("Nothing else.", "w/2", "480", 54, "#fff")}`),
  stand: await draw(1600, 1200, `c.fillStyle="#fff";c.fillRect(0,0,w,h);c.strokeStyle="#3b4147";c.lineWidth=46;c.beginPath();c.moveTo(240,860);c.lineTo(720,520);c.lineTo(1330,520);c.stroke();c.beginPath();c.moveTo(240,860);c.lineTo(1180,860);c.stroke();`),
  van: await draw(1500, 1000, `const g=c.createLinearGradient(0,0,w,h);g.addColorStop(0,"#9db7c4");g.addColorStop(1,"#55666e");c.fillStyle=g;c.fillRect(0,0,w,h);c.fillStyle="#d9c08a";c.fillRect(330,360,760,340);c.fillStyle="#e9d6a6";c.fillRect(1090,460,190,240);c.fillStyle="#23282b";c.beginPath();c.arc(520,720,80,0,7);c.arc(1110,720,80,0,7);c.fill();${word("Brook Plumbing", "710", "560", 78, "#3a2c12")}`),
};
const pdf = await (async () => { const p = await browser.newPage(); await p.setContent(`<body style="font:20px Helvetica;padding:40px"><h1>Hourly</h1>${[["Starter", "Free", "One calendar, three bookings a week"], ["Pro", "$12 a month", "All calendars, reminders, 200 credits"], ["Team", "$29 a month per seat", "Shared calendars, 1,000 credits"]].map(([a, b, c]) => `<div style="border:1px solid #999;padding:20px;margin:16px 0"><h2>${a}</h2><b>${b}</b><p>${c}</p></div>`).join("")}`); const b = await p.pdf({ format: "A4" }); await p.close(); return b as Buffer; })();
const png = (name: string, buffer: Buffer) => ({ name, mimeType: "image/png", buffer });

type Page = Any;
const shots = [375, 768, 1280].flatMap((width) => (["light", "dark"] as const).map((theme) => ({ width, theme }))), wanted = (file: string) => !only.length || only.some((o) => file.includes(o));
function watch(page: Page, file: () => string) {
  page.on("console", (m: Any) => { if (m.type() === "error" && !/hydrat|Failed to load/i.test(m.text())) no(file(), m.text().slice(0, 300)); });
  page.on("response", (r: Any) => { if (r.status() >= 400 && !r.url().includes("/api/favicon/")) no(file(), `${r.status()} ${r.url().slice(0, 160)}`); });
  page.on("pageerror", (e: Any) => no(file(), e.message.slice(0, 300)));
}
/** The app scrolls inside its panel. A window as tall as what is in it shows everything at once. Nothing may be wider than the window. */
async function shoot(page: Page, file: string, width: number, whole = true) {
  await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(250);
  if (whole) { const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].map((e) => e.scrollHeight))); await page.setViewportSize({ width, height: Math.min(9000, tall + 200) }); await page.waitForTimeout(400); }
  const over = await page.evaluate((w: number) => [...document.querySelectorAll("main *, form *, .rf *")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.right > w + 1 && getComputedStyle(e).position !== "absolute" && !e.closest(".rf-scroll,.rf-wide,.wide,.rp-side,.rf-tip,[class*=overflow-x],[class*=overflow-auto]"); }).slice(0, 3).map((e) => `${e.tagName}.${String((e as HTMLElement).className).slice(0, 80)}`), width);
  if (over.length) no(file, `wider than the window: ${over.join(", ")}`);
  await page.screenshot({ path: join(out, `${file}.png`) });
}
const signIn = (context: Any, theme: string) => context.addCookies([{ name: "climbos", value: signed.token, url: site }, { name: "theme", value: theme, url: site }]);

// ---- The forms

const type = async (page: Page, label: string, text: string) => page.getByLabel(label, { exact: true }).and(page.locator("input, textarea")).fill(text), radio = (page: Page, name: string) => page.getByRole("radio", { name, exact: true }).first().click();
const add = async (page: Page, label: string, ...f: Any[]) => { await page.locator(`[role=group][aria-label="${label}"] input[type=file]`).setInputFiles(f); await page.locator(`ul[aria-label="${label}"] img`).first().waitFor(); };
const shelfOpen = async (page: Page) => { await page.getByRole("button", { name: /^See what they see first/ }).click(); await page.locator('img[alt*="among its rivals"]').waitFor(); };
type FormCase = { type: string; form: string; go: (page: Page) => Promise<void>; after?: (page: Page) => Promise<void> };
const CASES: Record<string, FormCase> = {
  logo: { type: "Quick look", form: "Logo", go: async (p) => { await add(p, "The logo", png("norrland.png", P.logo)); await type(p, "What it is for", "A bakery that delivers in the morning"); await type(p, "The name on it", "Norrland"); } },
  name: { type: "Quick look", form: "Name", go: async (p) => { await type(p, "The name", "Brisa"); await type(p, "What it is for", "A cleaning spray without perfume"); await p.getByRole("button", { name: "Add a version" }).click(); await type(p, "The name of version B", "Tidy Tin"); } },
  slogan: { type: "Quick look", form: "Slogan", go: async (p) => { await type(p, "The slogan", "Bread before you wake"); await type(p, "What it is for", "A bakery that delivers in the morning"); } },
  poster: { type: "Quick look", form: "Poster", go: async (p) => { await add(p, "The poster", png("lantern-market.png", P.poster)); await type(p, "What it is for", "A night market at the harbour"); } },
  screen: { type: "Quick look", form: "Screen", go: async (p) => { await add(p, "The first screen", png("tidewell.png", P.screen)); await type(p, "What it is for", "An app that waters plants on time"); await type(p, "The name on it", "Tidewell"); } },
  idea: { type: "Idea or pricing", form: "Business idea", go: async (p) => { await type(p, "What part of life is it about?", "what children eat at school"); await type(p, "The idea", "A warm lunch in a steel box, brought to your child’s school by half past eleven. You choose for the week on Sunday."); await type(p, "Name of the idea", "Warm lunch box"); } },
  pricing: { type: "Idea or pricing", form: "Pricing", go: async (p) => { await radio(p, "Pictures or PDF"); await add(p, "The prices", { name: "hourly-prices.pdf", mimeType: "application/pdf", buffer: pdf }); await type(p, "What is sold, in one line", "An appointment book for small shops"); await type(p, "What it is called", "Hourly"); } },
  packaging: { type: "Shelf", form: "Package", go: async (p) => { await type(p, "What do people come for?", "oat drink"); await type(p, "Name", "Norrland"); await type(p, "Price", "£2.49"); await type(p, "Line under the name", "From one valley"); await add(p, "Picture", png("front.png", P.pack)); await type(p, "What stands on it", "Oats from one valley, water and a little salt. Nothing else."); await add(p, "Its back or sides", png("back.png", P.back)); }, after: shelfOpen },
  listing: { type: "Shelf", form: "Listing", go: async (p) => { await type(p, "What did people search for?", "a laptop stand"); await type(p, "Name", "Fold-flat laptop stand"); await type(p, "Price", "$39.90"); await type(p, "Stars", "4.5"); await type(p, "Line under the name", "Folds flat in two seconds"); await add(p, "Picture", png("stand.png", P.stand)); }, after: shelfOpen },
  local: { type: "Shelf", form: "Local business", go: async (p) => { await type(p, "What are people looking for?", "a plumber"); await type(p, "Name", "Brook Plumbing"); await type(p, "Price", "from $80"); await type(p, "Stars", "4.7"); await type(p, "How far away", "0.6 miles"); await type(p, "Line under the name", "A fixed price before we start"); await add(p, "Picture", png("van.png", P.van)); }, after: shelfOpen },
  rivals: { type: "Shelf", form: "Package", go: async (p) => { await type(p, "What do people come for?", "oat drink"); await type(p, "Name", "Norrland"); await type(p, "Price", "£2.49"); await add(p, "Picture", png("front.png", P.pack)); await radio(p, "Rivals you add"); await type(p, "Name of rival 1", "Oatsworth Barista"); await type(p, "Price of rival 1", "£2.10"); await add(p, "Picture of rival 1", png("stand.png", P.stand)).catch(async () => { /* Its list is named after the rival too. */ }); }, after: shelfOpen },
};
const toForm = async (page: Page, c: FormCase) => { await page.goto(`${site}/app/new`, { timeout: 180_000 }); await page.getByRole("tab", { name: "Ideas and names" }).click(); await page.getByRole("radio", { name: new RegExp(`^${c.type}`) }).click(); await page.getByRole("radio", { name: c.form, exact: true }).click(); };
async function forms() {
  for (const [name, c] of Object.entries(CASES)) {
    if (!wanted(`form-${name}`)) continue;
    let file = `form-${name}`;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" }), page = await context.newPage();
    watch(page, () => file); page.setDefaultTimeout(30_000);
    await signIn(context, "light");
    try {
      await toForm(page, c); await c.go(page); await page.waitForTimeout(1100);
      for (const theme of ["light", "dark"] as const) {
        // Loaded again in the other theme, so what was typed has to come back from this browser.
        await signIn(context, theme); await page.emulateMedia({ colorScheme: theme }); await toForm(page, c); await page.waitForTimeout(700);
        if (await page.getByText("Kept in this browser").count() === 0) no(file, "nothing came back after the page was loaded again");
        await c.after?.(page);
        for (const width of [375, 768, 1280]) await shoot(page, (file = `form-${name}-${width}-${theme}`), width);
      }
      await page.setViewportSize({ width: 1280, height: 900 }); await page.goto(`${site}/app/new?step=3`); await page.waitForTimeout(400); await toForm(page, c); await page.waitForTimeout(700);
      await page.getByRole("button", { name: "Next" }).click(); await page.getByRole("button", { name: "Next" }).click(); await page.waitForTimeout(1200);
      await shoot(page, (file = `form-${name}-check`), 1280);
    } catch (e) { no(file, String(e).slice(0, 400)); await page.screenshot({ path: join(out, `${file}-stuck.png`) }).catch(() => {}); }
    await context.close();
  }
}

// ---- One test of each form, started from the page and played to its report

async function plays() {
  for (const [name, c] of Object.entries(CASES)) {
    const file = `played-${name}`;
    if (!wanted(file)) continue;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" }), page = await context.newPage();
    watch(page, () => file); page.setDefaultTimeout(60_000); await signIn(context, "light");
    try {
      await toForm(page, c); await c.go(page); await page.waitForTimeout(300);
      await page.getByRole("button", { name: "Next" }).click(); await page.getByRole("button", { name: "Next" }).click();
      const start = page.getByRole("button", { name: /^Start (test|\d tests)$/ }); await start.waitFor(); await page.waitForTimeout(1500); await start.click();
      await page.waitForURL(/\/app\/(tests|compare|studies)\//, { timeout: 120_000 });
      const rows = await t.run(async (c: Any) => (await c.db.query("runs").collect()).filter((r: Any) => r.source === "web" && r.date > Date.now() - 120_000 && r.pair !== "11111111-1111-4111-8111-111111111111"));
      const mine = rows.slice(name === "name" ? -2 : -1);
      // Whoever starts a test asks for a look at the line, which plays it by itself. It is asked for by hand too, in case that look was lost, and given a minute and a half.
      for (let n = 0; n < 45; n++) { await inTurn(() => t.action(i.play.look, {}).catch((e: Error) => no(file, e.message))); const now = await t.run(async (c: Any) => await Promise.all(mine.map((r: Any) => c.db.get(r._id)))); if (now.every((r: Any) => r.status === "finished")) break; await new Promise((go) => setTimeout(go, 2000)); }
      const now = await t.run(async (c: Any) => await Promise.all(mine.map((r: Any) => c.db.get(r._id))));
      const end = now.map((r: Any) => `${r.status}, ${r.done} of ${r.visitors}, charged ${Math.round(r.charged / 10_000)} credits`).join(" | "), body = JSON.parse((await inTurn(() => t.query(i.runs.get, { token: signed.token, team, uuid: now[0].uuid })) as Any).body);
      if (body.failure) no(file, body.failure);
      console.log(`${file}: ${end}; mode ${body.setup.mode}; ${body.setup.subject.files.length} files; checks ${body.audit?.checks.length ?? 0}; ${body.setup.personas.some((p: Any) => p.need === "screenReader") ? "somebody blind" : "nobody blind"}`);
      if (now.some((r: Any) => r.status !== "finished")) no(file, "didn’t get to its report");
      await page.waitForTimeout(300); await page.reload(); await page.waitForTimeout(2500); await shoot(page, file, 1280);
    } catch (e) { no(file, String(e).slice(0, 500)); await page.screenshot({ path: join(out, `${file}-stuck.png`) }).catch(() => {}); }
    await context.close();
  }
}

// ---- The reports, made by hand

async function reports() {
  const entry = `import { drawShelf, drawClose } from "${web}/src/lib/shelf-picture.ts"; import { readPicture } from "${web}/src/lib/picture.ts"; import { readShelf } from "@climbos/engine"; Object.assign(window, { drawShelf, drawClose, readShelf, readPicture });`;
  const code = (await esbuild.build({ stdin: { contents: entry, resolveDir: web, loader: "ts" }, bundle: true, write: false, format: "iife", alias: { "@": join(web, "src") }, loader: { ".json": "json" }, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' }, external: ["node:*"] })).outputFiles[0].text;
  const page = await browser.newPage(); await page.addScriptTag({ content: code });
  const small = async (buffer: Buffer, side: number) => Buffer.from((await page.evaluate(async ([b, side]: [string, number]) => { const w = window as Any, r = await w.readPicture(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }), side); return await new Promise<string>((done) => { const f = new FileReader(); f.onload = () => done(String(f.result).split(",")[1]!); f.readAsDataURL(r.blob); }); }, [buffer.toString("base64"), side])) as string, "base64");
  /** What stood on the shelf of a made-up test, drawn as New test draws it. The six orders are kept as pictures of their own. */
  const shelfFiles = async (run: Run, own: Buffer) => (await page.evaluate(async ([subject, b]: [Any, string]) => {
    const w = window as Any, s = w.readShelf(subject), me = s.things.find((x: Any) => x.own).id, front = (await w.readPicture(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }), 900)).blob, all = [...(await w.drawShelf(s, { [me]: { front } })), ...(await w.drawClose(s, { [me]: { front } }))];
    return await Promise.all(all.map(async (f: File) => ({ name: f.name, data: await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(",")[1]!); r.readAsDataURL(f); }) })));
  }, [run.setup.subject, own.toString("base64")])) as { name: string; data: string }[];
  const own: Record<string, Buffer> = { logo: P.logo, poster: P.poster, screen: P.screen, packaging: P.pack, rivals: P.pack, listing: P.stand, local: P.van };
  const all: { name: string; run: Run; pair?: object }[] = [...Object.entries(FORMS).map(([name, make]) => ({ name, run: make().run })), { name: "rivals", run: rivals().run }];
  const pairs = [["packages", packages(), "11111111-1111-4111-8111-111111111111"], ["names", names(), "22222222-2222-4222-8222-222222222222"]] as const;
  for (const [name, made, pair] of pairs) made.forEach((x, side) => all.push({ name: `${name}-${"abc"[side]}`, run: { ...x.run, id: `${name}-${side}` }, pair: { pair, side, relation: "versions" } }));
  const uuid = (name: string) => `00000000-0000-4000-9000-${String(all.findIndex((x) => x.name === name) + 1).padStart(12, "0")}`, data = new Map<string, Map<string, string>>();
  for (const x of all) {
    const pictures = new Map<string, Buffer>(), subject = x.run.setup.subject!, base = x.name.startsWith("packages") ? "packaging" : x.name;
    if (subject.type === "look" && own[base]) pictures.set(`${base}.jpg`, await small(own[base]!, 640));
    if (subject.type === "shelf") for (const f of await shelfFiles(x.run, own[base]!)) { const b = Buffer.from(f.data, "base64"); pictures.set(f.name, b); if (f.name.startsWith("shelf-") && !x.pair) writeFileSync(join(out, `drawn-${x.name}-${f.name}`), b); }
    data.set(x.name, new Map([...pictures].map(([k, b]) => [k, `data:image/jpeg;base64,${b.toString("base64")}`])));
    await inTurn(() => t.run(async (c: Any) => {
      const by = (await c.db.query("users").withIndex("by_email", (q: Any) => q.eq("email", EMAIL)).unique())._id, n = x.run.visits.length, now = Date.now();
      const id = await c.db.insert("runs", { team, by, uuid: uuid(x.name), source: "api", place: "cloud", host: "norrland.example", status: "finished", subject: subject.type, title: subject.title, visitors: n, done: n, charged: 900_000, held: 0, limit: 10_000_000, attempts: 0, date: now - 600_000, updatedAt: now, body: JSON.stringify({ ...x.run, id: uuid(x.name), visits: [] }), ...x.pair });
      for (const v of x.run.visits) await c.db.insert("visits", { run: id, visit: v.id, body: JSON.stringify(v), updatedAt: now });
      for (const [name, b] of pictures) await c.db.insert("images", { run: id, name, file: await store(c, new Uint8Array(b), "image/jpeg") });
    }));
  }
  const face = (id: string) => faceStore(id), test = (name: string, tab = "") => `${site}/app/tests/${uuid(name)}${tab}`, picture = (name: string) => (n: string) => data.get(name)?.get(n) ?? "";
  const pages: [string, string | { html: string }][] = [
    ...Object.keys(FORMS).map((f): [string, string] => [`report-${f}`, test(f)]), ["report-rivals", test("rivals")], ["versions-package", `${site}/app/compare/${pairs[0][2]}`], ["versions-name", `${site}/app/compare/${pairs[1][2]}`],
    ["findings-packaging", test("packaging", "?tab=findings")], ["person-logo", test("logo", "?tab=visitors&visitor=V02&step=1")], ["person-packaging", test("packaging", "?tab=visitors&visitor=V01&step=0")], ["groups-idea", test("idea", "?tab=groups")],
    ["shared-rivals", { html: reportHtml(rivals().run, { face, picture: picture("rivals") }) }], ["shared-idea", { html: reportHtml(FORMS.idea().run, { face }) }], ["shared-versions", { html: (([a, b, c]) => versusHtml(a!.run, b!.run, "versions", { face, more: [c!.run] }))(packages()) }],
  ];
  for (const [name, where] of pages) for (const { width, theme } of shots) {
    const file = `${name}-${width}-${theme}`;
    if (!wanted(file)) continue;
    for (let tries = 3; tries > 0; tries--) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce" }), page = await context.newPage();
      watch(page, () => file);
      try {
        if (typeof where === "string") { await signIn(context, theme); await page.goto(where, { timeout: 180_000 }); await page.waitForFunction(() => document.querySelector("[data-report],[data-selectable],.rf,input[type=range]") !== null, undefined, { timeout: 30_000 }); await page.waitForTimeout(1500); await shoot(page, file, width); }
        else { await page.setContent(where.html.replace("img-src data:", "img-src https: data:"), { waitUntil: "load" }); await page.waitForTimeout(400); await page.screenshot({ path: join(out, `${file}.png`), fullPage: true }); }
        tries = 0;
      } catch (e) { if (tries === 1) no(file, String(e).slice(0, 200)); }
      await context.close();
    }
  }
  for (const [name, html] of [["idea", reportHtml(FORMS.idea().run, { pdf: true, face })], ["packaging", reportHtml(FORMS.packaging().run, { pdf: true, face, picture: picture("packaging") })], ["logo", reportHtml(FORMS.logo().run, { pdf: true, face, picture: picture("logo") })]] as const) if (wanted(`pdf-${name}`)) { const p = await browser.newPage(); await p.setContent(html.replace("img-src data:", "img-src https: data:"), { waitUntil: "load" }); await p.pdf({ path: join(out, `${name}.pdf`), format: "A4", printBackground: true, margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } }); await p.close(); }
  for (const name of ["idea", "pricing", "listing"] as const) if (wanted(`slides-${name}`)) { const p = await browser.newPage({ viewport: { width: 1100, height: 620 } }); await p.setContent(slidesHtml(FORMS[name]().run, { face }).replace("img-src data:", "img-src https: data:"), { waitUntil: "load" }); await p.screenshot({ path: join(out, `slides-${name}.png`), fullPage: true }); await p.close(); }
}

try { if (does("reports")) await reports(); if (does("forms")) await forms(); if (does("plays")) await plays(); } catch (e) { no("the script", String((e as Error).stack ?? e).slice(0, 900)); } finally { await browser.close(); close(); }
console.log(wrong ? `${wrong} things to look into` : "nothing went wrong");
process.exit(wrong ? 1 : 0);
