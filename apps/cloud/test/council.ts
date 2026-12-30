// What the tests of the Design council share: teams that have it, and reviews in every state.
import type { CouncilAsk, CouncilPoint } from "@climbos/engine/council-parts";
import { internal as i } from "../convex/_generated/api";
import { at, id, join, type T, type Who } from "./reviews";

/** Lets a team in, as climbOS's owner does. */
export async function open(t: T, email = "ann@x.test"): Promise<Who> { const who = await join(t, email); await t.run((c) => c.db.patch(who.team, { doors: { council: true } })); return who; }
export const PAGE: CouncilAsk = { kind: "page", url: "https://shop.example/", about: { who: "Walkers", task: "Buy a jacket" }, freedom: "keep" }, FLOW: CouncilAsk = { ...PAGE, kind: "flow", task: "Buy a jacket" };
export const says = (title: string, x: Partial<CouncilPoint> = {}): CouncilPoint => ({ kind: "change", rank: "hinders", title, seen: `Seen: ${title}`, matters: "m", do: `Fix ${title}`, check: "c", shot: "S1", spot: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, quote: "", taste: false, ...x });
export const TOOK: Record<string, CouncilPoint[]> = { product: [says("Start"), says("Calm", { kind: "keep" })], ui: [says("Gap")], web: [says("Headline")] };
export const jpeg = (t: T, words = "one") => t.run((c) => c.storage.store(new Blob([words], { type: "image/jpeg" })));
type Opts = { n?: number; ask?: CouncilAsk; host?: string; follows?: string; members?: string[]; takes?: Record<string, CouncilPoint[]>; left?: string[]; /** What the conclusion has besides. */ advice?: object; upTo?: "made" | "claimed" | "read" | "takes" };
/** A review as far as `upTo`, or done. While it runs, the hold is "h". */
export async function council(t: T, who: Who, o: Opts = {}) {
  const r = { ...at(who), uuid: id(o.n ?? 1) }, h = { ...r, hold: "h" }, takes = o.takes ?? TOOK, ask = o.ask ?? PAGE;
  await t.mutation(i.council.create, { ...r, title: `Design ${o.n ?? 1}`, kind: ask.kind, ask: JSON.stringify(ask), members: o.members ?? Object.keys(takes), host: o.host ?? "shop.example", ...(o.follows ? { follows: o.follows } : {}) });
  if (o.upTo === "made") return r;
  await t.mutation(i.council.claim, h);
  if (o.upTo === "claimed") return r;
  await t.mutation(i.council.keepMaterial, { ...h, material: JSON.stringify({ title: "Shop", url: "https://shop.example/", text: "Warm", shots: [{ id: "S1", device: "desktop", width: 1280, height: 800, at: "top" }] }), shots: [{ name: "S1", file: await jpeg(t, r.uuid), things: '[{"text":"Buy","kind":"button","box":{"x":0.1,"y":0.1,"w":0.2,"h":0.1},"size":14,"contrast":3.1}]' }] });
  if (o.upTo === "read") return r;
  for (const [member, points] of Object.entries(takes)) await t.mutation(i.council.keepTake, { ...h, member, body: JSON.stringify({ member, verdict: "v", points }) });
  if (o.upTo === "takes") return r;
  await t.mutation(i.council.keepClash, { ...h, body: JSON.stringify({ topic: "The headline", first: { member: "ui", says: "Smaller" }, second: { member: "web", says: "Larger" } }) });
  for (const member of ["ui", "web"]) await t.mutation(i.council.keepReply, { ...h, member, body: JSON.stringify({ member, moved: false, says: "No." }) });
  await t.mutation(i.council.keepAdvice, { ...h, body: JSON.stringify({ verdict: "revise", do_first: "Name the reader", why: "w", ranked: ["web 1", "product 1", "ui 1"], disagreements: [], agree: [], open: [], bolder: [], ...o.advice }), first: "Name the reader", verdict: "revise", ...(o.left ? { left: o.left } : {}) });
  return r;
}
