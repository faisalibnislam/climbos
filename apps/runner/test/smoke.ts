// The staging smoke test: signs in to staging, runs a quick check on a made-up PDF and writes three people from made-up customer notes.
// Run by hand, never by pnpm check. It uses real Claude on staging, about $1 a run. First:
//   scripts/staging.sh deploy, scripts/staging.sh prepare-smoke, fly scale count 1 -a climbos-runner-staging
// then: pnpm --filter @climbos/runner smoke   (reads .env.staging at the repository root)
// Prints a line every 15 seconds, stops after 15 minutes, and exits 1 naming the step that failed.
import { chromium, type BrowserContext, type Page } from "playwright";
import { totpAt } from "../../cloud/convex/lib.ts";

const env = process.env, MINUTE = 60_000;
const missing = ["STAGING_HOST", "STAGING_RUNNER_URL", "SMOKE_EMAIL", "SMOKE_PASSWORD", "SMOKE_TOTP"].filter((n) => !env[n]);
if (missing.length) { console.error(`.env.staging is missing ${missing.join(", ")}. Run scripts/staging.sh prepare-smoke first.`); process.exit(1); }
const address = (s: string) => (/^https?:\/\//.test(s) ? s : `https://${s}`).replace(/\/+$/, "");
const base = address(env.STAGING_HOST!), runner = address(env.STAGING_RUNNER_URL!), origin = new URL(base).origin;
// Never production: its website or its runner.
if (/^https?:\/\/(www\.)?climbos\.app$/.test(origin) || runner.includes("climbos-runner.fly.dev")) { console.error("That is production. The smoke test runs on staging only."); process.exit(1); }
/** Vercel's protection bypass for automation, when staging's Preview deployments are protected. Sent to the staging website only. */
const bypass: Record<string, string> = env.STAGING_BYPASS ? { "x-vercel-protection-bypass": env.STAGING_BYPASS, "x-vercel-set-bypass-cookie": "true" } : {};

const started = Date.now(), seconds = (from: number) => `${Math.round((Date.now() - from) / 1000)} s`;
let now = "starting", browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const stop = async (why: string): Promise<never> => { console.error(`Smoke test failed at “${now}”: ${why}`); await browser?.close().catch(() => {}); process.exit(1); };
const ticker = setInterval(() => console.log(`…   ${now} (${seconds(started)} in all)`), 15_000);
const limit = setTimeout(() => void stop("it took longer than 15 minutes"), 15 * MINUTE);
async function step(name: string, go: () => Promise<unknown>) {
  now = name;
  const at = Date.now();
  try { await go(); } catch (e) { await stop(e instanceof Error ? e.message.split("\n")[0]! : String(e)); }
  console.log(`ok  ${name} (${seconds(at)})`);
}
const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const answers = async (url: string, headers: Record<string, string> = {}) => (await fetch(url, { headers, signal: AbortSignal.timeout(20_000) }).catch(() => null))?.status ?? 0;

/** A PDF of the HTML, printed by Chromium. */
async function pdf(context: BrowserContext, html: string) {
  const p = await context.newPage();
  await p.setContent(`<!doctype html><html><head><meta charset=utf-8><style>body{font:15px/1.5 Georgia,serif;margin:48px}h1{font-size:28px}section{break-after:page}</style></head><body>${html}</body></html>`);
  const file = await p.pdf({ format: "A4", printBackground: true });
  await p.close();
  return file;
}
// Made up: no real business or person.
const NEWSLETTER = `
<section><h1>The Lantern Street Bakery: spring news</h1><p>Our rye starter turns eight this month. To celebrate, every Saturday in April we bake a seeded rye loaf with toasted sunflower and pumpkin seeds.</p><p>The early-bird table opens at 7:30. Pre-order by Thursday evening and your loaf waits for you at the counter.</p><p><b>New this season:</b> a rhubarb and almond tart, and a gluten-free oat bun we have tested for three months.</p></section>
<section><h1>Classes and opening hours</h1><p>Bread classes run on the first Sunday of each month, 10:00 to 13:00, for eight people. You take home two loaves and a jar of starter. The price is 45 euros, ingredients included.</p><p>Opening hours: Tuesday to Saturday, 7:30 to 16:00. Closed on Sunday and Monday, except class days.</p><p>Questions? Ask at the counter or call the shop.</p></section>`;
const NOTES = `
<h1>Customer reviews</h1>
<p>1. “The sourdough is lovely but I never know when it sells out. I came at noon twice and it was gone. A sign on the website would help.” Posted by a regular, March.</p>
<p>2. “Ordered a birthday cake online. The form asked for the date twice and I wasn’t sure the order went through until I called. Write to me at ann@example.com if you need details.”</p>
<p>3. “Great coffee, friendly staff. The prices went up a bit, which I understand, but the menu board is hard to read from the queue.”</p>`;

browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
if (Object.keys(bypass).length) await context.route(`${origin}/**`, (r) => r.continue({ headers: { ...r.request().headers(), ...bypass } }));
const page: Page = await context.newPage();
page.setDefaultTimeout(30_000);
page.on("pageerror", (e) => console.error(`page error: ${e.message}`));
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const iso = new Date().toISOString(), group = `Smoke people ${iso}`;
let newsletter: Buffer, notes: Buffer;

await step("staging answers", async () => {
  const site = await answers(`${base}/`, bypass);
  must(site === 200, `${base}/ answered ${site || "nothing"}${site === 401 ? ". Set STAGING_BYPASS, or turn off Vercel Authentication for Preview deployments" : ""}`);
  must((await answers(`${runner}/health`)) === 200, "Start the staging runner: fly scale count 1 -a climbos-runner-staging");
});

await step("signs in", async () => {
  await page.goto(`${base}/sign-in`);
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(env.SMOKE_EMAIL!);
  await page.getByLabel("Password", { exact: true }).last().fill(env.SMOKE_PASSWORD!);
  await button("Continue").click();
  const code = page.getByRole("textbox", { name: "Code from your authenticator app" });
  await code.waitFor();
  await code.fill(await totpAt(env.SMOKE_TOTP!, Math.floor(Date.now() / 30_000)));
  // A full code signs in by itself; the button is there for when it doesn't.
  await page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 5000 }).catch(async () => { await button("Sign in").click(); await page.waitForURL((u) => u.pathname.startsWith("/app")); });
});

