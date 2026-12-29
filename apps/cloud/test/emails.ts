// The four emails to people outside climbOS, each sent the way it is sent for real, so that a test reads what a person gets.
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { DOLLAR } from "../convex/money";
import { at, type T, type Who } from "./reviews";

export const TO = { report: "client@mail.example", start: "sam@mail.example", ready: "kim@mail.example", checks: "lee@mail.example", hear: "bob@mail.example" } as const;
const RULES = { run: "checksFirst", types: [], start: "once", report: "all", mails: "climbos", ask: { name: "optional", company: "no", phone: "no" }, tell: ["ann@airly.test"], channels: false, monthLimit: 50 * DOLLAR, perPerson: 9, perSite: 9 };
const FOUND = { headline: "People can’t find the price", findings: [{ id: "f1", title: "No price", severity: "high", recommendation: "Show it on the first screen.", detail: "", visitors: ["V01"], area: "content" }, { id: "f2", title: "Slow menu", severity: "low", recommendation: "Load it with the page.", detail: "", visitors: ["V01"], area: "speed" }] };
const CHECKS = { checks: [{ id: "a", title: "Images have no text", detail: "4 of 9 say nothing to a screen reader.", result: "fail", weight: 3, area: "accessibility" }] };

type What = { /** Who asked. */ name?: string; about?: string; headline?: string; score?: number | null; copy?: boolean };
/** Sends all of them and says what arrived, by who got it. `checks` is a finished audit without visitors, so without a report. */
export async function sendAll(t: T, who: Who, o: What = {}) {
  await t.run((c) => c.db.patch(who.team, { doors: { api: true, mcp: true } }));
  const { id, key } = await t.mutation(i.intake.create, { ...at(who), name: "larkmoor.example" }), rules = (more: object) => t.mutation(i.intake.change, { ...at(who), id, name: "larkmoor.example", rules: { ...RULES, ...more } as never });
  const ask = (email: string) => t.mutation(i.intake.add, { token: key, type: "website", about: o.about ?? "larkmoor.example", site: "larkmoor.example", input: "{}", most: 4 * DOLLAR, email, ...(o.name === undefined ? {} : { name: o.name }) });
  await rules({ tell: [TO.hear] }); await rules({ start: "confirm" }); await ask(TO.start);
  for (const [email, run] of [[TO.ready, "checksFirst"], [TO.checks, "checks"]] as const) {
    await rules({ run }); const pass = (await ask(email)).go!.pass, uuid = crypto.randomUUID(), body = (more: object) => JSON.stringify({ id: uuid, setup: { mode: "motivation", personas: [{}, {}, {}] }, ...more });
    await t.mutation(i.runs.create, { token: pass, team: null, uuid, body: body({}), host: "larkmoor.example", visitors: 3, limit: 4 * DOLLAR, date: Date.now(), source: "api", place: "cloud", kind: "quick" }); await t.mutation(i.intake.started, { pass, uuid });
    await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; await c.db.patch(r._id, { lease: "l1", leaseUntil: Date.now() * 2, status: "running" }); });
    const save = (more: object) => t.mutation(i.runs.save, { uuid, by: { lease: "l1" }, visits: [], ...more });
    await save({ body: body({ audit: CHECKS }), status: "running", stage: "Understanding the site" });
    if (run === "checksFirst") await save({ body: body({ audit: CHECKS, analysis: FOUND }), status: "finished", done: 3, score: 62, headline: o.headline ?? FOUND.headline });
  }
  const uuid = crypto.randomUUID();
  await t.run(async (c) => {
    const folder = await c.db.insert("folders", { team: who.team, name: "Larkmoor", send: false, by: who.user, createdAt: 1 }); await c.db.insert("clients", { folder, team: who.team, email: TO.report, token: "stop".repeat(8) });
    await c.db.insert("runs", { uuid, team: who.team, by: who.user, folder, host: "larkmoor.example", visitors: 3, done: 3, status: "finished", limit: DOLLAR, charged: 0, held: 0, attempts: 0, date: 1, source: "web", place: "cloud", updatedAt: 1, headline: o.headline ?? FOUND.headline, ...(o.score === null ? {} : { score: o.score ?? 71 }), } as never);
    if (o.copy) { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!, id = await c.db.insert("copies", { team: who.team, host: r.host, url: "https://larkmoor.example/", file: await c.storage.store(new Blob(["x"])), size: 1, at: 1, pages: [], by: who.user, until: Date.now() * 2 }); await c.db.patch(r._id, { copy: { id, savedAt: 1, pages: 3 } }); }
  });
  await t.mutation(i.folders.sendReport, { ...at(who), uuid });
  const all = await t.run((c) => c.db.query("outbox").collect()), of = (to: string) => { const m = all.filter((x) => x.to === to); if (m.length !== 1) throw new Error(`${m.length} emails to ${to}`); return { subject: m[0]!.subject, html: m[0]!.html!, text: m[0]!.text, name: m[0]!.name, replyTo: m[0]!.replyTo }; };
  return { report: of(TO.report), start: of(TO.start), ready: of(TO.ready), checks: of(TO.checks), hear: of(TO.hear) };
}
/** A stored file, with the type that the real store keeps and the pretend one forgets. */
export const file = (t: T, type = "image/png", size = 50): Promise<Id<"_storage">> => t.run(async (c) => { const id = await c.storage.store(new Blob([new Uint8Array(size)])); await c.db.patch(id as never, { contentType: type } as never); return id; });
