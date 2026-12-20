// The assistant, one step at a time. The conversation lives in the browser, or in the backend for a standing instruction, so nothing is kept here between steps.
// Claude only ever asks. This file decides: looking and small changes happen at once, big steps wait for the person's click on a card made from the real values.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import { EMAIL } from "@climbos/cloud/money";
import { extract } from "@climbos/email";
import { nextStep, toolOf, toolResult, wordsOf, type Helped, type Message, type Reply, type Schema } from "@climbos/engine";
import { z } from "zod";
import * as api from "./api";
import { cloud, CloudError } from "./cloud";
import { handed } from "./doors";
import { gateway, plainly } from "./people";
import { readable } from "./tests";
import { tools, type Ask, type Tool, type Worker } from "./tools";
import { loadRows } from "./tools/crm";

type TeamId = Args<"web", "teams.get">["team"];
/** A spreadsheet somebody dropped in. Its first row has the names of the columns. */
export type Sheet = { name: string; rows: string[][] };
const ROWS = 10_000, MOST = 400_000, STEPS = 30, SHOWN = 24_000;
const sheet = z.object({ name: z.string().trim().min(1).max(200), rows: z.array(z.array(z.string().max(2000)).max(100)).min(1).max(ROWS + 1) });
const pages = {
  home: ["/app", "Home"], people: ["/app/people", "People"], companies: ["/app/companies", "Companies"], deals: ["/app/deals", "Deals"], tasks: ["/app/tasks", "Tasks"], import: ["/app/import", "Import"], duplicates: ["/app/duplicates", "Duplicates"], bin: ["/app/bin", "Bin"],
  segments: ["/app/segments", "Segments"], campaigns: ["/app/campaigns", "Campaigns"], automations: ["/app/automations", "Automations"], automation_recipes: ["/app/automations/recipes", "Recipes"], forms: ["/app/forms", "Forms"], meetings: ["/app/meetings", "Meetings"], social: ["/app/social", "Social"], invoices: ["/app/invoices", "Invoices"], visits: ["/app/visits", "Visits"], reports: ["/app/reports", "Reports"],
  new_test: ["/app/tests/new", "New test"], visitors: ["/app/visitors", "Visitors"], problems: ["/app/problems", "Problems"], growth: ["/app/growth", "Growth"], schedules: ["/app/schedules", "Schedules"], folders: ["/app/folders", "Folders"], standing_instructions: ["/app/assistant", "Standing instructions"],
  check_emails: ["/app/email", "New check"], email_lists: ["/app/email/lists", "Email lists"], account_password_and_devices: ["/app/settings/account", "Account"], team_and_roles: ["/app/settings/team", "Team"], credit_and_payments: ["/app/settings/credits", "Credit"], branding_and_domain: ["/app/settings/branding", "Branding"], connections_to_other_tools: ["/app/settings/connections", "Connections"], api_keys: ["/app/settings/api", "API and chat apps"],
} as const;

type Step =
  | { state: "go"; add: Message[]; /** What it just did, in words for the person. */ did?: string; open?: string; sheets?: Sheet[] }
  | { state: "ask"; add: Message[]; card: Ask }
  | { state: "done"; add: Message[] };

