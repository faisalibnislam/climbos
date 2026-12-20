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
type ChatStart = { url?: string; visitors?: number; mode?: "blind" | "motivation" | "task"; task?: string; devices?: "mixed" | "desktop" | "phone"; visitor_set?: string };
/** A chat app on this Mac asked for a test and will play the visitors itself. Answers null when it started, or why it couldn't. */
export async function startForChat(team: TeamId, sets: { id: string; name: string }[], app: string, a: ChatStart): Promise<{ problem: string } | { uuid: string }> {
  try {
    const wanted = a.visitor_set?.trim().toLowerCase(), set = wanted ? sets.find((s) => s.name.toLowerCase() === wanted) : sets[0];
    if (!set) return { problem: `There is no visitor set with that name. The sets are: ${sets.map((s) => s.name).join("; ")}.` };
    const run = await call("tests.start", { team, place: "mac", chat: app, url: String(a.url ?? ""), mode: a.mode, task: a.task, devices: a.devices, set: set.id, count: Math.min(10, Math.max(1, Math.round(Number(a.visitors ?? 3)) || 3)) });
    await playHere(team, run.uuid);
    return { uuid: run.uuid };
  } catch (e) { return { problem: e instanceof Problem ? e.message : "climbOS had a problem. Try again in a minute." }; }
}
