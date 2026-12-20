// Walks the customer parts of the web app in WebKit, against the local stack and a local Twenty. Nothing leaves this computer.
// Needs what test/everything.ts needs and test/products.ts running, plus ALLOW_LOCAL_CRM=yes in the local Convex and CRM_URL and CRM_KEY:
//   STAFF_EMAIL=… STAFF_KEY=… CRM_URL=http://localhost:3020 CRM_KEY=… STATE=<file to keep the sign-in> SHOTS=<folder> node --import tsx test/platform.ts http://localhost:3107
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { webkit, type Page } from "playwright";

const base = process.argv[2] ?? "http://localhost:3107", only = process.env.ONLY ? new RegExp(process.env.ONLY) : null, shots = process.env.SHOTS, state = process.env.STATE, run = Date.now().toString(36);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const engine = await webkit.launch(), context = await engine.newContext({ viewport: { width: 1440, height: 900 }, storageState: state && existsSync(state) ? state : undefined }), p = await context.newPage();
p.setDefaultTimeout(20_000); p.on("pageerror", (e) => { if (/access control checks/.test(e.message)) return; console.error(`page error: ${e.message}`); process.exitCode = 1; });
p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) console.error(`console: ${m.text().slice(0, 400)}`); });
const button = (name: string | RegExp, at: Page | ReturnType<Page["locator"]> = p) => at.getByRole("button", { name, exact: typeof name === "string" }), box = (name: string, at: Page | ReturnType<Page["locator"]> = p) => at.getByRole("textbox", { name, exact: true });
const shot = async (name: string) => { const [tall, wide] = await p.evaluate(() => { const d = document.documentElement; return [d.scrollHeight - d.clientHeight, d.scrollWidth - d.clientWidth] as const; }); must(tall <= 1 && wide <= 1, `${name}: the page itself scrolls by ${wide} × ${tall}`); if (shots) { await wait(500); await p.screenshot({ path: `${shots}/${name}.png` }); } };
const step = async (what: string, go: () => Promise<unknown>) => { if (only && !only.test(what)) return; const at = Date.now(); try { await go(); } catch (e) { if (shots) await p.screenshot({ path: `${shots}/failed.png` }); throw new Error(`${what}: ${e instanceof Error ? e.message : e}`, { cause: e }); } console.log(`ok  ${what} (${((Date.now() - at) / 1000).toFixed(1)} s)`); };
/** Asks the server as the signed-in browser does. */
const rpc = async <T,>(fn: string, args: object) => { const r = await p.evaluate(async ([f, a]) => await (await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn: f, args: a }) })).json(), [fn, args] as const) as { value?: T; error?: { message: string } }; if (r.error) throw new Error(`${fn}: ${r.error.message}`); return r.value as T; };
const totp = (key: string) => { const bits = [...key.replace(/\s/g, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), at = Buffer.alloc(8); at.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000))); const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(at).digest(), o = h[19]! & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"); };