/** Enough to understand a spreadsheet without sending people's details to Claude. */
const hide = (s: string) => s.replace(/[^\s@<>"]+@([^\s@<>"]+)/g, "•••@$1").replace(/\+?\d[\d\s().-]{6,}\d/g, "•••").slice(0, 80);
const describe = (s: Sheet) => ({ file: s.name, rows: s.rows.length - 1, columns: s.rows[0]!.map((name, n) => ({ name: name.slice(0, 80), filled: s.rows.slice(1).filter((r) => r[n]?.trim()).length, examples: s.rows.slice(1, 4).map((r) => hide(r[n] ?? "")).filter(Boolean) })), note: "Email addresses and phone numbers are hidden in these examples. The tools use the real ones." });
const sheetOf = (sheets: Sheet[], name: string) => sheets.find((s) => s.name === name) ?? (() => { throw new CloudError("not_found", "That file isn’t in this conversation. Ask the person to drop it in again."); })();
/** The addresses in one column, or anywhere in the file. */
const addressesIn = (s: Sheet, column?: string) => {
  const n = column === undefined ? -1 : s.rows[0]!.findIndex((c) => c.trim().toLowerCase() === column.trim().toLowerCase());
  if (column !== undefined && n < 0) throw new CloudError("invalid", "The file has no column with that name.");
  const found = extract(s.rows.map((r) => (n < 0 ? r.join(" ") : (r[n] ?? ""))).join("\n"));
  if (!found.length) throw new CloudError("invalid", "There are no email addresses in it.");
  return found;
};
/** Only Google's own address, and only a sheet its owner has opened to anyone with the link. */
async function googleSheet(link: string, signal: AbortSignal): Promise<Sheet> {
  const url = URL.canParse(link) ? new URL(link) : null, id = url?.hostname === "docs.google.com" ? /^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,100})/.exec(url.pathname)?.[1] : undefined, tab = /[#&?]gid=(\d{1,12})/.exec(link)?.[1];
  if (!id) throw new CloudError("invalid", "That isn’t a link to a Google Sheet.");
  const closed = "climbOS can’t open that sheet. In Google Sheets, choose Share and set it to anyone with the link, or download it as Excel or CSV and drop the file here.";
  const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv${tab ? `&gid=${tab}` : ""}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) }).catch(() => null);
  if (!r?.ok || !/text\/csv/.test(r.headers.get("content-type") ?? "") || !r.body) throw new CloudError("invalid", closed);
  const parts: Uint8Array[] = []; let size = 0;
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { size += p.length; if (size > 3_000_000) throw new CloudError("invalid", "That sheet is too large. Use one under 3 MB."); parts.push(p); }
  const { parseCsv } = await import("@climbos/email"), rows = parseCsv(new TextDecoder().decode(Buffer.concat(parts))).filter((x) => x.some((c) => c.trim()));
  if (rows.length < 2) throw new CloudError("invalid", "That sheet is empty.");
  if (rows.length > ROWS + 1) throw new CloudError("invalid", "That sheet has more than 10,000 rows. Split it into smaller ones.");
  return sheet.parse({ name: `Google Sheet ${id.slice(0, 6)}`, rows: rows.map((x) => x.slice(0, 100).map((c) => c.slice(0, 2000))) });
}

type Hands = { sheets: Sheet[]; opened: (path: string) => void; added: (s: Sheet) => void };
/** Tools that make sense only inside a conversation on climbOS itself. */
const inside = (h: Hands): Tool[] => [
  { name: "import_file", title: "Open the import", kind: "change", description: "Loads a dropped spreadsheet or an opened Google Sheet of people or companies into Import and opens it there. Nothing is added to the CRM until the person has checked the columns on that page.", input: { file: z.string().max(200), kind: z.enum(["person", "company"]).describe("What each row is") }, run: async (w, a: { file: string; kind: "person" | "company" }) => { const s = sheetOf(h.sheets, a.file), [head, ...rows] = s.rows, wide = head!.length; if (!rows.length) throw new CloudError("invalid", "That sheet has no rows under its first line."); const id = await loadRows(w, { kind: a.kind, name: s.name, columns: head!, rows: rows.map((r) => Array.from({ length: wide }, (_, n) => r[n] ?? "")) }); h.opened(`/app/import/${id}`); return { opened: "Import", rows: rows.length, say: "Nothing was added yet. The person checks the columns there." }; } },
  { name: "open_page", title: "Open a page", kind: "change", description: "Opens a page of climbOS for the person. Use it for what only they may do, such as passwords, keys, payments, roles and branding, or with a test's id to show its report.", input: { page: z.enum(Object.keys(pages) as [keyof typeof pages]).optional(), test: z.string().uuid().optional() }, run: async (_, a: { page?: keyof typeof pages; test?: string }) => { const path = a.test ? `/app/tests/${a.test}` : a.page ? pages[a.page][0] : null; if (!path) throw new CloudError("invalid", "Give a page or a test."); h.opened(path); return { opened: a.page ? pages[a.page][1] : "The report" }; } },
  { name: "look_at_file", title: "Look at a file", kind: "read", description: "The columns of a spreadsheet the person dropped in, with a few examples.", input: { file: z.string().max(200) }, run: async (_, a: { file: string }) => describe(sheetOf(h.sheets, a.file)) },
  { name: "open_google_sheet", title: "Open a Google Sheet", kind: "read", outside: true, description: "Reads a Google Sheet from a link the person gave. It must be open to anyone with the link. Afterwards use it like a dropped file.", input: { link: z.string().max(500) }, run: async (w, a: { link: string }) => { const s = await googleSheet(a.link, w.signal); h.added(s); return describe(s); } },
  {
    name: "check_file_emails", title: "Check the addresses in a file", kind: "big", outside: true, description: "Checks every email address in a dropped spreadsheet. Uses $6 of the team's credit for 1,000 answers.", input: { file: z.string().max(200), column: z.string().max(200).optional().describe("Only this column") },
    ask: async (_, a: { file: string; column?: string }) => { const n = addressesIn(sheetOf(h.sheets, a.file), a.column).length; return { title: `Check ${n.toLocaleString("en")} ${n === 1 ? "address" : "addresses"}?`, lines: [`From “${a.file}”. No email is sent.`, "Checks without an answer are free."], cost: `Up to $${((n * EMAIL) / 1e6).toFixed(2)} of credit`, button: "Check addresses" }; },
    run: async (w, a: { file: string; column?: string }) => await api.checkEmails(w, a.file.replace(/\.\w+$/, "").slice(0, 120), addressesIn(sheetOf(h.sheets, a.file), a.column)),
  },
] as Tool[];
const waitTool: Tool = { name: "wait_for_test", title: "Wait for a test", kind: "read", description: "Waits until a test is finished, then answers with its result.", input: { id: z.string().uuid() }, run: async () => null };

