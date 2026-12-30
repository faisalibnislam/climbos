// What the marketing critics and the Design council do the same on the web server: who may start one, reading addresses, opening pictures that somebody sent, storing screens, and trying to keep an answer twice. Neither knows of the other's reviews.
import "server-only";
import sharp, { type Sharp } from "sharp";
import { cut } from "@climbos/cloud/cut";
import type { Args } from "@climbos/cloud/client";
import { hostOf, isPrivate, type ModelUse, webAddress } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";

export type Team = Args<"web", "reviews.get">["team"];
export type Who = { token: string; team: Team };
/** The team and its models. A program's token has a team of its own, so it sends none. */
export async function teamOf(token: string, team: Team): Promise<{ team: string; use: ModelUse }> { return token.startsWith("cos_") ? await cloud("models.ofTeam", { token, team }) : { team: team!, use: (await cloud("teams.get", { token, team: team! })).use }; }
/** The backend says the same of a program. */
export async function mayStart(who: Who, what = "reviews") { if (who.team && (await cloud("teams.get", { token: who.token, team: who.team })).role === "viewer") throw new CloudError("forbidden", `Viewers can’t start ${what}. Ask a member to do it.`); }
/** The longest one run may take, a little under what the server allows, so that it can still say that it stopped. */
export const LONGEST = 280_000;
export const SORRY = "climbOS had a problem. Try again in a minute.";
export const short = (t: string, most: number) => (t.length > most ? `${cut(t, most - 1).trimEnd()}…` : t);

/** An address that anybody can open, whole. `which` names it when there are several. */
export function open(typed: string, which = false): string {
  const url = webAddress(typed);
  if (!url) throw new CloudError("invalid", which ? `“${short(typed, 60)}” isn’t a web address.` : "That isn’t a web address.");
  if (isPrivate(url)) throw new CloudError("invalid", "That address is only reachable from your own computer or network. climbOS can only read pages that are open to the internet.");
  return url;
}
const same = (url: string) => { const u = new URL(url); return `${hostOf(url)}${u.pathname.replace(/\/$/, "")}${u.search}`; };
/** Several addresses, each once and none of `but`. Empty lines of the form are passed over. */
export function several(given: readonly string[] | undefined, most: number, many: string, but: readonly string[] = []): string[] {
  const seen = new Set(but.map(same)), out = (given ?? []).filter(Boolean).map((x) => open(x, true)).filter((x) => { const key = same(x); return !seen.has(key) && seen.add(key); });
  if (out.length > most) throw new CloudError("invalid", many);
  return out;
}
/** A website without its "www", as a project is called. */
export const siteOf = (url: string) => hostOf(url).replace(/^www\./, "");

/** How a PNG, a JPEG and a WebP begin. Whatever else somebody calls a picture is never given to what draws them. */
const isPicture = (b: Uint8Array) => { const at = (from: number, ...bytes: number[]) => bytes.every((x, n) => b[from + n] === x); return at(0, 0x89, 0x50, 0x4e, 0x47) || at(0, 0xff, 0xd8, 0xff) || (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)); };
/** A picture somebody added, upright and on white, to be drawn again from its pixels: without what a phone writes into a photo. `draw` gives back what is kept of it. */
export async function redrawn<T>(bytes: Uint8Array, n: number, draw: (image: Sharp) => Promise<T>): Promise<T> {
  try {
    if (!isPicture(bytes)) throw new Error("format");
    return await draw(sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().flatten({ background: "#fff" }));
  } catch (e) { if (e instanceof CloudError) throw e; throw new CloudError("invalid", `Picture ${n} can’t be opened. Save it as a PNG, JPEG or WebP and start again.`); }
}
/** Sends one screen to where the backend said, and gives back its id. */
export async function stored(where: string, jpeg: Uint8Array, signal: AbortSignal): Promise<string> {
  const sent = await fetch(where, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg as never, signal });
  if (!sent.ok) throw new CloudError("server", "The screens couldn’t be saved. Try again in a minute.");
  return ((await sent.json()) as { storageId: string }).storageId;
}
/** What is stored at an address, or null when it can't be had. */
export async function fetched(url: string | null, signal?: AbortSignal): Promise<Uint8Array | null> { const r = url ? await fetch(url, { cache: "no-store", ...(signal ? { signal } : {}) }).catch(() => null) : null; return r?.ok ? new Uint8Array(await r.arrayBuffer()) : null; }
/** Keeps an answer that is paid for, so it is offered twice. */
export const twice = (store: () => Promise<unknown>) => store().catch(async (e: unknown) => { if (e instanceof CloudError && e.code !== "server") throw e; await new Promise((go) => setTimeout(go, 500)); await store(); });
