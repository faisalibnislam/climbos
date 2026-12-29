// Opens the built web app in WebKit, the way the Mac app and Safari show it, and fails on anything the browser refuses or complains about.
// The tests never see this: for a while a security header stopped every upload in New test, and only a real browser could tell.
// Usage: node scripts/web-check.mjs [build folder in apps/web, .next-check unless given]. pnpm check runs it after the web build.
//
// Everything is local. The web server is the production build on a free port. Its backend is apps/cloud's own functions in memory, on
// another. The browser reaches both only through a proxy here, under production's kind of addresses (https, .convex.site for calls and
// .convex.cloud for files), so the header is the one people get, and any other address is refused and fails the check.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, ".."), build = process.argv[2] ?? ".next-check", SITE = "climbos.test", PICTURES = "avatars.climbos.app", CLOUD = "some-deployment.convex.cloud", LIMIT = 120_000;
const { webkit } = createRequire(join(root, "apps/runner/package.json"))("playwright");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** One second of green, 64 by 112. A real video, so the page can read its length. */
const MP4 = Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN2bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABwAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAQAAABAAAAAAIYbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABw21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYNzdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAcABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqs2UQ+wEQAAAMABAAAAwAoPEiWWAEABmjr4OSyLP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAYaAAAAAAAAAAYc3R0cwAAAAAAAAABAAAABQAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAADhjdHRzAAAAAAAAAAUAAAABAAAQAAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEAAAgAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAAC3AAAAA0AAAAMAAAADAAAAAwAAAAUc3RjbwAAAAAAAAABAAADpgAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjMuMTYuMTAwAAAACGZyZWUAAAMVbWRhdAAAAq0GBf//qdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0zIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj01IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj00MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAJ2WIhAAS//47s8CkvCE3NLLeGIXixpP4AeluqtsJYj9SN1Qw1na8oQAAAAlBmiRsQ/8AMqAAAAAIQZ5CeIIfH5EAAAAIAZ5hdEP/ImAAAAAIAZ5jakP/ImE=", "base64");

const began = Date.now(), wrong = [], closers = [], children = [];
const fail = (where, what) => { const line = `${where}: ${what}`; if (!wrong.includes(line)) wrong.push(line); };
let closing = null;
/** Closes everything once, however many reasons there are to stop. */
const close = () => (closing ??= closeAll());
async function closeAll() {
  for (const c of closers.reverse()) await Promise.race([Promise.resolve().then(c).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  // A group each, so what they started goes too.
  for (const p of children) { try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ } }
}
const end = async (code, why) => { if (why) console.error(why); await close(); process.exit(code); };
const timer = setTimeout(() => void end(1, `The web check took over ${LIMIT / 1000} seconds.\n${wrong.join("\n")}`), LIMIT);
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => void end(1, "Stopped."));
// A mistake here must not leave a browser or a server running.
for (const s of ["uncaughtException", "unhandledRejection"]) process.on(s, (e) => void end(1, `The web check broke: ${e instanceof Error ? e.stack : e}`));

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => { closers.push(() => { server.closeAllConnections?.(); server.close(); }); done(server.address().port); }));
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
/** Starts a program and waits for a line that `ready` knows. */
const start = (name, args, cwd, env, ready) => new Promise((done, failed) => {
  const p = spawn(process.execPath, args, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? tmpdir(), ...env }, detached: true });
  let out = "";
  children.push(p);
  const read = (d) => { out += d; for (const l of String(d).split("\n")) { if (l.startsWith("OUTSIDE ")) fail("The web server", `asked for ${l.slice(8)}, outside this computer`); const got = ready(l); if (got) done(got); } };
  p.stdout.on("data", read); p.stderr.on("data", read);
  p.on("exit", (code) => failed(new Error(`${name} stopped (${code}).\n${out.trim().split("\n").slice(-15).join("\n")}`)));
});

