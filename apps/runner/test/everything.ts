// Walks the whole web app like a new customer would, in WebKit, against the local stack. No real Claude, mail or payment.
// Needs `npx convex dev` in apps/cloud, `pnpm --filter @climbos/runner stack` and the web app running, then:
//   STAFF_EMAIL=… STAFF_KEY=<authenticator key> node --import tsx test/everything.ts http://localhost:3107
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit, type Page } from "playwright";

const base = process.argv[2] ?? "http://localhost:3107", practice = "localtest.me:4170" /* a public name for this computer */, rival = "rival.localtest.me:4170", run = Date.now().toString(36);
const cloud = fileURLToPath(new URL("../../cloud", import.meta.url)), used = new Map<string, number>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shots = process.env.SHOTS; /* a folder for pictures of the new screens */
const failed: string[] = []; /** A failed step is written down and the rest still runs, except the first ones, which everything needs. */
const step = async (what: string, go: () => Promise<unknown>, needed = false) => { const at = Date.now(); try { await go(); console.log(`ok  ${what} (${((Date.now() - at) / 1000).toFixed(1)} s)`); } catch (e) { if (shots) for (const [n, c] of engine.contexts().entries()) for (const [m, q] of c.pages().entries()) await q.screenshot({ path: `${shots}/failed-${failed.length}-${n}-${m}.png` }).catch(() => undefined); if (needed) throw new Error(`${what}: ${e instanceof Error ? e.message : e}`, { cause: e }); failed.push(what); console.log(`NO  ${what}: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 400)}`); } };
const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };

