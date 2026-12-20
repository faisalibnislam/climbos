// Walks the whole web app like a new customer would, in WebKit, against the local stack. No real Claude, mail or payment.
// Needs `npx convex dev` in apps/cloud, `pnpm --filter @climbos/runner stack` and the web app running, then:
//   STAFF_EMAIL=… STAFF_KEY=<authenticator key> node --import tsx test/everything.ts http://localhost:3107
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { webkit, type Page } from "playwright";

const base = process.argv[2] ?? "http://localhost:3107", practice = "localtest.me:4170" /* a public name for this computer */, run = Date.now().toString(36);
const cloud = fileURLToPath(new URL("../../cloud", import.meta.url)), used = new Map<string, number>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = async (what: string, go: () => Promise<unknown>) => { const at = Date.now(); await go(); console.log(`ok  ${what} (${((Date.now() - at) / 1000).toFixed(1)} s)`); };
const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };

/** The newest code in the local outbox. Nothing is emailed here. */
function mailed(to: string) {
  const rows = execFileSync("npx", ["convex", "data", "outbox", "--order", "desc", "--limit", "8", "--format", "jsonl"], { cwd: cloud, env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const row = rows.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { to: string; subject: string }).find((r) => r.to === to && /^\d{6}/.test(r.subject));
  return row!.subject.slice(0, 6);
}
/** A code that hasn't been used yet: each 30-second code works once. */
async function totp(key: string) {
  const secret = key.replace(/\s/g, "").toUpperCase(); let n = Math.floor(Date.now() / 30_000);
  while (n <= (used.get(secret) ?? 0)) { await wait(1000); n = Math.floor(Date.now() / 30_000); }
  used.set(secret, n);
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), at = Buffer.alloc(8); at.writeBigUInt64BE(BigInt(n));
  const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(at).digest(), o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

const engine = await webkit.launch();
async function person(phone = false) {
  const page = await (await engine.newContext({ viewport: phone ? { width: 375, height: 812 } : { width: 1280, height: 860 }, permissions: [] })).newPage();
  page.setDefaultTimeout(20_000); page.on("pageerror", (e) => { if (/access control checks/.test(e.message)) return; /* WebKit's words for a request cut off by leaving the page */ console.error(`page error: ${e.message}`); process.exitCode = 1; });
  return page;
}
const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const field = (p: Page, name: string) => p.getByRole("textbox", { name, exact: true });
async function email(p: Page, address: string, from = "/sign-in") {
  await p.goto(base + from); await field(p, "Email").fill(address); await button(p, "Email me a code").click();
  const code = field(p, "Code from your email"); await code.waitFor(); await code.fill(mailed(address));
}
async function signUp(p: Page, address: string, name: string) {
  await email(p, address, "/sign-in?new=1");
  await button(p, /Type a key instead/).click(); const key = await p.locator("code").innerText();
  await field(p, "Your name").fill(name); await field(p, "Code from the app").fill("000000");
  await p.waitForFunction(() => (document.querySelector("[aria-label='Code from the app']") as HTMLInputElement).value === "");
  must(await p.getByText("Save your recovery codes").count() === 0, "a wrong code was accepted");
  await field(p, "Code from the app").fill(await totp(key));
  await p.getByText("Save your recovery codes").waitFor(); const codes = await p.locator("ul li").allInnerTexts();
  must(await button(p, "Open climbOS").isDisabled(), "the codes can be skipped");
  await p.getByRole("checkbox", { name: /saved these codes/ }).click(); await button(p, "Open climbOS").click(); await p.waitForURL(/\/app/);
  return { key, codes };
}

const owner = await person(), colleague = await person(), staff = await person(), reader = await person(true);
const a = `owner-${run}@climbos.test`, b = `colleague-${run}@climbos.test`, fresh = `Ada’s test team ${run}`;
let mine = { key: "", codes: [] as string[] }, report = "", link = "", key = "";

await step("signs up with an emailed code and an authenticator app", async () => { mine = await signUp(owner, a, "Ada Owner"); must(mine.codes.length >= 8, "too few recovery codes"); });
await step("can’t start a test without credit", async () => {
  await owner.goto(`${base}/app`); await field(owner, "Website").fill("practice.example"); await owner.getByText("This team has no credit yet").waitFor();
  must(await button(owner, "Start test").isDisabled(), "a test can start without credit");
});
await step("renames the team", async () => {
  await owner.goto(`${base}/app/settings/team`); await field(owner, "Team name").fill(fresh); await wait(1500); await owner.reload();
  await owner.waitForFunction((n) => (document.querySelector("[aria-label='Team name']") as HTMLInputElement | null)?.value === n, fresh);
});
await step("staff sign in and give the team $20", async () => {
  await email(staff, process.env.STAFF_EMAIL!); await field(staff, "Code from your authenticator app").fill(await totp(process.env.STAFF_KEY!)); await staff.waitForURL(/\/app/);
  await staff.goto(`${base}/app/admin`); await staff.getByPlaceholder("Email or team name").fill(fresh); await button(staff, "Credit…").first().click();
  const sheet = staff.getByRole("dialog"); await sheet.getByRole("textbox", { name: "Amount" }).fill("20"); await sheet.getByRole("textbox", { name: "Reason" }).fill("Local test"); await sheet.getByRole("button").last().click();
  await staff.getByText("$20.00").first().waitFor();
});
await step("someone else can’t open the staff page", async () => { const r = await owner.goto(`${base}/app/admin`); must(r!.status() === 404 || !(await owner.getByText("Accounts, teams and credit").count()), "the staff page opened"); });
await step("runs a test with 3 visitors and gets a report", async () => {
  await owner.goto(`${base}/app`); await field(owner, "Website").fill(`http://${practice}`);
  await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await button(owner, "Start test").click(); await owner.waitForURL(/\/app\/tests\//).catch(async () => { throw new Error(`the test didn’t start: ${await owner.locator("main").innerText()}`); }); report = new URL(owner.url()).pathname;
  await button(owner, "Share").waitFor({ timeout: 240_000 });
});
await step("shares the report; a stranger on a phone reads it with its pictures", async () => {
  await button(owner, "Share").click(); await owner.getByRole("switch", { name: "Share with a link" }).click();
  const at = owner.getByRole("dialog").locator("input[value^='http']"); await at.waitFor(); link = await at.inputValue();
  const r = await reader.goto(link); must(r!.ok(), "the link doesn’t open");
  const pictures = await reader.evaluate(async () => { document.querySelectorAll("details").forEach((d) => { d.open = true; }); const all = Array.from(document.images); all.forEach((i) => { i.loading = "eager"; }); await new Promise((r) => setTimeout(r, 3000)); return { all: all.length, shown: all.filter((i) => i.naturalWidth > 0).length, wide: document.documentElement.scrollWidth > innerWidth }; });
  must(pictures.all > 0 && pictures.all === pictures.shown, `pictures missing: ${JSON.stringify(pictures)}`); must(!pictures.wide, "the report scrolls sideways on a phone");
});
await step("turns the link off", async () => { await owner.getByRole("switch", { name: "Share with a link" }).click(); await wait(1500); must((await reader.goto(link))!.status() === 404, "the link still opens"); await button(owner, "Done").click(); });
await step("signs in to a website in the cloud window and sends visitors there", async () => {
  await owner.goto(`${base}/app`, { waitUntil: "networkidle" }); await field(owner, "Website").fill(`http://${practice}/login`); await owner.getByRole("switch", { name: "Visit while signed in" }).click();
  must(await button(owner, "Start test").isDisabled(), "a signed-in test can start without a sign-in"); await button(owner, "Sign in…").click();
  const glass = owner.getByRole("textbox", { name: /Click and type here/ }); await glass.waitFor({ timeout: 40_000 });
  const tap = async (x: number, y: number) => { const b = (await glass.boundingBox())!; await owner.mouse.click(b.x + (x * b.width) / 1120, b.y + (y * b.height) / 700); };
  await owner.waitForFunction(() => document.querySelector("img[alt='Sign in']")); await tap(100, 115); await owner.keyboard.type("pat@example.com"); await tap(100, 165); await owner.keyboard.type("practice-only"); await owner.keyboard.press("Enter");
  await owner.waitForFunction(() => document.querySelector("img[alt='Your account']")); await button(owner, "Save sign-in").click(); await owner.getByText("Sign-in saved").waitFor();
  await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await button(owner, "Start test").click(); await owner.waitForURL(/\/app\/tests\//); await button(owner, "Share").waitFor({ timeout: 240_000 }); await owner.getByText(/signed in/i).first().waitFor();
  await owner.goto(`${base}/app/settings/testing`); await button(owner, "Remove").click(); await owner.getByText("No saved sign-ins").waitFor();
});
await step("makes an API key after confirming with a fresh code", async () => {
  let asked = false;
  await owner.route("**/api/rpc", async (r) => { if (!asked && (r.request().postData() ?? "").includes('"keys.create"')) { asked = true; const real = await r.fetch({ postData: JSON.stringify({ fn: "auth.me", args: {} }) }); return r.fulfill({ response: real, status: 403, json: { error: { code: "prove", message: "Confirm it’s you." } } }); } await r.fallback(); });
  await owner.goto(`${base}/app/settings/connections`); await button(owner, "New key").click(); await field(owner, "Name").fill("Walkthrough"); await button(owner, "Make key").click();
  await owner.getByText("Confirm it’s you").first().waitFor(); await field(owner, "Code from your authenticator app").fill(await totp(mine.key));
  const shown = owner.locator("input[value^='cos_live_']"); await shown.waitFor(); key = await shown.inputValue(); await button(owner, "Done").click();
  const r = await fetch(`${base}/api/v1/tests`, { headers: { authorization: `Bearer ${key}` } }), j = await r.json() as { data: { id: string; status: string }[] };
  must(r.ok && j.data.length === 2 && report.endsWith(j.data[1]!.id) && j.data[1]!.status === "finished", "the API doesn’t show the test");
});
await step("invites a colleague, who signs up, joins and sees the report", async () => {
  await owner.goto(`${base}/app/settings/team`); await owner.getByRole("textbox", { name: "Email to invite" }).fill(b); await button(owner, "Invite").click(); await owner.getByText(/Invited as/).waitFor();
  await signUp(colleague, b, "Ben Colleague"); await button(colleague, "Join").click(); await colleague.getByText(/localtest\.me/).first().waitFor();
  await colleague.waitForURL(/\/app$/); await colleague.waitForLoadState("networkidle");
  await colleague.goto(base + report); await button(colleague, "Share").waitFor();
  await colleague.goto(`${base}/app/settings/connections`); await wait(1500); must(!(await button(colleague, "New key").count()), "a member can make keys");
});
await step("removes the colleague, who loses access at once", async () => {
  await owner.reload(); await button(owner, "More for Ben Colleague").click(); await owner.getByRole("menuitem", { name: /Remove/ }).click(); await owner.getByRole("alertdialog").or(owner.getByRole("dialog")).getByRole("button", { name: "Remove" }).click();
  await button(owner, "More for Ben Colleague").waitFor({ state: "detached" }); await colleague.goto(base + report); await wait(2500); must(!(await button(colleague, "Share").count()), "the report still opens");
});
await step("gets back in with a recovery code, once", async () => {
  for (const good of [true, false]) {
    const p = await person(); await email(p, a); await button(p, "Use a recovery code").click(); await field(p, "Recovery code").fill(mine.codes[0]!); await button(p, "Sign in").click();
    if (good) await p.waitForURL(/\/app/); else { await wait(2500); must(p.url().includes("sign-in"), "a recovery code worked twice"); }
    await p.context().close();
  }
});
await step("signs out", async () => { await owner.goto(`${base}/app/settings/account`); await owner.getByText("Signed-in devices").waitFor(); await owner.context().clearCookies(); await owner.goto(`${base}/app`); await owner.waitForURL(/sign-in/); });
await engine.close();