const schemaOf = (t: Tool): Schema => { const { $schema: _, ...s } = z.toJSONSchema(z.object(t.input)) as Record<string, unknown>; return { name: t.name, description: t.description, input_schema: s } as unknown as Schema; };
const shown = (value: unknown) => { const s = JSON.stringify(value ?? { ok: true }); return s.length > SHOWN ? `${s.slice(0, SHOWN)}… (the rest was left out. Ask for less at a time.)` : s; };
/** What a tool answered, or why it couldn't, as Claude hears it. */
async function use(t: Tool | undefined, call: { id: string; name: string; input: Record<string, unknown> }, work: (a: never) => Promise<unknown>): Promise<{ message: Message; ok: boolean }> {
  try {
    if (!t) throw new CloudError("invalid", `There is no tool called ${call.name}.`);
    const read = z.object(t.input).safeParse(call.input);
    if (!read.success) throw new CloudError("invalid", readable(read.error));
    return { message: toolResult(call.id, shown(await work(read.data as never))), ok: true };
  } catch (e) {
    if (e instanceof CloudError && e.code !== "signed_out") return { message: toolResult(call.id, e.message, true), ok: false };
    throw e;
  }
}

const block = z.looseObject({ type: z.enum(["text", "tool_use", "tool_result", "thinking", "redacted_thinking"]) });
const conversation = z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.union([z.string().max(8000), z.array(block).max(20)]) })).min(1).max(200);
/** Claude's next reply, with room made by shortening what it read long ago. */
const trimmed = (messages: Message[]): Message[] => messages.map((m, n) => (n < messages.length - 12 && Array.isArray(m.content) && JSON.stringify(m.content).length > 3000 && (m.content[0] as { type?: string }).type === "tool_result" ? { ...m, content: [{ ...(m.content[0] as object), content: "(An earlier result. Use the tool again if you need it.)" }] as Message["content"] } : m));

