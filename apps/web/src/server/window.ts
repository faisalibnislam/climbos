// A browser window on the runner that a person signs in to their own website with. This server checks who they are and passes
// clicks and keys on. Nothing typed is logged or stored here.
import "server-only";
import { createHash } from "node:crypto";
import { hostOf, isPrivate, webAddress } from "@climbos/engine";
import { z } from "zod";
import type { Args } from "@climbos/cloud/client";
import { cloud, CloudError, env } from "./cloud";

type Team = Args<"web", "teams.get">["team"];
const spot = { x: z.number(), y: z.number() };
export const acts = z.array(z.union([
  z.object({ do: z.enum(["move", "down", "up"]), ...spot, count: z.number().int().optional() }), z.object({ do: z.literal("wheel"), ...spot, dx: z.number(), dy: z.number() }),
  z.object({ do: z.literal("key"), key: z.string().max(40) }), z.object({ do: z.literal("text"), text: z.string().max(2000) }), z.object({ do: z.enum(["back", "reload"]) }),
])).max(200);
export type Act = z.infer<typeof acts>[number];
export type Look = { picture: string | null; seen: string; url: string; title: string; loading: boolean };

const mark = (of: string) => createHash("sha256").update(`window:${of}`).digest("base64url");
async function ask<T>(token: string, body: Record<string, unknown>): Promise<T> {
  const owner = mark(token);
  const r = await fetch(`${env("RUNNER_URL")}/window`, {
    method: "POST", headers: { authorization: `Bearer ${env("RENDER_SECRET")}`, "content-type": "application/json" }, body: JSON.stringify({ ...body, owner }), signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  const answer = (await r?.json().catch(() => null)) as (T & { error?: { code: string; message: string } }) | null;
  if (!r?.ok || !answer) throw answer?.error ? new CloudError(answer.error.code, answer.error.message) : new CloudError("server", "The sign-in window couldn’t be reached. Try again in a minute.");
  return answer;
}

export async function openWindow(token: string, team: Team, address: string) {
  const url = webAddress(address);
  if (!url) throw new CloudError("invalid", "That isn’t a web address.");
  if (isPrivate(url)) throw new CloudError("invalid", "That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet.");
  const user = await cloud("signIns.begin", { token, team });
  return { ...(await ask<{ id: string }>(token, { do: "open", url, person: mark(user) })), host: hostOf(url) };
}
export const actIn = async (token: string, id: string, list: Act[]) => { await ask(token, { do: "act", id, acts: acts.parse(list) }); };
export const lookAt = async (token: string, id: string, seen: string) => await ask<Look>(token, { do: "look", id, seen });
export const closeWindow = async (token: string, id: string) => { await ask(token, { do: "close", id }); };
export async function keepWindow(token: string, team: Team, id: string, address: string) {
  const url = webAddress(address);
  if (!url) throw new CloudError("invalid", "That isn’t a web address.");
  const { state } = await ask<{ state: string }>(token, { do: "keep", id });
  await cloud("signIns.save", { token, team, host: hostOf(url), state });
}