/** The newest code in the local outbox. Nothing is emailed here. */
function outbox() {
  const rows = execFileSync("npx", ["convex", "data", "outbox", "--order", "desc", "--limit", "8", "--format", "jsonl"], { cwd: cloud, env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return rows.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { to: string; subject: string; text: string });
}
const mailed = (to: string) => outbox().find((r) => r.to === to && /^\d{6}/.test(r.subject))!.subject.slice(0, 6), letter = (to: string) => outbox().find((r) => r.to === to)!.text;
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
const shot = async (p: Page, name: string) => {
  // Inside the app only its panes scroll. If the page does, something hidden sticks out of one.
  if (new URL(p.url()).pathname.startsWith("/app")) { const [tall, wide] = await p.evaluate(() => { const d = document.documentElement; return [d.scrollHeight - d.clientHeight, d.scrollWidth - d.clientWidth] as const; }); must(tall <= 1 && wide <= 1, `${name}: the page itself scrolls by ${wide} × ${tall}`); }
  if (shots) { await wait(600); await p.screenshot({ path: `${shots}/${name}.png` }); } };
const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const field = (p: Page, name: string) => p.getByRole("textbox", { name, exact: true });
const password = "three plain copper spoons";
/** Signs in with the password, up to the second step. */
async function enter(p: Page, address: string) { await p.goto(`${base}/sign-in`); await field(p, "Email").fill(address); await p.getByLabel("Password", { exact: true }).last().fill(password); await button(p, "Continue").click(); }
/** Sets a password with an emailed code, as someone invited or forgetful does. */
async function choose(p: Page, address: string) {
  await p.goto(`${base}/sign-in?new=1`); await p.getByText("climbOS is invite only").first().waitFor(); await button(p, "I was invited. Set my password").click();
  await field(p, "Email").fill(address); await button(p, "Email me a code").click();
  const code = field(p, "Code from your email"); await code.waitFor(); await code.fill(mailed(address)); await p.getByLabel("New password").last().fill(password); await button(p, "Set password and continue").click();
}
async function signUp(p: Page, address: string, name: string) {
  await choose(p, address);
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
const a = `owner-${run}@climbos.test`, b = `colleague-${run}@climbos.test`, client = `client-${run}@climbos.test`, fresh = `Ada’s test team ${run}`;
let mine = { key: "", codes: [] as string[] }, report = "", link = "", key = "";

await step("nobody gets in without an invitation", async () => {
  const p = await person(), no = `stranger-${run}@climbos.test`; await p.goto(base); must(!(await p.getByText(/create an account|sign up/i).count()), "the site offers an account"); await p.goto(`${base}/sign-in?new=1`); await shot(p, "invite-only"); await button(p, "I was invited. Set my password").click();
  await field(p, "Email").fill(no); await button(p, "Email me a code").click(); await field(p, "Code from your email").waitFor(); await shot(p, "set-password"); must(!outbox().some((r) => r.to === no), "a stranger was emailed");
  await p.context().close();
}, true);
await step("staff sign in, make a team and invite its admin", async () => {
  await enter(staff, process.env.STAFF_EMAIL!);
  if (await staff.getByText("don’t match").waitFor({ timeout: 4000 }).then(() => true, () => false)) await choose(staff, process.env.STAFF_EMAIL!); // the first time here
  await field(staff, "Code from your authenticator app").fill(await totp(process.env.STAFF_KEY!)); await staff.waitForURL(/\/app/);
  await button(staff, /boss@climbos\.test/).click(); await staff.getByRole("menuitem", { name: "New team…" }).click(); await field(staff, "Team name").fill(`Team ${run}`); await button(staff, "Create team").click(); await staff.waitForURL(/settings\/team/);
  await staff.getByRole("textbox", { name: "Email to invite" }).fill(a); await staff.getByRole("combobox", { name: "Role" }).click(); await staff.getByRole("option", { name: "Admin" }).click(); await button(staff, "Invite").click(); await staff.getByText(/Invited as/).waitFor();
  must(letter(a).includes("invite only") || letter(a).includes("password"), "the invitation doesn’t say how to get in");
}, true);
await step("signs up with the invitation, a password and an authenticator app", async () => { mine = await signUp(owner, a, "Ada Owner"); must(mine.codes.length >= 8, "too few recovery codes"); }, true);
await step("can’t start a test without credit", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await field(owner, "Website").fill("practice.example"); await owner.getByText("This team has no credit left").waitFor();
  must(await button(owner, "Start test").isDisabled(), "a test can start without credit");
});
await step("renames the team", async () => {
  await owner.goto(`${base}/app/settings/team`); await field(owner, "Team name").fill(fresh); await wait(1500); await owner.reload();
  await owner.waitForFunction((n) => (document.querySelector("[aria-label='Team name']") as HTMLInputElement | null)?.value === n, fresh);
});
await step("staff give the team $20", async () => {
  await staff.goto(`${base}/app/admin`); await staff.getByPlaceholder("Email or team name").fill(fresh); await wait(1500); await button(staff, "Credit…").first().click();
  const sheet = staff.getByRole("dialog"); await sheet.getByRole("textbox", { name: "Amount" }).fill("20"); await sheet.getByRole("textbox", { name: "Reason" }).fill("Local test"); await sheet.getByRole("button").last().click();
  await staff.getByText("$20.00").first().waitFor(); await wait(500); await shot(staff, "admin-people"); await button(staff, "Claude and cost").click(); await staff.getByText("Which model does what").waitFor(); await shot(staff, "admin-claude");
}, true);
await step("someone else can’t open the staff page", async () => { const r = await owner.goto(`${base}/app/admin`); must(r!.status() === 404 || !(await owner.getByText("Teams and people").count()), "the staff page opened"); });
await step("runs a test with 3 visitors and gets a report", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await field(owner, "Website").fill(`http://${practice}`);
  await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await shot(owner, "new-test"); await button(owner, "Start test").click(); await owner.waitForURL(/\/app\/tests\/(?!new)/).catch(async () => { throw new Error(`the test didn’t start: ${await owner.locator("main").innerText()}`); }); report = new URL(owner.url()).pathname;
  await button(owner, "Share").waitFor({ timeout: 240_000 });
}, true);
await step("shares the report; a stranger on a phone reads it with its pictures", async () => {
  await button(owner, "Share").click(); await owner.getByRole("switch", { name: "Share with a link" }).click();
  const at = owner.getByRole("dialog").locator("input[value^='http']"); await at.waitFor(); link = await at.inputValue();
  const r = await reader.goto(link); must(r!.ok(), "the link doesn’t open");
  const pictures = await reader.evaluate(async () => { document.querySelectorAll("details").forEach((d) => { d.open = true; }); const all = Array.from(document.images); all.forEach((i) => { i.loading = "eager"; }); await new Promise((r) => setTimeout(r, 3000)); return { all: all.length, shown: all.filter((i) => i.naturalWidth > 0).length, wide: document.documentElement.scrollWidth > innerWidth }; });
  must(pictures.all > 0 && pictures.all === pictures.shown, `pictures missing: ${JSON.stringify(pictures)}`); must(!pictures.wide, "the report scrolls sideways on a phone");
});
await step("turns the link off", async () => { await owner.getByRole("switch", { name: "Share with a link" }).click(); await wait(1500); must((await reader.goto(link))!.status() === 404, "the link still opens"); await button(owner, "Done").click(); });
await step("runs a quick check and gets a one-page answer", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await owner.getByRole("radio", { name: /Quick check/ }).click(); await field(owner, "Website").fill(`http://${practice}`);
  must(!(await owner.getByRole("combobox", { name: "Number of visitors" }).count()), "a quick check asks for a number of visitors");
  await button(owner, "Start quick check").click(); await owner.waitForURL(/\/app\/tests\/(?!new)/); await owner.getByText("Want the full picture?").waitFor({ timeout: 240_000 });
  must(!(await owner.getByRole("button", { name: "Findings" }).count()), "a quick check has the full report’s tabs"); await shot(owner, "quick");
});
await step("compares with a competitor", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await owner.getByRole("radio", { name: /Compare with a competitor/ }).click(); await field(owner, "Website").fill(`http://${practice}`);
  must(await button(owner, "Start both tests").isDisabled(), "a comparison starts with one address"); await field(owner, "Competitor").fill(`http://${rival}`); await shot(owner, "new-compare");
  await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await button(owner, "Start both tests").click(); await owner.waitForURL(/\/app\/compare\//); await button(owner, "Export").waitFor({ timeout: 300_000 }); await shot(owner, "compare");
  must((await owner.locator("main").innerText()).includes(rival), "the competitor isn’t named");
});
await step("follows a problem: marked as fixed, open again, and retested", async () => {
  await owner.goto(`${base}${report}?tab=findings`); await owner.getByText("Why it ranks here").first().waitFor(); await shot(owner, "findings");
  await owner.goto(`${base}/app/problems`); await button(owner, "Mark as fixed").first().waitFor(); await shot(owner, "problems"); const open = await button(owner, "Mark as fixed").count();
  await button(owner, "Mark as fixed").first().click(); await owner.waitForFunction((n) => Array.from(document.querySelectorAll("button")).filter((b) => b.textContent === "Mark as fixed").length === n - 1, open);
  await owner.getByRole("button", { name: /^Fixed / }).click(); await owner.getByText(/^Marked as fixed on/).waitFor(); await button(owner, "Not fixed").click(); await owner.getByRole("button", { name: /^Open \(/ }).click();
  await button(owner, "Retest").first().click(); await owner.getByText(/Estimated cost/).waitFor(); await shot(owner, "retest"); await button(owner, "Start retest").click(); await owner.waitForURL((u) => /\/app\/tests\//.test(u.pathname) && u.pathname !== report);
  await button(owner, "Share").waitFor({ timeout: 240_000 }); await owner.getByText(/The problem is still there|No visitor saw the problem this time/).waitFor(); await shot(owner, "retested");
});
await step("finds growth ideas, approves one and measures it", async () => {
  await owner.goto(`${base}/app/growth`); await button(owner, "Find ideas").waitFor(); await owner.getByText(/It uses about \$/).waitFor(); await shot(owner, "growth-empty"); await button(owner, "Find ideas").click();
  await owner.getByText("Make the button do something").waitFor(); await shot(owner, "growth"); await button(owner, "Approve").click(); await button(owner, "It’s live, measure it").click(); await owner.getByText(/and at most \$/).waitFor(); await shot(owner, "growth-measure");
  await button(owner, "Yes, measure it").click(); await owner.waitForURL(/\/app\/tests\/(?!new)/); await button(owner, "Share").waitFor({ timeout: 240_000 });
  await owner.goto(`${base}/app/growth`); await owner.getByRole("button", { name: /^Measured/ }).click(); await owner.getByText(/^(Still there|Not seen again|It worked)$/).waitFor(); await shot(owner, "growth-done");
});
await step("does things by prompt, and asks before big steps", async () => {
  const say = async (text: string) => { await owner.getByRole("textbox", { name: "Message" }).fill(text); await button(owner, "Send").click(); }, chat = owner.getByRole("dialog", { name: "Assistant" });
  await owner.goto(`${base}/app/folders`); await owner.keyboard.press("Meta+j"); await chat.waitFor(); await shot(owner, "assistant-empty");
  await say("Make a folder for my clients"); await chat.getByText(/^Done\./).waitFor(); await owner.locator("main").getByText("Made by prompt").first().waitFor();
  await say(`Delete the test ${report.split("/").pop()!}`); await chat.getByText(/^Delete the test of/).waitFor(); await shot(owner, "assistant-card"); await chat.getByRole("button", { name: "Cancel" }).click(); await chat.getByText("Fine, I left it.").waitFor();
  await chat.locator("input[type=file]").setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Email\nAnn,ann@acme.com\nBob,gone@acme.com\n") }); await chat.getByText("people.csv").waitFor();
  await say("Are these right?"); await chat.getByText("Check 2 addresses?").waitFor(); await shot(owner, "assistant-file"); await chat.getByRole("button", { name: "Check addresses" }).click(); await chat.getByText(/^Done\./).nth(1).waitFor();
  await say("Change my password"); await owner.waitForURL(/\/app\/settings\/account/); await shot(owner, "assistant-page"); await chat.getByRole("button", { name: "New chat" }).click(); await chat.getByRole("button", { name: "Close" }).click();
  await owner.goto(base + report); await button(owner, "Share").waitFor();
});
await step("works on a standing instruction alone, and leaves what needs a person", async () => {
  const write = async (text: string) => { await owner.goto(`${base}/app/assistant`); await button(owner, "New instruction").click(); await owner.getByRole("textbox", { name: "What should it do?" }).fill(text); await shot(owner, "standing-new"); const before = await button(owner, "Do it now").count(); await button(owner, "Start").click(); await button(owner, "Do it now").nth(before).waitFor(); await owner.getByRole("dialog").waitFor({ state: "detached" }); await button(owner, "Do it now").last().click(); };
  await write("Look at the problems"); await owner.getByText(/^Done\. I have/).waitFor({ timeout: 60_000 }); await shot(owner, "standing");
  await write("share it with someone"); await owner.getByText(/This needs the person/).waitFor({ timeout: 60_000 }); await shot(owner, "standing-refused");
  await owner.goto(`${base}/app/settings/team`); await owner.getByRole("textbox", { name: "Email to invite" }).waitFor(); await wait(1500); must(!(await owner.getByText("someone@example.com").count()), "it invited someone alone");
});
await step("tries a task with a goal, on a slow connection, and gets a report without a grade", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await owner.getByRole("radio", { name: /Full test/ }).click(); await field(owner, "Website").fill(`http://${practice}`); await owner.getByRole("radio", { name: /task/i }).click(); await owner.getByRole("textbox", { name: "Task" }).fill("Find out how to get in touch");
  await field(owner, "Page they reach").fill("/contact"); await owner.getByRole("combobox", { name: "Trial conditions" }).click(); await owner.getByRole("option", { name: "Slow connection" }).click(); await shot(owner, "new-goal");
  await owner.getByRole("combobox", { name: "Who visits" }).click(); await owner.getByRole("option", { name: "Everyday people 2" }).click(); await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await button(owner, "Start test").click(); await owner.waitForURL(/\/app\/tests\/(?!new)/); await button(owner, "Share").waitFor({ timeout: 240_000 }); await owner.getByText(/no grade/i).first().waitFor(); await owner.getByText("Found the right page").first().waitFor(); await shot(owner, "trial");
  await owner.goto(`${base}/app/visitors?set=built-in-2`); await owner.getByText("How they differ").click(); await owner.getByText("Every trait has people at the low end").waitFor(); await shot(owner, "spread");
});
await step("asks a visitor a question", async () => {
  await owner.goto(`${base}${report}?tab=visitors`); await button(owner, "What would have made you buy?").first().click(); await owner.getByText("A delivery date. I couldn’t find one anywhere.").waitFor();
  await owner.reload(); await owner.getByText("A delivery date. I couldn’t find one anywhere.").waitFor(); await owner.getByText("A delivery date. I couldn’t find one anywhere.").scrollIntoViewIfNeeded(); await shot(owner, "ask");
});
await step("translates the report, also on the shared page", async () => {
  await button(owner, "Share").click(); await owner.getByRole("switch", { name: "Share with a link" }).click(); const at = owner.getByRole("dialog").locator("input[value^='http']"); await at.waitFor(); link = await at.inputValue(); await button(owner, "Done").click();
  await button(owner, "Export").click(); await owner.getByRole("menuitem", { name: /another language/ }).click(); await button(owner, "Translate to Spanish").click(); await owner.getByText("The report is ready in Spanish", { exact: false }).waitFor({ timeout: 120_000 }); await shot(owner, "translate");
  await reader.goto(`${link}?lang=es`); const text = await reader.locator("body").innerText(); must(text.includes("ES Learn more does nothing"), "the shared page isn’t translated"); must(await reader.locator("html").getAttribute("lang") === "es", "the page doesn’t say it is Spanish");
  const left = text.split("\n").map((l) => l.trim()).filter((l) => /[a-z]{3,} [a-z]{3,}/.test(l) && !l.includes("ES ")); if (left.length) console.log("    still in English:", left.slice(0, 12));
  await button(owner, "Done").click();
});
await step("keeps a client’s folder and emails the report", async () => {
  await owner.goto(`${base}/app/folders`); await button(owner, "New folder").first().click(); await field(owner, "Name").fill("Tidy Pots"); await button(owner, "Create folder").click(); await owner.getByRole("switch", { name: "Email scheduled reports for Tidy Pots" }).waitFor();
  await owner.getByRole("textbox", { name: "Email address" }).last().fill(client); await button(owner, "Add").last().click(); await owner.getByText(client).waitFor();
  await owner.goto(base + report); await button(owner, "More").click(); await owner.getByRole("menuitem", { name: /Folder and email/ }).click(); await owner.getByRole("dialog").getByRole("combobox", { name: "Folder" }).click(); await owner.getByRole("option", { name: "Tidy Pots" }).click();
  await button(owner, "Email report").click(); await owner.getByText("Sent to 1 address.").waitFor(); await button(owner, "Done").click();
  const stop = /https?:\/\/[^\s"]+\/stop\/[\w-]+/.exec(letter(client))![0]; await reader.goto(stop); await reader.getByText("Stop emailed reports?").waitFor(); await reader.getByRole("button", { name: "Stop these emails" }).click(); await reader.getByText("You won’t get these emails any more").waitFor();
  await owner.goto(`${base}/app/folders`); await owner.getByText("Stopped the emails").waitFor(); await shot(owner, "folders");
});
await step("schedules a weekly test and starts it once by hand", async () => {
  await owner.goto(`${base}/app/schedules`); await owner.getByRole("link", { name: "New schedule" }).first().click(); await field(owner, "Website").fill(`http://${practice}`);
  await button(owner, "Schedule tests").click(); await owner.waitForURL(/\/app\/schedules/); await owner.getByText("Every week").waitFor(); await button(owner, "Test now").click(); await button(owner, "Started").waitFor(); await shot(owner, "schedules");
  await owner.getByRole("switch", { name: /Schedule for/ }).click(); await owner.getByText("It starts no tests while it is off.").waitFor();
});
await step("shows the prices and sells nothing", async () => {
  await owner.goto(`${base}/app/settings/credits`); await owner.getByText("Packs aren’t on sale yet").waitFor(); await shot(owner, "credit"); must(!(await owner.getByRole("button", { name: /^(Add|Buy) \$/ }).count()) && !(await owner.getByRole("switch", { name: "Automatic top-up" }).count()), "credit can be bought");
});
await step("sends a fix only after staff allow it", async () => {
  await owner.goto(`${base}${report}?tab=findings`); await owner.getByText("Link it.").first().waitFor(); must(!(await button(owner, "Send the fix").count()), "Send the fix is on by default");
  await staff.reload(); await staff.getByPlaceholder("Email or team name").fill(fresh); await button(staff, `Extras for ${fresh}`).click(); await staff.getByRole("menuitem", { name: /Send the fix/ }).click(); await wait(1500);
  await owner.reload(); await button(owner, "Send the fix").first().click(); await shot(owner, "fix"); await owner.getByRole("menuitem", { name: /Copy a prompt/ }).waitFor(); await owner.getByRole("menuitem", { name: /Connect GitHub/ }).click(); await owner.waitForURL(/connections/); await button(owner, "Connect").click(); await owner.getByText("fine-grained personal access token", { exact: false }).waitFor(); await shot(owner, "tracker"); await shot(staff, "admin"); await button(owner, "Cancel").click();
});
await step("signs in to a website in the cloud window and sends visitors there", async () => {
  await owner.goto(`${base}/app/tests/new`, { waitUntil: "networkidle" }); await field(owner, "Website").fill(`http://${practice}/login`); await owner.getByRole("switch", { name: "Visit while signed in" }).click();
  must(await button(owner, "Start test").isDisabled(), "a signed-in test can start without a sign-in"); await button(owner, "Sign in…").click();
  const glass = owner.getByRole("textbox", { name: /Click and type here/ }); await glass.waitFor({ timeout: 40_000 });
  const tap = async (x: number, y: number) => { const b = (await glass.boundingBox())!; await owner.mouse.click(b.x + (x * b.width) / 1120, b.y + (y * b.height) / 700); };
  await owner.waitForFunction(() => document.querySelector("img[alt='Sign in']")); await tap(100, 115); await owner.keyboard.type("pat@example.com"); await tap(100, 165); await owner.keyboard.type("practice-only"); await owner.keyboard.press("Enter");
  await owner.waitForFunction(() => document.querySelector("img[alt='Your account']")); await button(owner, "Save sign-in").click(); await owner.getByText("Sign-in saved").waitFor();
  await owner.getByRole("combobox", { name: "Number of visitors" }).click(); await owner.getByRole("option", { name: "3", exact: true }).click();
  await button(owner, "Start test").click(); await owner.waitForURL(/\/app\/tests\/(?!new)/); await button(owner, "Share").waitFor({ timeout: 240_000 }); await owner.getByText(/signed in/i).first().waitFor();
  await owner.goto(`${base}/app/settings/testing`); await button(owner, "Remove").click(); await owner.getByText("No saved sign-ins").waitFor();
});
await step("makes an API key after confirming with a fresh code", async () => {
  let asked = false;
  await owner.route("**/api/rpc", async (r) => { if (!asked && (r.request().postData() ?? "").includes('"keys.create"')) { asked = true; const real = await r.fetch({ postData: JSON.stringify({ fn: "auth.me", args: {} }) }); return r.fulfill({ response: real, status: 403, json: { error: { code: "prove", message: "Confirm it’s you." } } }); } await r.fallback(); });
  await owner.goto(`${base}/app/settings/api`); await button(owner, "New key").click(); await field(owner, "Name").fill("Walkthrough"); await button(owner, "Make key").click();
  await owner.getByText("Confirm it’s you").first().waitFor(); await field(owner, "Code from your authenticator app").fill(await totp(mine.key));
  const shown = owner.locator("input[value^='cos_live_']"); await shown.waitFor(); key = await shown.inputValue(); await button(owner, "Done").click();
  const r = await fetch(`${base}/api/v1/tests`, { headers: { authorization: `Bearer ${key}` } }), j = await r.json() as { data: { id: string; status: string }[] };
  must(r.ok && j.data.some((t) => report.endsWith(t.id) && t.status === "finished"), "the API doesn’t show the test");
  const found = await (await fetch(`${base}/api/v1/problems?website=localtest.me`, { headers: { authorization: `Bearer ${key}` } })).json() as { data: { state: string; finding: string }[] };
  must(found.data?.length > 0 && found.data.every((p) => p.state === "open" || p.state === "fixed"), `the API doesn’t show the problems: ${JSON.stringify(found).slice(0, 200)}`);
});
await step("opens email checks, checks one address and then a list", async () => {
  await owner.goto(`${base}/app`); await owner.getByRole("link", { name: "Email checks" }).click(); await owner.waitForURL(/\/app\/email$/);
  await owner.getByRole("textbox", { name: "Email address", exact: true }).fill("gone@gmial.com"); await button(owner, "Check").click();
  await owner.getByText("Email to this address will bounce").waitFor(); await owner.getByText("gone@gmail.com").waitFor(); await shot(owner, "email-one");
  await owner.getByRole("textbox", { name: "Email addresses", exact: true }).fill("ann@acme.com, gone@acme.com, catchall@shop.com, unsure@corp.com, broken@"); await owner.getByRole("textbox", { name: "Name of the list" }).fill("Walkthrough");
  await button(owner, "Check the list").click(); await owner.waitForURL(/\/app\/email\/lists\//); await button(owner, "Stop").waitFor({ state: "detached" });
  await owner.getByText("The mail server says this mailbox doesn’t exist.").waitFor(); await owner.getByRole("button", { name: /^Undeliverable/ }).first().click(); await owner.getByText("ann@acme.com").waitFor({ state: "detached" }); await shot(owner, "email-list");
  const [file] = await Promise.all([owner.waitForEvent("download"), button(owner, "Export undeliverable").click()]), text = await readFile((await file.path())!, "utf8");
  must(text.includes("gone@acme.com") && text.includes("broken@") && !text.includes("ann@acme.com"), `the export has the wrong rows: ${text}`);
  await owner.goto(`${base}/app/email`); await owner.getByRole("link", { name: "History" }).or(owner.getByRole("tab", { name: "History" })).click(); await owner.getByText("gone@gmial.com").first().waitFor(); await shot(owner, "email-history");
  await owner.goto(`${base}/app/settings/credits`); await owner.getByText("Walkthrough").waitFor();
});
await step("checks email addresses through the API and a chat app", async () => {
  type Any = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const ask = async (path: string, body?: object, method = body ? "POST" : "GET", more: Record<string, string> = {}) => { const r = await fetch(`${base}/api/v1/${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...more }, body: body && JSON.stringify(body) }); return { status: r.status, json: (r.status === 204 ? {} : await r.json()) as Any }; };
  const one = await ask("emails/check", { email: "gone@acme.com" }); must(one.json.result === "undeliverable" && one.json.reasons[0] === "mailbox_not_found" && one.json.charged_usd === 0.006, JSON.stringify(one));
  const free = await ask("emails/check", { email: "unsure@corp.com" }); must(free.json.result === "unknown" && free.json.charged_usd === 0, JSON.stringify(free));
  const list = { name: "From the API", emails: ["ann@acme.com", "gone@acme.com", "ANN@acme.com"] }, made = await ask("emails", list, "POST", { "idempotency-key": run }), twice = await ask("emails", list, "POST", { "idempotency-key": run });
  must(made.status === 201 && made.json.total === 2 && twice.json.id === made.json.id, JSON.stringify([made, twice]));
  let now = made; for (let n = 0; n < 60 && now.json.status !== "finished"; n++) { await wait(500); now = await ask(`emails/${made.json.id}`); }
  const page = await ask(`emails/${made.json.id}/results?result=deliverable&limit=1`); must(page.json.data.length === 1 && page.json.data[0].email === "ann@acme.com", JSON.stringify(page));
  must((await ask(`emails/${made.json.id}/results?result=nice`)).status === 400, "a made-up result is accepted"); must((await ask("emails")).json.data[0].id === made.json.id, "the list isn’t in the lists");
  const chat = await (await fetch(`${base}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_email_list", arguments: { id: made.json.id } } }) })).text(); must(chat.includes("gone@acme.com"), `the chat app can’t read the list: ${chat.slice(0, 300)}`);
  must((await ask(`emails/${made.json.id}`, undefined, "DELETE")).status === 204 && (await ask(`emails/${made.json.id}`)).status === 404, "the list isn’t deleted");
});
await step("invites a colleague, who signs up, joins and sees the report", async () => {
  await owner.goto(`${base}/app/settings/team`); await owner.getByRole("textbox", { name: "Email to invite" }).fill(b); await button(owner, "Invite").click(); await owner.getByText(/Invited as/).waitFor();
  await signUp(colleague, b, "Ben Colleague"); await colleague.getByText(/localtest\.me/).first().waitFor();
  await colleague.waitForURL(/\/app$/); await colleague.waitForLoadState("networkidle");
  await colleague.goto(base + report); await button(colleague, "Share").waitFor();
  await colleague.goto(`${base}/app/settings/api`); await wait(1500); must(!(await button(colleague, "New key").count()), "a member can make keys");
});
await step("removes the colleague, who loses access at once", async () => {
  await owner.reload(); await button(owner, "More for Ben Colleague").click(); await owner.getByRole("menuitem", { name: /Remove/ }).click(); await owner.getByRole("alertdialog").or(owner.getByRole("dialog")).getByRole("button", { name: "Remove" }).click();
  await button(owner, "More for Ben Colleague").waitFor({ state: "detached" }); await colleague.goto(base + report); await wait(2500); must(!(await button(colleague, "Share").count()), "the report still opens");
});
await step("gets back in with a recovery code, once", async () => {
  for (const good of [true, false]) {
    const p = await person(); await enter(p, a); await button(p, "Use a recovery code").click(); await field(p, "Recovery code").fill(mine.codes[0]!); await button(p, "Sign in").click();
    if (good) await p.waitForURL(/\/app/); else { await wait(2500); must(p.url().includes("sign-in"), "a recovery code worked twice"); }
    await p.context().close();
  }
});
await step("signs out", async () => { await owner.goto(`${base}/app/settings/account`); await owner.getByText("Signed-in devices").waitFor(); await owner.context().clearCookies(); await owner.goto(`${base}/app`); await owner.waitForURL(/sign-in/); });
await engine.close(); if (failed.length) { console.error(`${failed.length} failed: ${failed.join("; ")}`); process.exit(1); }