const zoneOf = (z?: string) => { try { return new Intl.DateTimeFormat("en", { timeZone: String(z) }).resolvedOptions().timeZone; } catch { return "UTC"; } };
const todayIn = (timeZone: string) => `${new Intl.DateTimeFormat("en", { dateStyle: "full", timeStyle: "short", timeZone }).format(Date.now())} (${timeZone}; ${new Date().toISOString().slice(0, 16)}Z)`;
export type Told = { team: TeamId; page?: string; /** What is open on that page, in words. */ about?: string; zone?: string; messages: Message[]; sheets?: Sheet[]; /** Their click on the card. */ yes?: boolean };
export async function step(token: string, p: Told, signal: AbortSignal): Promise<Step> {
  const read = conversation.safeParse(p.messages), files = z.array(sheet).max(5).safeParse(p.sheets ?? []);
  if (!read.success || JSON.stringify(p.messages).length > MOST) throw new CloudError("invalid", "This conversation is too long. Start a new one.");
  if (!files.success) throw new CloudError("invalid", "climbOS can read up to 5 files with 10,000 rows each.");
  const messages = p.messages, last = messages.at(-1)!;
  const since = messages.length - messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  if (since > STEPS * 2) throw new CloudError("invalid", "This took more steps than expected, so climbOS stopped. Say what is still missing.");
  let open: string | undefined; const more: Sheet[] = [], zone = zoneOf(p.zone), w: Worker = { token, team: p.team, source: "web", signal, zone };
  const opened = (x: string) => { open = x; }, all = [...handed(tools, opened), ...inside({ sheets: files.data, opened, added: (s) => { more.push(s); } })], call = last.role === "assistant" ? toolOf(last.content) : null;
  if (call) {
    const t = all.find((x) => x.name === call.name);
    if (t?.kind === "big" && p.yes === false) return { state: "go", add: [toolResult(call.id, "The person declined this.")] };
    if (t?.kind === "big" && p.yes !== true) {
      let card: Ask | undefined;
      const checked = await use(t, call, async (a) => { card = await t.ask!(w, a); });
      return card ? { state: "ask", add: [], card } : { state: "go", add: [checked.message] };
    }
    const r = await use(t, call, (a) => t!.run(w, a));
    return { state: "go", add: [r.message], did: r.ok ? t?.title : undefined, open, sheets: more.length ? more : undefined };
  }
  if (last.role !== "user") throw new CloudError("invalid", "Type a message.");
  const t = await cloud("teams.get", { token, team: p.team }), me = t.people.find((x) => x.you);
  const who: Helped = { name: (me?.name ?? "").slice(0, 80), team: t.name, role: t.role, today: todayIn(zone), page: p.page && /^\/app[\w/-]{0,100}$/.test(p.page) ? p.page : undefined, about: typeof p.about === "string" && p.about.trim() ? p.about.replace(/\s+/g, " ").trim().slice(0, 120) : undefined };
  const reply = await plainly(() => nextStep(gateway(token, p.team), t.use.assistant, who, trimmed(messages), all.map(schemaOf), signal)), add: Message[] = [{ role: "assistant", content: reply.content as Message["content"] }];
  return { state: toolOf(reply.content) ? "go" : "done", add };
}

