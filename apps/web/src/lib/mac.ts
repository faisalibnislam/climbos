"use client";
// The Mac app shows this same web app in a window of its own. This is all the page can ask of it. In a browser `useMac` is false and nothing here runs.
import { useEffect, useState, useSyncExternalStore } from "react";
import { hostOf, type Run } from "@climbos/engine";
import { call, Problem } from "./call";
import type { TeamId } from "@/screens/app";

type Asks = {
  play: { args: { server: string; gateway: string; test: unknown; signInHost: string | null }; answer: null };
  signIn: { args: { url: string; host: string }; answer: boolean };
  signIns: { args: object; answer: string[] };
  removeSignIn: { args: { host: string }; answer: null };
  info: { args: object; answer: { version: string; chatHelper: string } };
  /** Adds climbOS to a chat app's own settings on this Mac. Older app versions don't know it. */
  connectChat: { args: { app: "claude" }; answer: boolean };
};
type Handler = { postMessage(m: object): Promise<unknown> };
const handler = () => (window as unknown as { webkit?: { messageHandlers?: { climbos?: Handler } } }).webkit?.messageHandlers?.climbos;
const never = () => () => {};
export const useMac = () => useSyncExternalStore(never, () => handler() !== undefined, () => false);

export async function askMac<K extends keyof Asks>(name: K, args: Asks[K]["args"]): Promise<Asks[K]["answer"]> {
  const mac = handler();
  if (!mac) throw new Problem("mac", "Open climbOS on your Mac for this.");
  try { return (await mac.postMessage({ name, args })) as Asks[K]["answer"]; } catch (e) { throw new Problem("mac", e instanceof Error ? e.message : String(e)); }
}
/** Plays a test on this Mac: a new one, or one that stopped when a Mac went to sleep. */
export async function playHere(team: TeamId, uuid: string) {
  const { test, gateway } = await call("runs.take", { team, uuid }), { setup } = JSON.parse(test.body) as Run;
  await askMac("play", { server: location.origin, gateway, test, signInHost: setup.signedIn ? hostOf(setup.url) : null });
}
/** Websites the person signed in to on this Mac. Null outside the Mac app. */
export function useMacSignIns() {
  const mac = useMac(), [hosts, setHosts] = useState<string[] | null>(null), [turn, setTurn] = useState(0);
  useEffect(() => { if (mac) void askMac("signIns", {}).then(setHosts, () => setHosts([])); }, [mac, turn]);
  return { hosts, again: () => setTurn((n) => n + 1) };
}

/** What the Mac app's menus ask of the page. */
export type Command = "new" | "find" | "settings" | "export" | "again" | "overview" | "findings" | "visitors" | "groups" | "technical" | "compare";
export function onCommand(work: (c: Command) => void) {
  const hear = (e: Event) => work((e as CustomEvent<Command>).detail);
  addEventListener("climbos", hear);
  return () => removeEventListener("climbos", hear);
}
type ChatStart = { url?: string; visitors?: number; mode?: "blind" | "motivation" | "task"; task?: string; devices?: "mixed" | "desktop" | "phone"; visitor_set?: string; visitor_sets?: string[] };
/** A chat app on this Mac asked for a test and will play the visitors itself. Answers null when it started, or why it couldn't. */
export async function startForChat(team: TeamId, sets: { id: string; name: string }[], app: string, a: ChatStart): Promise<{ problem: string } | { uuid: string }> {
  try {
    const find = (name: string | undefined) => { const wanted = name?.trim().toLowerCase(); return wanted ? sets.find((s) => s.name.toLowerCase() === wanted) : sets[0]; };
    const names = Array.isArray(a.visitor_sets) ? a.visitor_sets.map(String).filter(Boolean) : [], chosen = names.length > 1 ? names.map(find) : [find(a.visitor_set ?? names[0])];
    if (chosen.some((s) => !s)) return { problem: `There is no visitor set with that name. The sets are: ${sets.map((s) => s.name).join("; ")}.` };
    const common = { team, chat: app, url: String(a.url ?? ""), mode: a.mode, task: a.task, devices: a.devices, count: Math.min(50, Math.max(1, Math.round(Number(a.visitors ?? 3)) || 3)) };
    // An audience test: one test per group, played one after another. The chat app gets the next one from next_job.
    const first = chosen.length > 1 ? (await call("tests.startAudiences", { ...common, sets: chosen.map((s) => s!.id) })).runs[0]! : (await call("tests.start", { ...common, place: "mac", set: chosen[0]!.id })).uuid;
    await playHere(team, first);
    return { uuid: first };
  } catch (e) { return { problem: e instanceof Problem ? e.message : "climbOS had a problem. Try again in a minute." }; }
}

export type ChatAnswer = { text: string; images?: string[]; isError?: boolean; /** The test was handed to this Mac and its first question follows from the helper. */ played?: string };
/** next_job and submit_job from a chat app, as the Mac app passes them on. A waiting test is played here. */
export async function chatTool(team: TeamId, app: string, tool: string, args: Record<string, unknown>): Promise<ChatAnswer> {
  try {
    const r = await call("chat.tool", { team, app, tool, args });
    if (!r.play) return r;
    await playHere(team, r.play);
    return { text: r.text, played: r.play };
  } catch (e) { return { text: e instanceof Problem ? e.message : "climbOS had a problem. Call next_job again in a minute.", isError: true }; }
}
/** A chat app spoke to this Mac: Settings shows when. */
export const chatSeen = (team: TeamId, app: string) => call("localMcp.seen", { team, app }).catch(() => undefined);
