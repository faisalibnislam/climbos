// What the tests of the marketing critics share: teams that have the tool, and reviews in every state.
import { convexTest } from "convex-test";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
export const NOW = Date.UTC(2027, 0, 11, 9);
export const settings = { MAIL: "off", STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" };
export const start = () => convexTest(schema, modules);
export type T = ReturnType<typeof start>;
export type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
export const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
export async function join(t: T, email: string, o: { staff?: boolean; into?: Who; role?: "admin" | "member" | "viewer" } = {}): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: o.staff === true, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    if (o.into) { await c.db.insert("members", { team: o.into.team, user, role: o.role ?? "member", joinedAt: 1 }); return { token, user, team: o.into.team }; }
    const team = await createTeam(c, user, email);
    await post(c, { team, ref: `grant:${email}`, kind: "grant", amount: 10 * DOLLAR, note: "test" });
    return { token, user, team };
  });
}
export const at = ({ token, team }: Who) => ({ token, team });
export const id = (n: number) => `${"a".repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const point = (title: string, x: object = {}) => ({ kind: "change", title, why: "w", do: `Fix ${title}`, quote: `“${title}”`, screen: "", effort: "day", ...x });
/** Two critics: three changes and one thing to keep between them. */
export const TAKES = { copy: [point("Headline"), point("Keep it", { kind: "keep" }), point("Button")], offer: [point("Price")] } as Record<string, object[]>;
type Opts = { n?: number; host?: string; follows?: string; left?: string[]; seats?: string[]; takes?: Record<string, object[]>; rests?: string[]; more?: object };
/** A review as far as its advice. With `left`, its run still has the hold "h". */
export async function done(t: T, who: Who, o: Opts = {}) {
  const r = { ...at(who), uuid: id(o.n ?? 1) }, h = { ...r, hold: "h" }, takes = o.takes ?? TAKES;
  await t.mutation(i.reviews.create, { ...r, title: `Review ${o.n ?? 1}`, kind: "page", ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), seats: o.seats ?? Object.keys(takes), host: o.host ?? "shop.example", ...(o.follows ? { follows: o.follows } : {}), ...o.more });
  await t.mutation(i.reviews.claim, h);
  await t.mutation(i.reviews.keepPage, { ...h, material: JSON.stringify({ title: "Shop", url: "https://shop.example/", text: "Warm", shots: [] }), shots: [] });
  for (const [critic, points] of Object.entries(takes)) await t.mutation(i.reviews.keepTake, { ...h, critic, body: JSON.stringify({ critic, verdict: "v", first: "f", points }) });
  await t.mutation(i.reviews.keepAdvice, { ...h, body: JSON.stringify({ do_first: "Name the reader", rests_on: o.rests ?? ["offer 1"], next: [], disagreements: [], agree: [], watch: "", why: "w" }), first: "Name the reader", ...(o.left ? { left: o.left } : {}) });
  return r;
}
