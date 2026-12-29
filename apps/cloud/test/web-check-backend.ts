// A backend for scripts/web-check.mjs: the real functions on an empty database in memory, one signed-in person and one finished report.
// Nothing leaves this computer, and everything is gone when it stops. Prints one line of JSON once it listens on its own free port.
// Convex gives upload and file addresses on .convex.cloud, as in production. The check brings those here too.
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { convexTest } from "convex-test";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, sha256, totpAt } from "../convex/lib";
import schema from "../convex/schema";
import { createTeam } from "../convex/teams";

const SECRET = process.env.WEB_SECRET!, EMAIL = "ann@climbos.test";
Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: process.env.SITE_URL ?? "https://climbos.test" });
globalThis.fetch = async (to) => { throw new Error(`The check's backend asked for ${String(to instanceof Request ? to.url : to)}. Nothing outside may be used.`); };

const folder = new URL("../convex/", import.meta.url);
const modules = Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]s$/.test(f) && !f.endsWith(".d.ts")).map((f) => [`../convex/${f}`, () => import(new URL(f, folder).href)]));
const t = convexTest(schema, modules);
/** Every stored file, by its hash: convex-test's file addresses end in that. */
const kept = new Map<string, { bytes: Uint8Array; type: string }>();
const keep = (bytes: Buffer, type: string) => { kept.set(createHash("sha256").update(bytes).digest("base64"), { bytes, type }); return new Blob([new Uint8Array(bytes)], { type }); };