await p.goto(`${base}/app`);
if (p.url().includes("sign-in")) {
  await p.goto(`${base}/sign-in`); await box("Email").fill(process.env.STAFF_EMAIL!); await p.getByLabel("Password", { exact: true }).last().fill("three plain copper spoons"); await button("Continue").click();
  if (await p.getByText("don’t match").waitFor({ timeout: 4000 }).then(() => true, () => false)) {
    await p.goto(`${base}/sign-in?new=1`); await button("I was invited. Set my password").click(); await box("Email").fill(process.env.STAFF_EMAIL!); await button("Email me a code").click(); const code = box("Code from your email"); await code.waitFor();
    const rows = execFileSync("npx", ["convex", "data", "outbox", "--order", "desc", "--limit", "8", "--format", "jsonl"], { cwd: fileURLToPath(new URL("../../cloud", import.meta.url)), env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { to: string; subject: string });
    await code.fill(rows.find((r) => r.to === process.env.STAFF_EMAIL && /^\d{6}/.test(r.subject))!.subject.slice(0, 6)); await p.getByLabel("New password").last().fill("three plain copper spoons"); await button("Set password and continue").click();
  }
  await box("Code from your authenticator app").fill(totp(process.env.STAFF_KEY!)); await p.waitForURL(/\/app/); if (state) await context.storageState({ path: state });
}
type Me = { team: string; teams: { id: string; name: string }[] };
if (process.env.TEAM) await rpc("auth.chooseTeam", { team: process.env.TEAM });
const team = (await rpc<Me>("auth.me", {})).team;
/** One team's only: climbOS refuses a domain that another team has. */ const mailFrom = `mail-${team.slice(-6)}.walk.test`;
if (!(await rpc("crmLink.status", { team }))) await rpc("crmLink.connect", { team, url: process.env.CRM_URL, key: process.env.CRM_KEY });

const last = `Walker${run}`, firm = `Walk Co ${run}`;
await step("people: adds one and finds it", async () => {
  await p.goto(`${base}/app/people`); await p.getByRole("heading", { name: "People", exact: true }).waitFor(); await button("New person").first().click();
  const s = p.getByRole("dialog"); await box("First name", s).fill("Ann"); await box("Last name", s).fill(last); await box("Email", s).fill(`ann-${run}@walk.test`); await button("Add person", s).click(); await p.getByText(`Added Ann ${last}.`).waitFor();
  await p.getByRole("searchbox", { name: /Find people/ }).or(p.getByPlaceholder("Find people")).first().fill(last); await p.getByRole("gridcell", { name: new RegExp(last) }).first().waitFor(); await shot("crm-people");
});
await step("people: opens the panel, writes a note and changes a field", async () => {
  await p.goto(`${base}/app/people`); await p.getByPlaceholder("Find people").fill(last); await p.getByText(`Ann ${last}`).first().click(); const s = p.getByRole("dialog"); await s.getByRole("heading", { name: `Ann ${last}`, level: 1 }).waitFor();
  await box("Note", s).fill("Asked for a quote for 3 sites."); await button("Save note", s).click(); await s.getByText(/added a note|Asked for a quote/).first().waitFor(); await shot("crm-person-panel");
});
await step("a person’s page", async () => {
  const [i] = (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: last } })).items; await p.goto(`${base}/app/people/${i!.id}`); await p.getByRole("heading", { name: `Ann ${last}` }).waitFor(); await p.getByText("Hasn’t agreed to marketing email.").waitFor(); await wait(1500); await shot("crm-person");
});
await step("companies and deals", async () => {
  await p.goto(`${base}/app/companies`); await button("New company").first().click(); let s = p.getByRole("dialog"); await box("Name", s).fill(firm); await box("Website", s).fill(`walk-${run}.test`); await button("Add company", s).click(); await p.getByText(`Added ${firm}.`).waitFor(); await shot("crm-companies");
  await p.goto(`${base}/app/deals`); await button("New deal").first().click(); s = p.getByRole("dialog"); await box("Name", s).fill(`Website care ${run}`); await button("Add deal", s).click(); await p.getByText(`Added Website care ${run}.`).waitFor(); await p.getByText(`Website care ${run}`).first().waitFor(); await wait(800); await shot("crm-deals");
});
await step("tasks: adds one and ticks it", async () => {
  await p.goto(`${base}/app/tasks`); await box("Add a task").fill(`Call Ann ${run}`); await button("Add").click(); await p.getByText(`Call Ann ${run}`).first().waitFor(); await shot("crm-tasks"); await button(`Mark Call Ann ${run} as done`).click(); await p.getByText("Done.", { exact: true }).waitFor();
});
await step("import: matches, adds, updates and undoes", async () => {
  await p.goto(`${base}/app/import`); await box("Paste rows").fill(`Full Name,E-mail,Org,Fav colour\nAnn ${last},ann-${run}@walk.test,Walk,red\nBo Chen,bo-${run}@north.test,North,blue\nBo Again,bo-${run}@north.test,North,blue\nNobody,not-an-address,,`); await button("Use these rows").click(); await p.getByText("4 rows, 4 columns").waitFor(); await button("Continue").click();
  await p.getByText("3 of 4 matched").waitFor(); await shot("import-match"); await button("Continue").click(); await p.getByText("What should happen to them?").or(p.getByText(/already in climbOS/)).first().waitFor(); await shot("import-here"); await button("Continue").click(); await p.getByText("Left out", { exact: true }).waitFor(); await wait(800); await shot("import-check");
  await button(/^Import \d/).click(); await p.getByText(/person added|people added/).waitFor(); await wait(500); await shot("import-done");
  await button("Add them to a segment…").click(); const into = p.getByRole("dialog"); await into.getByText("Add 2 people to a segment").waitFor(); await into.getByText("These people stay in it").waitFor(); if (!(await box("Name of the segment", into).isVisible())) { await into.getByRole("combobox").click(); await p.getByRole("option", { name: /New segment/ }).click(); } await box("Name of the segment", into).fill(`Imported ${run}`); await shot("import-segment"); await button("Add", into).click(); await p.getByText(`Added 2 people to Imported ${run}.`).waitFor();
  await button("Undo this import…").click(); await button("Undo import").click(); await p.getByText(/^Undone\./).waitFor(); await p.goto(`${base}/app/import?earlier=1`); await p.getByText("Undone", { exact: true }).first().waitFor(); await shot("import-earlier");
});
await step("merge: joins two people", async () => {
  const twin = await rpc<{ id: string }[]>("crm.create", { team, kind: "person", list: [{ id: crypto.randomUUID(), values: { firstName: "Annie", lastName: last, jobTitle: "Head of Growth" } }] }), [i] = (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: `ann-${run}` } })).items;
  await p.goto(`${base}/app/duplicates?kind=person&ids=${i!.id},${twin[0]!.id}`); await button(/^Merge into/).waitFor(); await shot("merge"); await button(/^Merge into/).click(); await button("Merge").click(); await p.getByText(/^Merged into/).waitFor(); await p.waitForURL(/\/app\/people\/[\w-]+$/); await p.getByText("Head of Growth").first().waitFor();
  await p.goto(`${base}/app/duplicates?kind=company`); await button("Look again").waitFor({ timeout: 60_000 }); await wait(1500); await shot("duplicates");
});
await step("bin: deletes a person and puts them back", async () => {
  const [i] = (await rpc<{ items: { id: string; title: string }[] }>("crm.list", { team, kind: "person", query: { search: `ann-${run}` } })).items; await rpc("crm.remove", { team, kind: "person", ids: [i!.id] });
  await p.goto(`${base}/app/bin?kind=person`); await p.getByRole("checkbox", { name: `Select ${i!.title}` }).click(); await shot("bin"); await button("Put back").click(); await p.getByText("Put back 1 person.").waitFor();
});
await step("search: finds a person, jumps with keys", async () => {
  await p.goto(`${base}/app/tasks`); await box("Add a task").waitFor(); await p.keyboard.press("Meta+k"); const s = p.getByRole("combobox", { name: "Search" }); await s.fill(last); await p.getByRole("option", { name: new RegExp(`Ann ${last}`) }).waitFor(); await shot("search"); await p.keyboard.press("Enter"); await p.waitForURL(/people\/[\w-]+/);
  await p.keyboard.press("g"); await p.keyboard.press("d"); await p.waitForURL(/app\/deals/); await p.keyboard.press("?"); await p.getByRole("dialog", { name: "Keys" }).waitFor(); await shot("keys");
});
await step("connections: connects the made-up products", async () => {
  const on = (await rpc<{ product: string; link: object | null }[]>("partners.status", { team })).filter((x) => x.link).map((x) => x.product);
  for (const product of ["meetrao", "influaincer", "involets"]) if (!on.includes(product)) await rpc("partners.connect", { team, product, url: "http://127.0.0.1:4173", key: "made-up-key-for-tests" });
  if (on.includes("livoform")) await rpc("partners.disconnect", { team, product: "livoform" });
  await p.goto(`${base}/app/forms`); await p.getByText("Connect Livoform and choose the forms that matter.").waitFor(); await shot("forms-off"); await button("Connect").click();
  const s = p.getByRole("dialog"); await s.getByLabel("API key").last().fill("made-up-key-for-tests"); await button("It runs at another address", s).click(); await s.getByLabel("Address").last().fill("http://127.0.0.1:4173"); await button("Connect", s).click(); await p.getByText(/is connected/).first().waitFor();
  await p.goto(`${base}/app/settings/connections`); await p.getByText("Customer list").first().waitFor(); await p.getByText("Involets", { exact: true }).waitFor(); await shot("connections");
});
await step("forms: follows one, matches its fields and reads an answer", async () => {
  await p.goto(`${base}/app/forms`); const sw = p.getByRole("switch", { name: "Follow Book a demo" }); await sw.waitFor(); if ((await sw.getAttribute("aria-checked")) !== "true") { await sw.click(); } else await p.getByRole("link", { name: "Book a demo" }).click();
  await p.waitForURL(/app\/forms\/f_demo/); await p.goto(`${base}/app/forms/f_demo?tab=fields`); await p.getByText("May we email you about new features?").first().waitFor(); const agree = p.getByRole("combobox", { name: /May we email/ }).or(p.getByRole("button", { name: /May we email/ })).first();
  if (await p.getByText("Which answer means yes?").count() === 0) { await agree.click(); await p.getByRole("option", { name: "Says they agree to get email" }).click(); await p.getByRole("checkbox", { name: "Yes" }).click(); }
  await shot("form-fields"); if (await button("Save the fields").isEnabled()) { await button("Save the fields").click(); await p.getByText("New answers go straight to your customers.").waitFor(); }
  await p.goto(`${base}/app/forms/f_demo`); await button("Mara Field").waitFor({ timeout: 60_000 }); await shot("form-answers"); await button("Mara Field").click(); await p.getByRole("link", { name: /Open Mara Field/ }).waitFor({ timeout: 60_000 }); await shot("form-answer");
});
await step("meetings: shows what is booked", async () => { await p.goto(`${base}/app/meetings`); await p.getByRole("button", { name: /Mara Field/ }).first().click({ timeout: 60_000 }); await p.getByText("Our new website").waitFor(); await shot("meetings"); await p.goto(`${base}/app/meetings?tab=types`); await p.getByText("Workshop").waitFor(); await shot("meeting-types"); });
await step("social: planned and published", async () => { await p.goto(`${base}/app/social`); await p.getByText(/50 simulated visitors/).first().waitFor({ timeout: 60_000 }); await shot("social"); await p.goto(`${base}/app/social?tab=published`); await p.getByText(/calmer checkout/).first().waitFor(); await shot("social-published"); });
await step("invoices: makes one and sends it", async () => {
  await p.goto(`${base}/app/invoices`); await button("New invoice").first().click(); const s = p.getByRole("dialog"); await s.getByRole("combobox", { name: "Send to" }).or(s.getByRole("button", { name: "Send to" })).first().click(); await p.keyboard.type(last); await p.getByRole("option", { name: new RegExp(`Ann ${last}`) }).click();
  await s.getByLabel("What it’s for").last().fill("Website care, December"); await s.getByLabel("Price each").last().fill("1,250.50"); await s.getByText("$1,250.50").waitFor(); await shot("invoice-new"); await button("Review and send…", s).click(); await button("Send invoice for $1,250.50").waitFor(); await shot("invoice-send"); await button("Send invoice for $1,250.50").click(); await p.getByText(/Invoice 2026-0\d+ sent to/).waitFor(); await p.getByRole("button", { name: /2026-0/ }).first().waitFor(); await shot("invoices");
});
await step("people: goes into a segment", async () => {
  await p.goto(`${base}/app/people`); await p.getByRole("row").nth(1).waitFor(); await wait(800); await p.getByRole("row").nth(1).getByRole("checkbox").click(); await button("Add to segment").click(); await p.getByRole("dialog").waitFor(); await wait(800); const named = box("Name of the segment");
  if (!(await named.isVisible())) { await p.getByRole("dialog").getByRole("combobox").click(); await p.getByRole("option", { name: "New segment…" }).click(); } await named.fill(`Hand picked ${run}`); await shot("to-segment"); await p.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click(); await p.getByText(`to Hand picked ${run}`).waitFor();
});
await step("home: shows what is new and what is left to set up", async () => {
  await p.goto(`${base}/app`); await p.getByRole("heading", { name: "Home" }).waitFor(); await p.getByText("This week").waitFor(); /* "Finish setting up" goes once everything is */ await wait(1500); await shot("home");
  await button("New").first().click(); await p.getByRole("menuitem", { name: "Person" }).waitFor(); await p.keyboard.press("Escape");
});
await step("visits: adds a website and shows its script", async () => {
  await p.goto(`${base}/app/visits`); await p.getByRole("heading", { name: "Visits", exact: true }).waitFor(); await wait(1500);
  if (await box("Website address").isVisible()) { await shot("visits-setup"); await box("Website address").fill("localtest.me"); await button("Add").click(); }
  await button("Set up").waitFor(); await wait(1500); await shot("visits"); await button("Set up").click(); await p.getByText("Put this on every page").waitFor(); await wait(400); await shot("visits-script"); await button("Close").last().click();
});
await step("visits: a real browser agrees and is counted", async () => {
  const t = team, site = (await rpc<{ sites: { id: string; script: string }[] }>("traffic.sites", { team: t })).sites[0]!, before = (await rpc<{ visits: { n: number } }>("traffic.summary", { team: t, site: site.id })).visits.n;
  const other = await engine.newContext(); await other.addInitScript({ content: `Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false })` }); const v = await other.newPage(), sent: number[] = []; v.on("response", (r) => { if (r.url().includes("/api/visit")) sent.push(r.status()); });
  const src = /src="([^"]+)"/.exec(site.script)![1]!, key = src.slice(src.indexOf("/v/")); await v.goto("http://localtest.me:4170/"); await v.addScriptTag({ url: `${base}${key}` }); await wait(1500); if (shots) await v.screenshot({ path: `${shots}/visits-banner.png` });
  await v.mouse.move(200, 200); await v.mouse.wheel(0, 300); must(!sent.length, "counted before they agreed"); await v.evaluate(() => (window as never as { climbos: { agree(): void } }).climbos.agree()); await wait(3000); await v.goto("about:blank"); await wait(2500); must(sent.some((x) => x < 300), `nothing arrived: ${sent.join(" ")}`); await other.close();
  // Visits are added up in batches, about a minute later.
  let after = before; for (let i = 0; i < 30 && after <= before; i++) { await wait(5000); after = (await rpc<{ visits: { n: number } }>("traffic.summary", { team: t, site: site.id })).visits.n; } must(after > before, `${before} visits became ${after}`); await p.goto(`${base}/app/visits`); await p.getByText("Pages people saw").waitFor(); await wait(1500); await shot("visits-counted");
});
await step("reports: every tab adds up", async () => {
  for (const tab of ["overview", "marketing", "sales", "website"]) { await p.goto(`${base}/app/reports?tab=${tab}`); await p.getByRole("heading", { name: "Reports" }).waitFor(); await wait(3500); await shot(`report-${tab}`); }
});
await step("settings: adds a field and removes it", async () => {
  await p.goto(`${base}/app/settings/fields`); await button("New field").click(); const s = p.getByRole("dialog"), name = `Plan ${run}`; await s.getByLabel("Name").last().fill(name); await s.getByRole("combobox", { name: "Type" }).click(); await p.getByRole("option", { name: "One choice" }).click(); await s.getByLabel("Choice 1").last().fill("Small"); await shot("field-new"); await button("Add field", s).click(); await p.getByText(`Added the field ${name}.`).waitFor({ timeout: 40_000 }); await shot("fields");
  await button(`More for ${name}`).click(); await p.getByRole("menuitem", { name: "Delete…" }).click(); await button("Delete field").click(); await p.getByText(`Deleted the field ${name}.`).waitFor({ timeout: 40_000 });
});
await step("phone width and dark", async () => {
  await p.setViewportSize({ width: 375, height: 812 }); for (const [path, name] of [["people", "phone-people"], ["deals", "phone-deals"], ["tasks", "phone-tasks"], ["import", "phone-import"]] as const) { await p.goto(`${base}/app/${path}`); await wait(2000); await shot(name); }
  await p.setViewportSize({ width: 1440, height: 900 }); await p.emulateMedia({ colorScheme: "dark" }); for (const path of ["people", "deals"]) { await p.goto(`${base}/app/${path}`); await wait(2000); await shot(`dark-${path}`); } await p.emulateMedia({ colorScheme: "light" });
});

