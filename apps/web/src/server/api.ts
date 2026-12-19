// What a program can do with a team's tests. The public API and the remote MCP both run on this.
import "server-only";
import { DOLLAR } from "@climbos/cloud/money";
import type { Result } from "@climbos/cloud/client";
import { cloud, CloudError, site } from "./cloud";
import { assemble, startTest, summaryOf, type StartInput } from "./tests";

export type Who = { token: string; source: "api" | "mcp" };
type Summary = Result<"web", "runs.list">[number];
const dollars = (micro: number) => Math.round(micro / 10_000) / 100;

/** One test as programs see it. Money is in dollars of credit. */
export const shape = (r: Summary) => ({
  id: r.uuid, website: r.host, status: r.status, paused_because: r.pause ?? null, created_at: new Date(r.date).toISOString(), updated_at: new Date(r.updatedAt).toISOString(),
  visitors: r.visitors, visitors_done: r.done, score: r.score === null ? null : Math.round(r.score), headline: r.headline, charged_usd: dollars(r.charged), spend_limit_usd: dollars(r.limit),
});
const all = (w: Who) => ({ token: w.token, team: null });

export async function start(w: Who, input: StartInput, key?: string) {
  const { defaults, models } = await cloud("teams.defaults", all(w));
  return shape(await startTest({ ...all(w), source: w.source, key, models }, input, defaults));
}
export async function list(w: Who, o: { before?: number; limit?: number }) { return (await cloud("runs.list", { ...all(w), ...o })).map(shape); }
export async function get(w: Who, uuid: string) {
  const r = await cloud("runs.get", { ...all(w), uuid });
  return { ...shape(r), result: summaryOf(assemble(r)) };
}
export async function control(w: Who, uuid: string, command: "pause" | "resume" | "finish" | "cancel", limit?: number) {
  return shape(await cloud("runs.control", { ...all(w), uuid, command, limit: limit === undefined ? undefined : Math.round(limit * DOLLAR) }));
}
export async function share(w: Who, uuid: string) { const s = await cloud("shares.create", { ...all(w), uuid }); return { url: s.host ? `https://${s.host}/${s.share}` : `${site()}/r/${s.share}` }; }
export const remove = (w: Who, uuid: string) => cloud("runs.remove", { ...all(w), uuid });
export const unshare = (w: Who, uuid: string) => cloud("shares.remove", { ...all(w), uuid });
export async function balance(w: Who) { const b = await cloud("credits.balance", all(w)); return { balance_usd: dollars(b.balance), set_aside_usd: dollars(b.held) }; }
export async function sets(w: Who) { return (await cloud("runs.sets", all(w))).map((s) => ({ id: s.id, name: s.name, people: s.count })); }
export async function branding(w: Who) { return await cloud("shares.brand", all(w)); }

export const bearer = (r: Request) => /^Bearer (cos_\S+)$/.exec(r.headers.get("authorization") ?? "")?.[1] ?? null;
export const statusOf = (e: CloudError) => ({ signed_out: 401, credit: 402, forbidden: 403, suspended: 403, not_found: 404, taken: 409, slow_down: 429, offline: 503, server: 500 })[e.code] ?? 400;
export async function signedIn(request: Request) {
  const token = bearer(request);
  if (!token) throw new CloudError("signed_out", "Send your API key as Authorization: Bearer cos_live_…");
  await cloud("keys.touch", { token });
  return token;
}
