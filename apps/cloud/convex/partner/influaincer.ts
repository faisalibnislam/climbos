// Influaincer's API v1, as its docs/API.md, convex/publicApiHttp.ts and publicApi.ts work. A key acts for the person who made it. Webhooks are added by hand in its settings.
import { ask, list, obj, str, web, when, type Door, type Json } from "./http";

export type Account = { id: string; network: string; name: string; status: string };
export type Version = { id: string; network: string; status: string; text: string; link?: string; at: number | null; publishedAt: number | null; problem?: string };
export type Post = { id: string; idea: string; status: string; at: number | null; versions: Version[]; /** Why a person must look at it, and what is wrong with it. */ notes: string[] };
export type Result = { id: string; network: string; seen: number | null; reach: number | null; engagement: number | null; clicks: number | null };
export type NewPost = { idea: string; at?: number; versions: { network: string; text: string; hashtags?: string[] }[]; picture?: string };

const go = async (d: Door, path: string, o?: Parameters<typeof ask>[3]) => await ask("influaincer", d, `/api/v1${path}`, o), count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export async function check(d: Door) {
  const me = obj((await go(d, "/me")).data), scopes = obj(me.key).scopes;
  return { name: str(obj(me.workspace).name, 100) || "Influaincer", mayPlan: Array.isArray(scopes) && scopes.includes("draft") };
}
export const accounts = async (d: Door) => list((await go(d, "/accounts")).data).map((a): Account => ({ id: str(a.id, 64), network: str(a.network, 40), name: str(a.displayName, 200) || str(a.handle, 200), status: str(a.status, 40) }));
export async function posts(d: Door, o: { from: number; to: number; cursor?: string }) {
  const r = await go(d, `/posts?${new URLSearchParams({ from: new Date(o.from).toISOString(), to: new Date(o.to).toISOString(), limit: "50", ...(o.cursor ? { cursor: o.cursor } : {}) })}`);
  return { items: list(r.data).map(post), next: str(r.nextCursor, 5000) || null };
}
export const results = async (d: Door, id: string) => list(obj((await go(d, `/posts/${encodeURIComponent(id)}/analytics`)).data).variants).map((v): Result => ({ id: str(v.variantId, 64), network: str(v.network, 40), seen: count(v.impressions), reach: count(v.reach), engagement: count(v.engagement), clicks: count(v.clicks) }));
/** Goes to its approval queue. Nothing made here is published until someone approves it in Influaincer. */
export const plan = async (d: Door, p: NewPost) => post(obj((await go(d, "/posts", { method: "POST", body: { idea: p.idea, submitForReview: true, variants: p.versions, ...(p.at ? { plannedFor: new Date(p.at).toISOString() } : {}), ...(p.picture ? { mediaUrl: p.picture } : {}) } })).data));

const said = (v: unknown, key: string) => list(v).map((x) => str(x[key], 300)).filter(Boolean);
const post = (p: Json): Post => ({
  id: str(p.id, 64), idea: str(p.idea, 1000), status: str(p.status, 20), at: when(p.plannedFor), notes: [...said(p.approvalFlags, "detail"), ...said(p.issues, "message")].slice(0, 10),
  versions: list(p.variants).slice(0, 20).map((x) => ({ id: str(x.id, 64), network: str(x.network, 40), status: str(x.status, 20), text: str(x.text, 10_000), link: web(x.externalUrl), at: when(x.scheduledAt), publishedAt: when(x.publishedAt), ...(str(x.error) ? { problem: str(x.error, 300) } : {}) })),
});
