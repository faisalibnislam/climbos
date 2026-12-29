"use client";
// The Mac app shows this same web app in a window of its own. This is all the page can ask of it. In a browser `useMac` is false and nothing here runs.
import { useEffect, useState, useSyncExternalStore } from "react";
import { hostOf, type Run } from "@climbos/engine";
import type { MediaKind, Spoken } from "@climbos/engine/media";
import { call, Problem } from "./call";
import { macPlays } from "./mac-says";
import type { TeamId } from "@/screens/app";
import type { MacChatStatus } from "./chat-link";

type Asks = {
  play: { args: { server: string; gateway: string; test: unknown; signInHost: string | null }; answer: null };
  /** The test this Mac plays now, or null. From the apps whose `info` says `carriesOn`. */
  playing: { args: object; answer: string | null };
  signIn: { args: { url: string; host: string }; answer: boolean };
  signIns: { args: object; answer: string[] };
  removeSignIn: { args: { host: string }; answer: null };
  /** `pages` only from builds whose helper plays Page tests. */
  info: { args: object; answer: { version: string; chatHelper: string; pages?: boolean; /** And what is met part by part: writing, video and sound, quick looks, ideas and shelves, and versions of them. */ reads?: boolean; /** And a Competitor Battle. */ battle?: boolean; /** And the types for jobs and everyday life. */ everyday?: boolean; /** It saves a copy of a website and plays tests on one. */ copies?: boolean; /** It fills in the blanks of a Word file or a deck for each reader. */ fileBlanks?: boolean; /** It tells which Mac this is, whether a test plays on it now, and when it wakes, so the page goes on with a test that waits for it. */ carriesOn?: boolean; /** The name this Mac made up for itself, which tells it from the person’s others. */ mac?: string; /** Its helper plays newsletter and cold email tests. */ emails?: boolean; /** And search ad tests. */ ads?: boolean; /** And deck, proposal, one-pager, press release and job post tests. */ docs?: boolean; /** And email sequences, product emails, app listings, videos, AI answers, brand voices, support replies and translated pages. */ more?: boolean; /** It plays people who use a screen reader. */ screenReader?: boolean; /** It plays the second group that confirms findings. */ confirm?: boolean; /** The people of a panel are told what they remember, and leave a memory. */ panels?: boolean; /** The app has a Go menu with Back and Forward, so the page leaves ⌘[ and ⌘] to it. */ goMenu?: boolean; /** It opens a provider’s consent page in a system window. */ connect?: boolean; /** It listens to films and recordings with Apple’s own recognizer. */ hear?: boolean; /** It makes the PDF of a report. */ print?: boolean } };
  /** The sound of a film or a recording, in pieces, and at the end what was heard of it. `hear` below does all of it. */
  hear: { args: { do: "begin"; id: string; kind: MediaKind; seconds: number } | { do: "piece"; id: string; clip: number; from: number; data: string } | { do: "end" | "stop"; id: string }; answer: Heard | null };
  /** Makes a PDF of this page and asks where to save it. False when the person decides against it. */
  print: { args: { html: string; name: string }; answer: boolean };
  /** A copy of a website that this Mac saves: begun, looked at as it goes, sent to climbOS and dropped. From the apps whose `info` says `copies`. */
  copy: { args: { do: "begin"; url: string; also: string[] } | { do: "look"; copy: string; have: number } | { do: "send"; copy: string; without: number[]; to: string } | { do: "drop"; copy: string }; answer: { copy: string } | CopyLook | CopySent | { problem: string } | null };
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
/** How a copy goes, as the helper says it (KeepState in the runner). Only pages that the page doesn't have yet come with their pictures, which are JPEGs in base64. */
export type CopyLook = { stage: "saving" | "ready" | "failed" | "stopped"; now: string | null; done: number; most: number; left: number | null; pages: { n: number; url: string; title: string; picture: string }[]; asked: boolean; missed: string[]; problem: string | null; sending: number | null };
export type CopySent = { file: string; url: string; at: number; asked: boolean; pages: { url: string; title: string }[]; cut: number };
export type ChatTarget = { id: string; app: string; label: string; path: string; state: "connected" | "outdated" | "missing" | "unreadable"; note: string | null; snippet: string; /** That Claude Desktop is open now. */ running?: boolean };
export type ChatCheck = { helper: string; helperOk: boolean; helperVersion?: string; tools?: string[]; problem?: string; listening: boolean; otherApp: string | null };
/** What a Mac heard. Words come in short pieces with their times in seconds, `loudness` in LUFS. Whatever it wasn't sure of is null. */
export type Heard = { speech: { words: Spoken[]; language: string } | null; music: { bpm: number | null; key: string | null; sections: [number, number][]; loudness: number | null } | null };
type Handler = { postMessage(m: object): Promise<unknown> };
const handler = () => (window as unknown as { webkit?: { messageHandlers?: { climbos?: Handler } } }).webkit?.messageHandlers?.climbos;
const never = () => () => {};
export const useMac = () => useSyncExternalStore(never, () => handler() !== undefined, () => false);

/** What the Mac app says of itself, asked once per page load, and again after it failed to answer. Undefined until it answers, null in a browser or when it can't say. */
let infoAsked: Promise<Asks["info"]["answer"] | null> | null = null;
const askInfo = () => (infoAsked ??= askMac("info", {}).then((i) => i, () => { infoAsked = null; return null; }));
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
/** Whether the Mac app around this page does something. An older one never said so, and a browser has no say. */
export const macDoes = async (what: "hear" | "print"): Promise<boolean> => typeof window !== "undefined" && handler() !== undefined && (await askInfo())?.[what] === true;

/** One message to the app holds this many letters: 384 kB of sound. */
const PIECE = 512 * 1024;
const base64 = (b: Blob) => new Promise<string>((done, no) => { const r = new FileReader(); r.onload = () => { const s = r.result as string; done(s.slice(s.indexOf(",") + 1)); }; r.onerror = () => no(r.error); r.readAsDataURL(b); });
/** Has this Mac listen to the clips of one file. Null in a browser, in an older app, and when it can’t: then the paid service does it all, as before. Stopping it by the signal throws the signal’s reason. */
export async function hear(kind: MediaKind, seconds: number, clips: { from: number; blob: Blob }[], on: { signal: AbortSignal; progress(p: number, what: string): void }): Promise<Heard | null> {
  if (!(await macDoes("hear"))) return null;
  const { signal } = on, id = crypto.randomUUID(), stop = () => void askMac("hear", { do: "stop", id }).catch(() => {});
  // It counts for the last nine tenths. Handing over takes no time to speak of.
  const told = (e: Event) => { const { id: of, p, what } = (e as CustomEvent<{ id: string; p: number; what: string }>).detail; if (of === id && !signal.aborted) on.progress(0.1 + 0.9 * p, what); };
  signal.throwIfAborted();
  const over = new Promise<never>((_, no) => signal.addEventListener("abort", () => { stop(); no(signal.reason); }, { once: true }));
  over.catch(() => {});
  addEventListener("climbos-hear", told);
  try {
    return await Promise.race([over, (async () => {
      on.progress(0, "Listening on this Mac");
      const { soundOf } = await import("./prepare/sound");
      await askMac("hear", { do: "begin", id, kind, seconds });
      for (const [clip, { from, blob }] of clips.entries()) {
        const sound = await soundOf(blob);
        if (!sound) throw new Error("A clip has no sound");
        const data = await base64(sound);
        for (let at = 0; at < data.length; at += PIECE) { signal.throwIfAborted(); await askMac("hear", { do: "piece", id, clip, from, data: data.slice(at, at + PIECE) }); }
        on.progress((0.1 * (clip + 1)) / clips.length, "Listening on this Mac");
      }
      return await askMac("hear", { do: "end", id });
    })()]);
  } catch { signal.throwIfAborted(); stop(); return null; } finally { removeEventListener("climbos-hear", told); }
}

/** Plays a test on this Mac: a new one, or one that stopped when a Mac went to sleep. climbOS notes which Mac has it once it plays. When the app refuses it, it goes back at once, so it can be tried again without waiting a minute. */
export async function playHere(team: TeamId, uuid: string) {
  const info = await askInfo(), mac = info?.mac, { test, gateway } = await call("runs.take", { team, uuid, plays: macPlays(info), ...(mac ? { mac } : {}) }), { setup } = JSON.parse(test.body) as Run;
  try { await askMac("play", { server: location.origin, gateway, test, signInHost: setup.signedIn ? hostOf(setup.url) : null }); } catch (e) {
    await fetch("/api/lease", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn: "runs.letGo", args: { uuid, lease: test.lease, paused: false } }) }).catch(() => {});
    throw e;
  }
}
/** Websites the person signed in to on this Mac. Null outside the Mac app. */
export function useMacSignIns() {
  const mac = useMac(), [hosts, setHosts] = useState<string[] | null>(null), [turn, setTurn] = useState(0);
  useEffect(() => { if (mac) void askMac("signIns", {}).then(setHosts, () => setHosts([])); }, [mac, turn]);
  return { hosts, again: () => setTurn((n) => n + 1) };
}

/** What the Mac app's menus ask of the page. */
export type Command = "new" | "find" | "settings" | "export" | "again" | "overview" | "findings" | "visitors" | "pages" | "grade" | "compare" | /* From versions before 1.9. */ "groups" | "technical";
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
    const info = await askInfo(), mac = info?.mac, r = await call("chat.tool", { team, app, tool, args, plays: macPlays(info), ...(mac ? { mac } : {}) });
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