// Email. The mail service is test/letters.ts, so nothing is sent for real.
type Sent = { to: string[]; subject: string; html: string; text: string; headers?: Record<string, string> };
const letters = async () => (await (await fetch("http://127.0.0.1:4174/sent")).json()) as Sent[], group = `Walkers ${run}`, subject = `Our new pots ${run}`;
await step("sending: adds a domain and an address", async () => {
  await p.goto(`${base}/app/settings/sending`); await p.getByText("Your sending domain").or(p.getByText("Email can go out from this domain.")).or(button("Look again")).first().waitFor();
  if (await box("Domain").isVisible()) { await box("Domain").fill(`${mailFrom}`); await button("Add domain").click(); await p.getByText("Not found yet").first().waitFor(); await shot("sending-records"); }
  if (await p.getByText("Not found yet").first().isVisible()) { await button("Look again").click(); await p.getByText("Email can go out from this domain.").waitFor(); }
  const mine = box("Name 1"); await mine.waitFor(); if (!(await mine.inputValue())) { await mine.fill("Walk Pots"); await box("Address 1").fill(`hello@${mailFrom}`); await p.getByText("Saved", { exact: true }).waitFor(); } await shot("sending");
});
await step("consent: the postal address and the topics", async () => {
  await p.goto(`${base}/app/settings/consent`); await p.getByText("Stop list").first().waitFor(); await rpc("consent.save", { team, postal: "Walk Pots, 1 Garden Lane, Springfield" }); await p.reload(); await p.getByText("Stop list").first().waitFor(); await wait(800); await shot("consent");
});
await step("segments: makes one by rules and one by hand", async () => {
  for (const [first, email] of [["Cora", `cora-${run}@walk.test`], ["Dan", `dan-bounce-${run}@walk.test`], ["Eve", `eve-${run}@walk.test`]] as const) await rpc("crm.create", { team, kind: "person", list: [{ values: { firstName: first, lastName: group, emails: [email] } }] });
  await rpc("consent.set", { team, emails: [`cora-${run}@walk.test`, `dan-bounce-${run}@walk.test`], state: "agreed", source: "Walkthrough" });
  await p.goto(`${base}/app/segments`); await button("New segment").first().click(); const s = p.getByRole("dialog"); await box("Name", s).fill(`Forms ${run}`); await button("Filled in a form", s).click(); await shot("segment-new"); await button("Make segment", s).click(); await p.waitForURL(/\/segments\/.+/); await p.getByRole("heading", { name: `Forms ${run}` }).waitFor(); await wait(2500); await shot("segment-live");
  const who = (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: group } })).items.map((x) => x.id); must(who.length === 3, `${who.length} people for the segment`); const made = await rpc<{ id: string }>("segments.create", { team, name: group, kind: "fixed", people: who });
  await p.goto(`${base}/app/segments/${made.id}`); await p.getByRole("gridcell", { name: /Cora/ }).first().waitFor(); await shot("segment-hand"); await p.goto(`${base}/app/segments`); await p.getByText(group).first().waitFor(); await wait(1000); await shot("segments");
});
let campaign = "";
await step("campaigns: writes one", async () => {
  await p.goto(`${base}/app/campaigns`); await button("New campaign").first().click(); await p.waitForURL(/\/campaigns\/.+/); campaign = p.url().split("/").pop()!; await p.getByRole("combobox", { name: "Segment" }).click(); await p.getByRole("option", { name: new RegExp(group) }).click(); await p.getByText("2 of 3 can be emailed").first().waitFor(); await shot("campaign-to");
  await p.getByText(`hello@${mailFrom}`).first().waitFor(); await button("Write it").click(); await p.getByRole("textbox", { name: "Subject" }).click(); await p.keyboard.type(subject); await button("Done").first().click();
  await wait(800); if (!(await p.getByRole("radio", { name: /As soon as it is approved/ }).isVisible())) await button("Choose").last().click(); await p.getByRole("radio", { name: /As soon as it is approved/ }).click(); await wait(1500); await shot("campaign-rows");
  await button("Write the email").click(); await p.waitForURL(/\/edit$/); await p.getByRole("button", { name: /Announcement/ }).first().waitFor(); await shot("email-start"); await p.getByRole("button", { name: /Announcement/ }).first().click(); await wait(2000); await shot("email-editor");
});
await step("campaigns: gives its button a link, reviews and sends", async () => {
  await p.getByText("Read more").first().click(); await box("Goes to").fill("https://pots.walk.test/new"); await p.getByText("Saved", { exact: true }).waitFor(); await wait(1200); await shot("email-button"); await p.getByRole("radio", { name: "Phone" }).or(button("Phone")).first().click(); await wait(1200); await shot("email-phone"); await button("Done").click(); await p.waitForURL(/\/campaigns\/[^/]+$/); await wait(800); await shot("campaign-ready");
  await button("Review and send").click(); await p.waitForURL(/\/review$/); await p.getByText("Get this email").waitFor(); await wait(1500); await shot("campaign-review"); await button("Approve…").click(); await wait(500); await shot("campaign-approve"); await p.getByRole("dialog").getByRole("button", { name: "Send to 2 people" }).click();
  await p.waitForURL(/\/campaigns\/[^/]+$/); await p.getByText(/Sending to 2 people in/).first().waitFor(); await shot("campaign-counting");
  for (let i = 0; i < 40 && (await letters()).filter((l) => l.subject === subject).length < 2; i++) await wait(2000); const mine = (await letters()).filter((l) => l.subject === subject); must(mine.length === 2, `${mine.length} emails went out`); must(!mine.some((l) => l.to[0]!.startsWith("eve")), "Eve never agreed and got one"); must(mine[0]!.headers?.["List-Unsubscribe"], "no one-click unsubscribe");
  await wait(7000); const cora = mine.find((l) => l.to[0]!.startsWith("cora"))!, link = /https?:\/\/[^"\s]+\/c\/[\w.-]+/.exec(cora.html)![0]; const r = await fetch(link, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15" } }); must(r.headers.get("location")?.startsWith("https://pots.walk.test/new"), `the link leads to ${r.headers.get("location")}`);
  await wait(14_000); await p.reload(); await p.getByText("Clicked").first().waitFor(); await wait(1500); await shot("campaign-results"); const c = await rpc<{ counts: Record<string, number> }>("campaigns.results", { team, id: campaign }); must(c.counts.clicked === 1 && c.counts.bounced === 1 && c.counts.sent === 2, JSON.stringify(c.counts));
});
await step("campaigns: two windows write the same email", async () => {
  const made = await rpc<{ id: string }>("campaigns.create", { team, name: `Two windows ${run}` }), at = `${base}/app/campaigns/${typeof made === "string" ? made : made.id}/edit`, title = "The one thing you want to say", other = await context.newPage(); other.setDefaultTimeout(20_000);
  const write = async (w: Page, from: string, to: string) => { const x = w.locator("[contenteditable=true],textarea,input").filter({ hasText: from }).first(); await w.getByText(from).first().click(); if (await x.count()) await x.click(); await w.keyboard.press("Meta+a"); await w.keyboard.type(to); };
  await p.goto(at); await p.getByRole("button", { name: /Announcement/ }).first().click(); await p.getByText("Saved", { exact: true }).waitFor(); await wait(1500);
  await other.goto(at); await other.getByText(title).first().waitFor(); await wait(800);
  await write(p, title, "From the first window"); await wait(800); await p.getByText("Saved", { exact: true }).waitFor(); await wait(1200);
  await write(other, title, "From the second window"); await other.getByText("Someone else changed this email while you were writing.").waitFor(); if (shots) await other.screenshot({ path: `${shots}/email-clash.png` }); await button("Keep mine", other).click(); await other.getByText("Saved", { exact: true }).waitFor(); await wait(1200);
  await write(p, "From the first window", "Late again"); await p.getByText("Someone else changed this email while you were writing.").waitFor(); await button("Open their version").click(); await p.getByText("From the second window").first().waitFor(); must(!(await p.getByText("Late again").count()), "the late words stayed"); await other.close();
});
await step("campaigns: someone stops their emails", async () => {
  const cora = (await letters()).find((l) => l.subject === subject && l.to[0]!.startsWith("cora"))!, link = /https?:\/\/[^"\s]+\/u\/[\w.-]+/.exec(cora.html)![0], v = await context.newPage(); v.setDefaultTimeout(15_000); await v.goto(link); await wait(500); if (shots) await v.screenshot({ path: `${shots}/stop-ask.png` });
  await v.getByRole("button", { name: /Unsubscribe|Stop/ }).first().click(); await wait(1500); if (shots) await v.screenshot({ path: `${shots}/stop-done.png` }); await v.close();
  const [i] = (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: `Cora ${group}` } })).items; await p.goto(`${base}/app/people/${i!.id}`); await p.getByText(/^Stopped on/).waitFor(); await shot("person-stopped");
});
await step("automations: welcomes whoever joins a segment", async () => {
  const name = `Joiners ${run}`, email = `flo-${run}@walk.test`, made = await rpc<{ id: string }>("segments.create", { team, name, kind: "fixed", people: [] }); await rpc("crm.create", { team, kind: "person", list: [{ values: { firstName: "Flo", lastName: `Joins ${run}`, emails: [email] } }] }); await rpc("consent.set", { team, emails: [email], state: "agreed", source: "Walkthrough" });
  await p.goto(`${base}/app/automations/recipes`); await p.getByText("Welcome new subscribers").waitFor(); await shot("recipes"); await p.getByRole("listitem").filter({ hasText: "Welcome new subscribers" }).getByRole("button").click(); const s = p.getByRole("dialog"); await s.getByRole("combobox").click(); await p.getByRole("option", { name: new RegExp(name) }).click(); await shot("recipe"); await button("Make a draft", s).click();
  await p.waitForURL(/\/automations\/(?!recipes)[^/?]+/); const id = p.url().split("/").pop()!.split("?")[0]!; await p.getByText("Draft").first().waitFor(); await wait(1500); await shot("automation"); await p.getByText(/Welcome/).nth(1).click(); await wait(800); await shot("automation-step");
  await button("Test run").click(); const pick = p.getByRole("combobox", { name: "Try it as" }); await pick.click(); await p.keyboard.type(`Joins ${run}`); await p.getByRole("option", { name: new RegExp(`Joins ${run}`) }).first().click(); await button("Run the test").click(); await p.getByText(/2 emails would go out/).waitFor(); await wait(500); await shot("automation-test");
  await p.getByRole("button", { name: /^Turn on/ }).click(); await wait(1500); await shot("automation-on"); await p.getByRole("dialog").getByRole("button", { name: "Turn on", exact: true }).click(); await p.getByText("This automation is on. Pause it to change it.").waitFor();
  const [flo] = (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: `Joins ${run}` } })).items; await rpc("segments.addPeople", { team, id: made.id, people: [flo!.id] });
  for (let i = 0; i < 60 && !(await letters()).some((l) => l.to[0] === email); i++) await wait(2000); const got = (await letters()).find((l) => l.to[0] === email); must(got, "the welcome never came"); must(/Hi Flo/.test(got!.html), "it doesn’t say her name");
  await p.goto(`${base}/app/automations/${id}?tab=runs`); await p.getByText(/Flo/).first().waitFor(); await wait(800); await shot("automation-runs"); await p.getByText(/Flo/).first().click(); await wait(1200); await shot("automation-run"); await p.goto(`${base}/app/automations`); await p.getByText("Welcome new subscribers").first().waitFor(); await wait(800); await shot("automations");
  await p.goto(`${base}/app/people/${flo!.id}`); await p.getByRole("heading", { name: new RegExp(`Joins ${run}`) }).waitFor(); await button("More").first().click(); await p.getByRole("menuitem", { name: "They replied" }).click(); await p.getByText("Replied to an email").first().waitFor(); await wait(800); await shot("person-replied");
  await p.goto(`${base}/app/automations/${id}?tab=runs`); await p.getByText(/They replied/).first().waitFor();
});
await step("automations: two windows change the same one", async () => {
  const { id } = await rpc<{ id: string }>("automations.create", { team, name: `Two windows ${run}`, graph: { trigger: { kind: "happening", what: "form.filled", details: [] }, first: "a", again: null, steps: [{ id: "a", kind: "task", title: "Call them", days: 1, for: "owner", next: null }], stops: {}, cap: { emails: 3, days: 7 }, perDay: 500, zone: "UTC" } }), other = await context.newPage(); other.setDefaultTimeout(20_000);
  const write = async (w: Page, to: string) => { const x = w.getByRole("textbox", { name: /^(What to do|Title|Task)$/ }).first(); if (!(await x.isVisible())) await w.getByText(/Make a task/).first().click(); await x.fill(to); };
  for (const w of [p, other]) { await w.goto(`${base}/app/automations/${id}`); await w.getByText(/Make a task/).first().waitFor(); } await wait(1000);
  await write(p, "First window"); await wait(800); await p.getByText("Saved", { exact: true }).first().waitFor(); await wait(1200);
  await write(other, "Second window"); await other.getByText("Someone else changed this automation while you did.").waitFor(); if (shots) await other.screenshot({ path: `${shots}/automation-clash.png` }); await button("Show theirs", other).click(); await other.getByText(/First window/).first().waitFor(); await other.close();
});
await step("growth: ideas for everything, and a draft from one", async () => {
  await p.goto(`${base}/app/growth`); await p.getByRole("heading", { name: "Growth" }).waitFor(); await wait(1500); await shot("growth-before"); const ask = p.getByRole("button", { name: /(ideas|suggest)/i }).first(); await ask.click(); await wait(800); const yes = p.getByRole("dialog").getByRole("button").last(); if (await yes.isVisible()) { await shot("growth-ask"); await yes.click(); }
  await p.getByText("Tell your newest segment what is new").first().waitFor({ timeout: 60_000 }); must(!(await p.getByText("It has a step that does not exist.").count()), "a broken idea was kept"); await wait(800); await shot("growth");
  await button("Make the draft").first().click(); await p.waitForURL(/\/(campaigns|automations)\/.+/); await wait(1500); await shot("growth-made");
});
await step("assistant: adds someone, and asks before it removes them", async () => {
  const email = `gus-${run}@walk.test`, find = async () => (await rpc<{ items: { id: string }[] }>("crm.list", { team, kind: "person", query: { search: email } })).items, talk = p.getByRole("dialog", { name: "Assistant" });
  await p.goto(`${base}/app/people`); await p.getByRole("heading", { name: "People" }).waitFor(); await p.keyboard.press("Meta+j"); await talk.waitFor(); await wait(500); await shot("assistant"); await talk.getByRole("textbox").fill(`Add Gus ${email}`); await p.keyboard.press("Enter"); await talk.getByText(/Done\./).waitFor({ timeout: 40_000 }); const [gus] = await find(); must(gus, "nobody was added"); await p.getByRole("gridcell", { name: new RegExp(email) }).first().waitFor(); await shot("assistant-added");
  await talk.getByRole("textbox").fill(`Remove ${gus!.id}`); await p.keyboard.press("Enter"); await talk.getByRole("button", { name: "Move to bin" }).waitFor({ timeout: 40_000 }); must((await find()).length === 1, "removed before the yes"); await shot("assistant-asks"); await talk.getByRole("button", { name: "Move to bin" }).click(); await wait(6000); must(!(await find()).length, "still there after the yes"); await shot("assistant-done");
});
await step("phone: every screen fits and nothing fails to load", async () => {
  const me = await rpc<Me>("auth.me", {}); let team = me.team; // the one with the most to look at, also when another walkthrough made new ones
  for (const t of me.teams) { const c = await rpc<object[] | { items: object[] }>("campaigns.list", { team: t.id }); if ((Array.isArray(c) ? c : c.items).length) { team = t.id; await rpc("auth.chooseTeam", { team }); break; } }
  const first = async (fn: string, args: object = {}) => { const r = await rpc<{ id: string }[] | { items: { id: string }[] }>(fn, { team, ...args }); return (Array.isArray(r) ? r : r.items)[0]?.id; }, some = async (fn: string, args?: object) => (await first(fn, args).catch(() => undefined)) ?? "";
  const person = await some("crm.list", { kind: "person", query: {} }), company = await some("crm.list", { kind: "company", query: {} }), deal = await some("crm.list", { kind: "deal", query: {} }), seg = await some("segments.list"), camps = await rpc<{ id: string; state: string }[] | { items: { id: string; state: string }[] }>("campaigns.list", { team }), list = Array.isArray(camps) ? camps : camps.items, auto = await some("automations.list"), sent = list.find((c) => c.state === "sent")?.id, draft = list.find((c) => c.state === "draft")?.id;
  const paths = ["", "/tasks", "/growth", "/reports", "/people", person && `/people/${person}`, "/companies", company && `/companies/${company}`, "/deals", deal && `/deals/${deal}`, "/invoices", "/segments", seg && `/segments/${seg}`, "/campaigns", sent && `/campaigns/${sent}`, draft && `/campaigns/${draft}`, draft && `/campaigns/${draft}/edit`, draft && `/campaigns/${draft}/review`, "/automations", "/automations/recipes", auto && `/automations/${auto}`, auto && `/automations/${auto}?tab=runs`, "/assistant", "/forms", "/meetings", "/social", "/email", "/visits", "/problems", "/settings/sending", "/settings/consent", "/settings/fields", "/settings/connections", "/settings/api"].filter((x) => typeof x === "string") as string[], bad: string[] = [];
  await p.setViewportSize({ width: 390, height: 844 });
  for (const at of [...new Set(paths)]) {
    await p.goto(`${base}/app${at}`); await wait(1800); const r = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, words: document.body.innerText, off: Array.from(document.querySelectorAll("main button, main a")).filter((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.right > innerWidth + 1 && !x.closest("[class*=overflow-x],[class*=overflow-auto],.react-flow"); }).length }));
    if (r.wide > 0) bad.push(`${at || "home"} is ${r.wide} px too wide`); if (r.off) bad.push(`${at || "home"}: ${r.off} buttons past the edge`); if (/Unknown function|Something went wrong|Application error|This page could not be found|This page isn’t here/.test(r.words)) bad.push(`${at || "home"} shows an error`);
    await shot(`phone-${(at || "/home").slice(1).replace(/[\da-f-]{30,}|[\w]{30,}/g, "id").replace(/\W/g, "-")}`);
  }
  await p.setViewportSize({ width: 1440, height: 900 }); must(!bad.length, bad.join("; "));
});
await engine.close();
