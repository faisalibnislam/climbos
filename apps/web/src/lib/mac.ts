"use client";
// The Mac app shows this same web app in a window of its own. This is all the page can ask of it. In a browser `useMac` is false and nothing here runs.
import { useEffect, useState, useSyncExternalStore } from "react";
import { hostOf, type Run } from "@climbos/engine";
import { call, Problem } from "./call";
import type { TeamId } from "@/screens/app";
import type { MacChatStatus } from "./chat-link";

type Asks = {
  play: { args: { server: string; gateway: string; test: unknown; signInHost: string | null }; answer: null };
  signIn: { args: { url: string; host: string }; answer: boolean };
  signIns: { args: object; answer: string[] };
  removeSignIn: { args: { host: string }; answer: null };
  /** `pages` only from builds whose helper plays Page tests. */
  info: { args: object; answer: { version: string; chatHelper: string; pages?: boolean; /** Its helper plays newsletter and cold email tests. */ emails?: boolean; /** And search ad tests. */ ads?: boolean; /** And deck, proposal, one-pager, press release and job post tests. */ docs?: boolean; /** And email sequences, product emails, app listings, videos, AI answers, brand voices, support replies and translated pages. */ more?: boolean; /** It plays people who use a screen reader. */ screenReader?: boolean; /** It plays the second group that confirms findings. */ confirm?: boolean; /** The people of a panel are told what they remember, and leave a memory. */ panels?: boolean; /** The app has a Go menu with Back and Forward, so the page leaves ⌘[ and ⌘] to it. */ goMenu?: boolean; /** It opens a provider’s consent page in a system window. */ connect?: boolean } };
  /** Opens the page where Google or Meta asks for access to an account in a system window, since Google refuses one inside an app. Answers when that window closes: null when the person closed it, or else where a browser would go next, /link/finish or Settings with a problem. lib/connecting.ts does the rest. */
  connect: { args: { url: string }; answer: string | null };
  /** Adds climbOS to a chat app's own settings on this Mac. 1.7.0 answers true and knows only `{ app: "claude" }`. */
  connectChat: { args: { app: "claude" } | { target: string }; answer: boolean | { path: string; backup: string | null; label: string; how?: "cli" | "file" | "unchanged"; state?: ChatTarget["state"] } };
  /** Every chat app settings file on this Mac, and whether climbOS is in it. From 1.7.1. */
  chatTargets: { args: object; answer: ChatTarget[] };
  /** Which chat apps called and when, and what a chat test waits for. From 1.7.1. */
  chatStatus: { args: object; answer: MacChatStatus };
  /** The apps that open this chat app (Claude, and launchers of Claude profiles); `best` marks those of profiles with climbOS. From 1.7.1. */
  chatOpeners: { args: { app: string }; answer: { id: string; name: string; best: boolean }[] };
  /** Opens one of them, or the only one. The name of what opened, or null. From 1.7.1. */
  openChat: { args: { app: string; opener?: string }; answer: string | boolean | null };
  /** Starts the helper as a chat app would, and checks that this copy of climbOS is the one listening. From 1.7.1. */
  checkChat: { args: object; answer: ChatCheck };
};
export type ChatTarget = { id: string; app: string; label: string; path: string; state: "connected" | "outdated" | "missing" | "unreadable"; note: string | null; snippet: string; /** That Claude Desktop is open now. */ running?: boolean };
export type ChatCheck = { helper: string; helperOk: boolean; helperVersion?: string; tools?: string[]; problem?: string; listening: boolean; otherApp: string | null };
type Handler = { postMessage(m: object): Promise<unknown> };
const handler = () => (window as unknown as { webkit?: { messageHandlers?: { climbos?: Handler } } }).webkit?.messageHandlers?.climbos;
const never = () => () => {};
export const useMac = () => useSyncExternalStore(never, () => handler() !== undefined, () => false);

/** What the Mac app says of itself, asked once per page load. Undefined until it answers, null in a browser or when it can't say. */
let infoAsked: Promise<Asks["info"]["answer"] | null> | null = null;
const askInfo = () => (infoAsked ??= askMac("info", {}).then((i) => i, () => null));
export function useMacInfo() {
  const mac = useMac(), [info, setInfo] = useState<Asks["info"]["answer"] | null | undefined>(undefined);
  useEffect(() => { if (!mac) return; void askInfo().then(setInfo); }, [mac]);
  return mac ? info : null;
}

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
    const info = await askInfo();
    const common = { team, chat: app, macScreenReader: info?.screenReader === true || undefined, url: String(a.url ?? ""), mode: a.mode, task: a.task, devices: a.devices, count: Math.min(50, Math.max(1, Math.round(Number(a.visitors ?? 3)) || 3)) };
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
/** check_connection from a chat app: proves the chain from the chat app through this Mac to climbOS's servers, and that the switches allow it. Starts nothing. */
export async function chatCheck(team: TeamId, app: string): Promise<ChatAnswer> {
  try {
    const s = await call("localMcp.status", { team });
    if (!s.on) return { text: "climbOS is open on this Mac and signed in, but local MCP isn’t on for you in this team. climbOS staff can turn it on in Admin.", isError: true };
    await call("localMcp.seen", { team, app });
    const waiting = s.waiting ? ` ${s.waiting === 1 ? "1 piece of work waits" : `${s.waiting} pieces of work wait`} for you: call next_job to do it.` : " Nothing is waiting right now.";
    return { text: `CONNECTED. ${app} reaches climbOS on this Mac, which is signed in and may hand you work on the person’s own plan.${s.canStart ? "" : " They are a viewer in this team, so they can’t start tests."}${waiting} Nothing was started and no credit was used.` };
  } catch (e) { return { text: `climbOS on this Mac couldn’t reach its servers: ${e instanceof Problem ? e.message : "try again in a minute."}`, isError: true }; }
}