async function main() {
  const secret = "check-secret", nextPort = await freePort();
  const backend = await start("The backend", ["--import", "tsx", join(root, "apps/cloud/test/web-check-backend.ts")], join(root, "apps/runner"), { WEB_SECRET: secret, SITE_URL: `https://${SITE}` }, (l) => (l.startsWith('{"port"') ? JSON.parse(l) : null));
  const local = `http://127.0.0.1:${backend.port}`;
  await start("The web server", [createRequire(join(root, "apps/web/package.json")).resolve("next/dist/bin/next"), "start", "-p", String(nextPort), "-H", "127.0.0.1"], join(root, "apps/web"), {
    NODE_ENV: "production", NODE_OPTIONS: `--import=${encodeURI(`file://${join(root, "scripts/local-only.mjs")}`)}`, CHECK_BACKEND: local, NEXT_DIST_DIR: build, NEXT_TELEMETRY_DISABLED: "1",
    CLOUD_URL: `https://${CLOUD.replace(/cloud$/, "site")}`, WEB_SECRET: secret, SITE_URL: `https://${SITE}`,
  }, (l) => /Ready in/.test(l));

  // The two addresses the browser may use, behind a certificate made for this run alone.
  const keys = mkdtempSync(join(tmpdir(), "climbos-web-check-"));
  closers.push(() => rmSync(keys, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${SITE}`, "-keyout", join(keys, "key"), "-out", join(keys, "cert")], { stdio: "ignore" });
  const front = await listen(https.createServer({ key: readFileSync(join(keys, "key")), cert: readFileSync(join(keys, "cert")) }, (q, r) => {
    const port = q.headers.host === SITE ? nextPort : backend.port;
    q.pipe(http.request({ host: "127.0.0.1", port, path: q.url, method: q.method, headers: q.headers }, (a) => {
      const headers = { ...a.headers };
      // To see the check fail: WEB_CHECK_POLICY="default-src 'self'; connect-src 'self'" stands in for the app's header, and WEB_CHECK_POLICY=none takes it away.
      const policy = process.env.WEB_CHECK_POLICY;
      if (policy === "none") delete headers["content-security-policy"];
      else if (policy && headers["content-security-policy"]) headers["content-security-policy"] = policy;
      r.writeHead(a.statusCode, headers); a.pipe(r);
    }).on("error", () => r.destroy()));
  }));
  const proxy = http.createServer((q, r) => { fail("The browser", `asked for ${q.url}, outside this computer`); r.writeHead(502).end(); });
  proxy.on("connect", (q, socket) => {
    socket.on("error", () => {});
    if (![`${SITE}:443`, `${CLOUD}:443`].includes(q.url)) { if (!/\.apple\.com:|\.icloud\.com:/.test(q.url)) fail("The browser", `asked for ${q.url}, outside this computer`); return socket.end("HTTP/1.1 502 Refused\r\n\r\n"); }
    const up = net.connect(front, "127.0.0.1", () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); up.pipe(socket).pipe(up); });
    up.on("error", () => socket.destroy());
    socket.on("close", () => up.destroy());
  });

  const browser = await webkit.launch({ proxy: { server: `http://127.0.0.1:${await listen(proxy)}` } });
  closers.push(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1180, height: 860 } });
  await context.addCookies([{ name: "__Host-climbos", value: backend.token, domain: SITE, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
  // The visitors' faces have an address of their own, where WebKit takes no certificate but a real one. A small picture stands in for them all.
  await context.route(`https://${PICTURES}/**`, (r) => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PNG }));
  let where = "New test";
  await context.exposeBinding("refusedByPolicy", (_, what) => fail(where, `the security policy refused ${what}`));
  await context.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => window.refusedByPolicy(`${e.blockedURI || "something inline"} (${e.effectiveDirective})`)));
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("console", (m) => { if (m.type() === "error") fail(where, `${m.text()}${m.location().url ? ` (${m.location().url.replace(/\?.*/, "")})` : ""}`); });
  page.on("pageerror", (e) => { /* WebKit's words for a request cut off by leaving the page */ if (!/access control checks/.test(e.message)) fail(where, e.message); });
  page.on("response", (r) => { if (r.status() >= 500) fail(where, `${new URL(r.url()).pathname} answered ${r.status()}`); });
  /** WEB_CHECK_SHOTS=folder keeps a picture of each page. */
  const shot = async (name) => { if (process.env.WEB_CHECK_SHOTS) await page.screenshot({ path: join(process.env.WEB_CHECK_SHOTS, `${name}.png`) }); };
  const open = new Set();
  let quietSince = Date.now();
  page.on("request", (q) => { open.add(q); });
  for (const over of ["requestfinished", "requestfailed"]) page.on(over, (q) => { open.delete(q); quietSince = Date.now(); });
  /** Waits until nothing has been loading for half a second. Pages ask again every few seconds, which is far enough apart. */
  const settled = async (name) => {
    quietSince = Date.now();
    for (const until = Date.now() + 10_000; open.size || Date.now() - quietSince < 500;) {
      if (Date.now() > until) return fail(name, `still loading after 10 seconds: ${[...open].map((q) => new URL(q.url()).pathname).join(", ") || "it keeps asking"}`);
      await page.waitForTimeout(50);
    }
  };
  /** No page may be wider than its window. Parts that are meant to slide, such as a row of tabs, do so inside it. In 2026-12 Admin was 330 pixels too wide on a tablet, and a report 98 on a phone. */
  const fits = async (name) => {
    for (const width of [320, 390, 768, 1024, 1100]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForTimeout(40);
      const over = await page.evaluate(() => {
        const wide = [document.documentElement, ...document.querySelectorAll("main *:not(.overflow-x-auto)")].filter((e) => { const s = getComputedStyle(e); return e.scrollWidth > e.clientWidth + 1 && (e === document.documentElement || (s.overflowY === "auto" && s.overflowX === "auto" && e.clientHeight > innerHeight / 3)); });
        return wide.length ? Math.max(...wide.map((e) => e.scrollWidth - e.clientWidth)) : 0;
      });
      if (over) fail(name, `is ${over} pixels wider than a window of ${width}`);
    }
    await page.setViewportSize({ width: 1180, height: 860 });
  };
  /** Opens a page, checks that it came with the security header, and waits for what it shows to load. */
  const visit = async (name, path, shows) => {
    where = name;
    // What the page before was still loading stops with it.
    open.clear();
    const answer = await page.goto(`https://${SITE}${path}`);
    if (!answer?.headers()["content-security-policy"]) fail(name, "the page came without its security header");
    await shows().first().waitFor().catch(() => fail(name, "the page didn’t show what it should"));
    await settled(name);
    await shot(name);
    await fits(name);
  };

  // The types stand under tabs, the popular ones first.
  const tabs = () => page.getByRole("tablist").first().getByRole("tab");
  await visit("New test", "/app/new", tabs);
  const upload = async (tab, type, file) => {
    await tabs().filter({ hasText: tab }).click();
    await page.getByRole("radio", { name: new RegExp(`^${type}`) }).click();
    await page.locator('input[type="file"]').first().setInputFiles(file);
    const row = page.locator("li", { hasText: file.name });
    await row.getByText("Uploaded", { exact: true }).waitFor().catch(async () => fail("New test", `${file.name} didn’t upload: ${(await row.innerText().catch(() => "it isn’t listed")).replace(/\s+/g, " ")}`));
  };
  await upload("Popular", "Page", { name: "small.png", mimeType: "image/png", buffer: PNG });
  await upload("Ads and social", "Social post", { name: "clip.mp4", mimeType: "video/mp4", buffer: MP4 });
  const kept = await (await fetch(`${local}/check/assets`)).json();
  for (const [name, mime, size] of [["small.png", "image/png", PNG.length], ["clip.mp4", "video/mp4", MP4.length]]) if (!kept.some((a) => a.name === name && a.mime === mime && a.size === size)) fail("New test", `the backend doesn’t have ${name} whole`);
  // On a phone the types stand in two columns, and each note keeps to one line.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of await tabs().all()) {
    await tab.click();
    for (const note of await page.getByRole("radiogroup", { name: "Type of test" }).getByRole("radio").evaluateAll((all) => all.flatMap((b) => { const n = b.querySelector("span > span:last-child"); return n.getBoundingClientRect().height > parseFloat(getComputedStyle(n).lineHeight) * 1.5 ? [n.textContent] : []; }))) fail("New test", `“${note}” takes two lines at 390 px`);
  }
  await shot("New test on a phone");
  await page.setViewportSize({ width: 1180, height: 860 });

  await visit("A report", `/app/tests/${backend.run}`, () => page.locator("main").getByText("tidypots.example"));
  // The parts that show what visitors met: the findings with their screens, and the visitors with their faces.
  await visit("A report’s findings", `/app/tests/${backend.run}?tab=findings`, () => page.locator("main").getByText(backend.finding));
  await visit("A report’s visitors", `/app/tests/${backend.run}?tab=visitors`, () => page.locator("main").getByText(backend.visitor));
  // The accessibility report comes as a file, made by the server.
  await visit("A report’s checks", `/app/tests/${backend.run}?tab=technical`, () => page.getByRole("button", { name: "Accessibility report" }));
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Accessibility report" }).click();
  const file = await saved, text = readFileSync(await file.path(), "utf8");
  if (!/^accessibility-.+\.html$/.test(file.suggestedFilename()) || !text.includes("<h1>Accessibility report</h1>")) fail(where, `the accessibility report came as ${file.suggestedFilename()}, ${text.length} characters`);
  // The hill in each of its places, and the lists beside it.
  await visit("Home", "/app", () => page.getByRole("region", { name: "What needs you" }));
  await visit("One website", "/app/projects/tidypots.example", () => page.locator("main").getByText("tidypots.example"));
  // The post from before is still in the form, so its own words stand here. An empty form would say “Who goes”.
  await visit("New test, who goes", "/app/new?step=2", () => page.getByRole("heading", { name: "Who sees it" }));
  await visit("One step", `/app/tests/${backend.run}?at=0`, () => page.locator("main").getByText("tidypots.example"));
  await visit("People", "/app/visitors", () => page.getByRole("button", { name: "Create people" }));
  await visit("Problems", "/app/problems", () => page.getByRole("heading", { name: "Problems" }));
  await visit("Schedules", "/app/schedules", () => page.getByRole("heading", { name: "Schedules" }));
  await visit("Settings", "/app/settings/account", () => page.getByRole("heading", { name: "Settings" }));
  await visit("Settings, branding", "/app/settings/branding", () => page.getByRole("heading", { name: "Your own address" }));
  // Marketing critics, the other tool, and the way back.
  await visit("Marketing critics", "/app/critics", () => page.locator("main").getByText("Name the reader"));
  await visit("Reviews", "/app/critics/reviews", () => page.locator("main").getByText("tidypots.example"));
  await visit("The critics", "/app/critics/who", () => page.getByRole("heading", { name: "Buyer psychology" }));
  await visit("New review", "/app/critics/new", () => page.getByRole("radio", { name: /^Pasted text/ }));
  await visit("New review, who reviews it", "/app/critics/new?step=2", () => page.getByRole("checkbox", { name: "Positioning" }));
  await visit("A review", `/app/critics/reviews/${backend.review}`, () => page.getByText("Name the reader in the headline"));
  if (!(await page.locator("main img").first().evaluate((i) => i.naturalWidth))) fail(where, "a screen the critics looked at doesn’t show");
  // Customer voice, the first of the desk tools, and the brief its lines go to.
  await visit("Customer voice", "/app/voice", () => page.locator("main").getByText("Fix the glaze"));
  await visit("New reading", "/app/voice/new", () => page.getByRole("textbox", { name: "What customers wrote" }));
  await visit("New search check", "/app/search-check/new", () => page.getByRole("textbox", { name: "Web address" }));
  await visit("Results of a project", "/app/voice/results?project=tidypots.example", () => page.locator("main").getByText("6 reviews"));
  await visit("A reading", `/app/voice/results/${backend.work}`, () => page.locator("main").getByText("The glaze chips in winter").first());
  await visit("A business brief", "/app/critics/projects/tidypots.example?tab=brief", () => page.locator("main").getByText("Customers say:"));
  await page.getByRole("button", { name: /^Tool: Marketing critics/ }).click();
  await page.getByRole("menuitem", { name: /^Visitor tests/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/app/critics")).catch(() => fail(where, "the switch didn’t lead to visitor tests"));
  await visit("Audit requests, connections", "/app/requests?tab=connections", () => page.getByText("Connected by Airly with Allow"));
  if (!(await page.getByText("Disconnected", { exact: true }).isVisible())) fail(where, "an app that gave its access back isn’t shown as disconnected");
  // Another website asks to hand in audit requests. Allow sends the person back to it with a code. Nothing outside is really opened.
  await visit("Allow audit requests", backend.connect, () => page.getByRole("heading", { name: "Connect Studio North?" }));
  await context.route("https://airly.example/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<p>Back</p>" }));
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(/^https:\/\/airly\.example\/done\?/).catch(() => fail(where, "Allow didn’t lead back to the website"));
  const back = new URL(page.url()).searchParams;
  if (!back.get("code")?.startsWith("cos_cd_") || back.get("state") !== "s1") fail(where, "Allow led back without a code");
  await visit("The home page", "/", () => page.getByRole("heading", { level: 1 }));
  // Every page about a kind of test that is public in this build. Those of types that are still coming aren't linked, so they aren't opened either.
  await visit("Everything you can test", "/test", () => page.getByRole("heading", { level: 1 }));
  for (const path of await page.locator('main a[href^="/test/"]').evaluateAll((all) => [...new Set(all.map((a) => a.getAttribute("href")))])) await visit(path, path, () => page.getByRole("heading", { level: 1 }));
  await visit("The example report", "/sample", () => page.getByText("This is an example."));
}

let broke;
await main().catch((e) => { broke = e instanceof Error ? e.message : String(e); });
clearTimeout(timer);
if (broke) wrong.push(broke);
await end(wrong.length ? 1 : 0, wrong.length ? wrong.join("\n") : `New test, a report, the hill, People, Problems, Schedules, Settings, Audit requests and Marketing critics are clean, and both files uploaded (${((Date.now() - began) / 1000).toFixed(1)} s).`);
