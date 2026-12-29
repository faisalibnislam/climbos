// The real backend in memory with one team that takes audit requests, for a test of the whole way: from another website's call to the report's link.
// Calls come in over HTTP, as the web server and a runner make them, and stored files have addresses that only `outside` answers.
import { convexTest } from "convex-test";
import { internal as i } from "../convex/_generated/api";
import { sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import schema from "../convex/schema";
import { createTeam } from "./open";

const modules = import.meta.glob("../convex/**/*.ts"), AT = "https://backend.test";
const RULES = { run: "checksFirst", types: [], start: "confirm", report: "all", mails: "climbos", ask: { name: "optional", company: "no", phone: "no" }, tell: [], channels: false, monthLimit: 50 * DOLLAR, perPerson: 5, perSite: 5 };
export async function asked() {
  Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", CLOUD_URL: AT, WEB_SECRET: "web", RUNNER_SECRET: "runner", STAFF_EMAILS: "boss@climbos.test" });
  const t = convexTest(schema, modules), token = "token-ann", hash = await sha256(token), now = Date.now();
  const team = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@airly.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: now, provedAt: now, expiresAt: now * 2 });
    const id = await createTeam(c, user, "Airly"), { post } = await import("../convex/credits");
    await post(c, { team: id, ref: "t:1", kind: "grant", amount: 100 * DOLLAR, note: "t" });
    return id;
  });
  const { id, key } = await t.mutation(i.intake.create, { token, team, name: "airly.io" });
  await t.mutation(i.intake.change, { token, team, id, name: "airly.io", rules: RULES as never });
  /** Every request to the outside that this backend answers: its own addresses, and those of stored files. Anything else is refused, so nothing real is ever asked. */
  const outside = async (to: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const r = new Request(to, init), url = new URL(r.url);
    if (url.origin === AT) return await t.fetch(url.pathname, { method: r.method, headers: r.headers, body: r.method === "GET" ? undefined : await r.arrayBuffer() });
    const bytes = await t.run(async (c) => { for (const f of await c.db.system.query("_storage").collect()) if ((await c.storage.getUrl(f._id)) === r.url) return await (await c.storage.get(f._id))!.arrayBuffer(); return null; });
    if (bytes) return new Response(bytes);
    // Where a runner sends a picture of the screen.
    if (r.method === "POST" && /upload/.test(r.url)) { const sent = new Blob([await r.arrayBuffer()], { type: r.headers.get("content-type") ?? "" }); return Response.json({ storageId: await t.run(async (c) => await c.storage.store(sent)) }); }
    throw new Error(`Nothing outside may be asked: ${r.url}`);
  };
  return { key, outside, mails: () => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => ({ to: m.to, text: m.text }))), rows: () => t.run(async (c) => ({ asks: await c.db.query("asks").collect(), runs: await c.db.query("runs").collect(), askFiles: await c.db.query("askFiles").collect() })) };
}