const hostOf = (u: string) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).host.toLowerCase(); } catch { return ""; } };
/** Alone, it reads what strangers wrote in forms and on websites. So nothing it read may choose where it goes: a website or an address that isn't yours and isn't in the instruction needs the person. */
export async function known(w: Worker, instruction: string, name: string, a: Record<string, unknown>): Promise<Record<string, unknown>> {
  const words = instruction.toLowerCase(), no = (what: string) => new CloudError("forbidden", `${what} isn’t in the instruction or in climbOS. Leave it, and tell the person in your last message.`);
  if (name === "check_email_list") throw new CloudError("forbidden", "A list needs the person. Leave it, and tell them in your last message.");
  if (name === "check_email") {
    const email = String(a.email).trim().toLowerCase();
    if (!words.split(/[\s,;<>()"']+/).some((x) => x.replace(/\.$/, "") === email) && !(await cloud("crm.list", { token: w.token, team: w.team, kind: "person", query: { search: email } })).items.some((i) => (i.values.emails as string[] | undefined)?.some((x) => x.toLowerCase() === email))) throw no(email);
  }
  if (name !== "start_test") return a;
  const tested = new Set((await api.list(w, { limit: 100 })).map((t) => hostOf(t.website))), out = { ...a };
  for (const k of ["url", "compare_with"]) if (typeof a[k] === "string") {
    const given = a[k].trim(), host = hostOf(given);
    if (!host) throw no(given.slice(0, 100));
    if (instruction.split(/[\s,;<>()"']+/).some((x) => x.replace(/\.$/, "") === given)) continue;
    if (!tested.has(host) && !words.split(/[\s,;<>()"'/]+/).some((x) => x.replace(/^www\.|\.$/g, "") === host.replace(/^www\./, ""))) throw no(host);
    const u = new URL(/^https?:\/\//i.test(given) ? given : `https://${given}`); u.search = ""; u.hash = ""; out[k] = u.href;
  }
  return out;
}

const OVER = ["finished", "failed", "interrupted", "paused"];
/** Works on one go of a standing instruction until it is done, has to wait for a test, or this server's time is nearly up. */
export async function work(token: string, go: string, signal: AbortSignal) {
  const g = await cloud("standing.load", { token, go }), until = Date.now() + 200_000;
  if (g.status !== "working") return;
  const messages = JSON.parse(g.messages) as Message[], w: Worker = { token, team: g.team, source: "web", signal };
  if (!messages.length) messages.push({ role: "user", content: g.text });
  let { spent, steps } = g;
  const keep = (more: { waits?: string; end?: { ok: boolean; answer: string } } = {}) => cloud("standing.keep", { token, go, messages: JSON.stringify(messages), spent, steps, ...more });
  // open_page and files need somebody at the screen.
  const mine = [...tools, waitTool], t = await cloud("teams.get", { token, team: g.team }), me = t.people.find((x) => x.you);
  try {
    for (;;) {
      const last = messages.at(-1)!, call = last.role === "assistant" ? toolOf(last.content) : null, left = Math.max(0, (g.limit - spent) / 1e6);
      if (last.role === "assistant" && !call) { await keep({ end: { ok: true, answer: wordsOf(last.content) || "It finished without saying anything." } }); return; }
      if (steps >= 40) { await keep({ end: { ok: false, answer: "It took more steps than expected, so climbOS stopped it. Try a shorter instruction." } }); return; }
      // Anything that isn't a test's id wakes it up again at once, with fresh time.
      if (Date.now() > until) { await keep({ waits: "more time" }); return; }
      steps += 1;
      if (!call) {
        if (left <= 0) { await keep({ end: { ok: false, answer: "It reached its spending limit before it was done. Raise the limit, or ask for less." } }); return; }
        const who: Helped = { name: (me?.name ?? "").slice(0, 80), team: t.name, role: t.role, today: todayIn("UTC"), alone: { every: g.every, limit: g.limit / 1e6, left } };
        const r: Reply = await plainly(() => nextStep(gateway(token, g.team), t.use.assistant, who, trimmed(messages), mine.map(schemaOf), signal));
        spent += Math.round((r.cost ?? 0) * 1e6);
        messages.push({ role: "assistant", content: r.content as Message["content"] });
      } else if (call.name === "wait_for_test") {
        let waits: string | undefined;
        const r = await use(waitTool, call, async (a: { id: string }) => { const x = await api.get(w, a.id); if (!OVER.includes(x.status) && Date.now() - g.at < 2 * 86_400_000) waits = x.id; return x; });
        if (waits) { steps -= 1; await keep({ waits }); return; }
        messages.push(r.message);
      } else {
        const x = mine.find((y) => y.name === call.name), big = x?.kind === "big";
        let price = 0;
        const r = await use(x, call, async (given) => {
          let a = given;
          if (big) {
            if (!x!.price) throw new CloudError("forbidden", "This needs the person. Leave it, and tell them in your last message.");
            a = await known(w, g.text, call.name, a) as typeof given;
            price = await x!.price({ ...w, left }, a);
            if (price > left + 1e-9) throw new CloudError("limit", `This may use $${price.toFixed(2)}, and $${left.toFixed(2)} of the limit is left.`);
            // Counted before it starts, so a lost answer can't be spent twice.
            spent += Math.round(price * 1e6);
            if (!(await keep())) throw new CloudError("signed_out", "Stopped.");
          }
          return await x!.run({ ...w, left: big ? price : undefined }, a);
        });
        messages.push(r.message);
      }
      if (!(await keep())) return;
    }
  } catch (e) {
    const known = e instanceof CloudError;
    if (!known) console.error("assistant", e instanceof Error ? e.message : e);
    await keep({ end: { ok: false, answer: known ? e.message : "climbOS had a problem. It will try again next time." } }).catch(() => {});
  }
}