await t.run(async (c) => { await c.db.insert("users", { email: EMAIL, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
await t.mutation(i.auth.start, { email: EMAIL, ip: "check" });
const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => /^\d{6}/.test(m.subject)).at(-1)!);
const signed = await t.action(i.auth.choose, { email: EMAIL, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: "check", client: "web", device: "Check" });
if (!signed.ok) throw new Error(signed.message);
const { secret } = await t.mutation(i.auth.beginTotp, { token: signed.token });
await t.mutation(i.auth.confirmTotp, { token: signed.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });

const { run } = JSON.parse(readFileSync(new URL("../../../packages/engine/shared/examples.json", import.meta.url), "utf8")) as { run: { id: string; setup: { url: string; personas: { name: string }[] }; analysis: { findings: { title: string }[] }; visits: { id: string }[] } };
await t.run(async (c) => {
  const user = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", EMAIL)).unique())!;
  const team: Id<"teams"> = user.lastTeam ?? (await createTeam(c, user._id, "Ann’s team"));
  await c.db.patch(user._id, { lastTeam: team });
  const now = Date.now(), n = run.visits.length;
  const id = await c.db.insert("runs", { team, by: user._id, uuid: run.id, source: "web", place: "cloud", host: new URL(run.setup.url).hostname.replace(/^www\./, ""), status: "finished", visitors: n, done: n, charged: 0, held: 0, limit: 1_000_000, attempts: 0, date: now, updatedAt: now, score: 62, body: JSON.stringify({ ...run, visits: [] }) });
  // Visits are kept beside their test, one row each.
  for (const v of run.visits) await c.db.insert("visits", { run: id, visit: v.id, body: JSON.stringify(v), updatedAt: now });
  // One small picture stands in for every screen the visitors saw.
  const screen = await c.storage.store(keep(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), "image/png"));
  for (const name of new Set(JSON.stringify(run).match(/[\w-]+\.(?:jpg|png)/g))) await c.db.insert("images", { run: id, name, file: screen });
});

// Another website that connected for audit requests with Allow, one whose access was given back, and one that only registered and wants to.
const BACK = "https://airly.example/done", VERIFIER = "v".repeat(50);
const { team } = await t.run(async (c) => { const user = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", EMAIL)).unique())!; await c.db.patch(user.lastTeam!, { doors: { api: true, mcp: true, critics: true } }); return { team: user.lastTeam! }; });
const registered = async (name: string) => (await t.mutation(i.keys.register, { name, redirects: [BACK], ip: "check" })).client;
for (const name of ["Airly", "Old agency site"]) {
  const client = await registered(name), { code } = await t.mutation(i.keys.approve, { token: signed.token, team, client, redirect: BACK, challenge: await sha256(VERIFIER), scopes: ["requests:write"] }), got = await t.mutation(i.keys.exchange, { kind: "code", secret: code, client, redirect: BACK, verifier: VERIFIER });
  if (!got.ok) throw new Error("The connection wasn't made");
  if (name === "Airly") await t.mutation(i.intake.setHook, { token: got.access, url: "https://airly.example/hook" });
  else await t.mutation(i.keys.giveBack, { secret: got.refresh });
}
const connect = `/connect?${new URLSearchParams({ response_type: "code", client_id: await registered("Studio North"), redirect_uri: BACK, code_challenge: await sha256(VERIFIER), code_challenge_method: "S256", scope: "requests:write", state: "s1" })}`;

// A finished result of Customer voice, with a line of it waiting in the project's business brief.
const work = "20000000-0000-4000-8000-000000000002", its = { token: signed.token, team, uuid: work, hold: "check" }, voices = ["The glaze chipped after one winter outside.", "Lovely soft colors, they look good on any balcony.", "Do they have holes for the water? I nearly didn’t order because I couldn’t tell.", "Two pots, both with chipped glaze by spring.", "Bought them as a gift, wrapped beautifully.", "Chipped again, but they sent a new one in two days."];
await t.mutation(i.works.create, { token: signed.token, team, uuid: work, tool: "voice", title: "6 reviews", host: "tidypots.example", ask: JSON.stringify({ source: "reviews" }), material: JSON.stringify({ voices }) });

// A finished review by the marketing critics.
const review = "20000000-0000-4000-8000-000000000001", mine = { token: signed.token, team, uuid: review, hold: "check" }, says = (critic: string) => ({ critic, verdict: "Clear and calm.", first: "Name the reader.", points: [{ kind: "change", title: "Say who it is for", why: "Nobody can tell.", do: "Name gardeners.", quote: "Clay pots", screen: "S1" }] });
await t.mutation(i.reviews.create, { token: signed.token, team, uuid: review, title: "tidypots.example", kind: "page", host: "tidypots.example", seats: ["copy", "brand"], ask: JSON.stringify({ kind: "page", url: "https://tidypots.example/" }) });
// Only a team with credit may start one. It gets some for that moment.
const had = await t.run(async (c) => { const { balance } = (await c.db.get(team))!; await c.db.patch(team, { balance: 1_000_000 }); return balance; });
await t.mutation(i.reviews.claim, mine);
await t.mutation(i.works.claim, its);
await t.run((c) => c.db.patch(team, { balance: had }));
await t.mutation(i.reviews.keepPage, { ...mine, material: JSON.stringify({ title: "Tidy Pots", text: "Clay pots", shots: [{ id: "S1", device: "desktop", at: "top" }] }), shots: [{ name: "S1", file: await t.run((c) => c.storage.store(keep(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), "image/png"))) }] });
for (const c of ["copy", "brand"]) await t.mutation(i.reviews.keepTake, { ...mine, critic: c, body: JSON.stringify(says(c)) });
await t.mutation(i.reviews.keepAdvice, { ...mine, first: "Name the reader", body: JSON.stringify({ do_first: "Name the reader in the headline", why: "Both say so.", rests_on: ["copy 1"], next: ["Show the price"], disagreements: [{ topic: "Price", first: { critic: "copy", says: "Early" }, second: { critic: "brand", says: "Late" }, settles: "Ask five customers" }], agree: [], watch: "" }) });

const quote = (voice: number, words: string) => ({ voice, words });
await t.mutation(i.works.finish, { ...its, first: "Fix the glaze, or say how to keep the pots in winter", body: JSON.stringify({
  do_first: "Fix the glaze, or say how to keep the pots in winter", why: "It is what comes back most, and it ends the good feeling the colors gave.", rests_on: [1], next: ["Say on each product page whether the pot has a hole for water", "Show the pots on a balcony"],
  themes: [
    { kind: "struggles", title: "The glaze chips in winter", says: "Pots that stay outside lose glaze by spring.", voices: [1, 4, 6], quotes: [quote(1, "The glaze chipped after one winter outside"), quote(4, "both with chipped glaze by spring")] }, { kind: "loves", title: "Soft colors", says: "They like how the colors look at home.", voices: [2], quotes: [quote(2, "Lovely soft colors")] },
    { kind: "doubts", title: "Is there a hole for water?", says: "People can’t tell from the page whether water runs off.", voices: [3], quotes: [quote(3, "I nearly didn’t order because I couldn’t tell")] }, { kind: "buys", title: "A gift", says: "They buy the pots as a present and care about the wrapping.", voices: [5], quotes: [quote(5, "Bought them as a gift, wrapped beautifully")] },
  ],
  words: [{ words: "chipped", means: "What they call the damage", voices: [1, 4, 6] }, { words: "soft colors", means: "What they like about the look", voices: [2] }], safe: [{ line: "Colors that look good on any balcony", quote: quote(2, "they look good on any balcony") }], unsafe: [{ line: "Made to stay outside all year", why: "The glaze chipped for people who left them out in winter." }],
}) });
await t.mutation(i.briefs.hear, { token: signed.token, team, host: "tidypots.example", part: "objections", text: "People can’t tell from the page whether water runs off.", quote: "I nearly didn’t order because I couldn’t tell", work });

/** One call at a time: the database in memory takes no two at once. */
let line: Promise<unknown> = Promise.resolve();
const inTurn = <T>(go: () => Promise<T>): Promise<T> => { const next = line.then(go, go); line = next.catch(() => {}); return next; };
const server = createServer((q, r) => void (async () => {
  const parts: Buffer[] = [];
  for await (const p of q) parts.push(p as Buffer);
  const body = Buffer.concat(parts), url = new URL(q.url!, "http://local"), say = (status: number, type: string, out: string | Uint8Array) => r.writeHead(status, { "content-type": type, "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" }).end(out);
  if (q.method === "OPTIONS") return say(204, "text/plain", "");
  if (url.pathname === "/api/storage/upload") return say(200, "application/json", JSON.stringify({ storageId: await inTurn(() => t.run((c) => c.storage.store(keep(body, q.headers["content-type"] ?? "")))) }));
  // What arrived, for the check to compare with what it sent.
  if (url.pathname === "/check/assets") return say(200, "application/json", JSON.stringify(await inTurn(() => t.run(async (c) => (await c.db.query("assets").collect()).map((a) => ({ name: a.name, mime: a.mime, size: a.size }))))));
  if (url.pathname.startsWith("/api/storage/")) {
    const file = kept.get(decodeURIComponent(url.pathname.slice("/api/storage/".length)));
    return file ? say(200, file.type, file.bytes) : say(404, "text/plain", "");
  }
  const a = await inTurn(() => t.fetch(url.pathname, { method: q.method, headers: { authorization: q.headers.authorization ?? "", "content-type": "application/json" }, body: body.toString() }));
  say(a.status, a.headers.get("content-type") ?? "application/json", await a.text());
})().catch((e: unknown) => { console.error(e); r.writeHead(500).end(); }));
if (!SECRET) throw new Error("WEB_SECRET is not set");
server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ port: (server.address() as AddressInfo).port, token: signed.token, connect, review, work, run: run.id, finding: run.analysis.findings[0]!.title, visitor: run.setup.personas[0]!.name })));