await step("makes two PDFs", async () => {
  newsletter = await pdf(context, NEWSLETTER);
  notes = await pdf(context, NOTES);
  must(newsletter.length > 1000 && notes.length > 1000, "Chromium made an empty PDF");
});

await step("runs a quick check on the newsletter", async () => {
  await page.goto(`${base}/app`);
  await page.getByRole("radiogroup", { name: "Type of test" }).getByRole("radio", { name: /^Page/ }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(`Smoke test ${iso}`);
  await page.getByRole("group", { name: "Files", exact: true }).locator("input[type=file]").setInputFiles({ name: "Lantern Street newsletter.pdf", mimeType: "application/pdf", buffer: newsletter });
  await page.getByRole("textbox", { name: "Which website is this for?" }).fill("example.com");
  await page.getByRole("switch", { name: "Quick check" }).click();
  // Start waits for the upload to finish.
  await button("Start quick check").filter({ visible: true }).first().click({ timeout: 2 * MINUTE });
  await page.waitForURL(/\/app\/tests\//);
  await page.getByText("Want the full picture?").waitFor({ timeout: 10 * MINUTE });
  // A quick check has two tabs (reportTabs in apps/web/src/lib/test-types.ts). A full test adds Findings, Groups and Checks.
  for (const tab of ["Overview", "Readers"]) must(await button(tab).count(), `the report has no ${tab} tab`);
  await button("Readers").click();
  await page.getByRole("radio", { name: "Cards", exact: true }).click();
  let said = await page.locator("article dd").count();
  if (!said) { await page.getByRole("radio", { name: "Quotes", exact: true }).click(); said = await page.getByText(/· afterwards$/).count(); }
  must(said > 0, "no reader has answers");
});

await step("writes three people from the customer notes", async () => {
  await page.goto(`${base}/app/visitors`);
  await button("Create people").first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("switch", { name: "From your customers" }).click();
  await sheet.getByRole("group", { name: "Files of customer notes" }).locator("input[type=file]").setInputFiles({ name: "Customer reviews.pdf", mimeType: "application/pdf", buffer: notes });
  await sheet.getByRole("radio", { name: /^Make a new group/ }).click();
  await sheet.getByRole("textbox", { name: "New group name" }).fill(group);
  await sheet.getByRole("combobox", { name: /^Number of (visitors|people)$/ }).click();
  await page.getByRole("option", { name: "Custom…" }).click();
  const custom = sheet.getByRole("textbox", { name: /^Custom number of/ });
  await custom.fill("3");
  await custom.blur(); // Enter would send the form before the number is kept
  await sheet.getByRole("button", { name: "Create 3 people", exact: true }).click({ timeout: 2 * MINUTE });
  await sheet.waitFor({ state: "hidden", timeout: 3 * MINUTE });
  await page.getByText(`3 people in ${group}`).waitFor();
  const about = await page.getByRole("region", { name: "This group" }).innerText();
  must(!about.includes("@"), "the group’s “based on” line has an email address in it");
  must(!(await page.getByText("ann@example.com").count()), "an email address from the notes is on the page");
});

await step("deletes that group", async () => {
  await button("Delete group…").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText(`in ${group}`).waitFor({ state: "detached" });
});

clearInterval(ticker);
clearTimeout(limit);
await browser.close();
console.log(`Took ${seconds(started)}.`);
console.log("Smoke test passed");
