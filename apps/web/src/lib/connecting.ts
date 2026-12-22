"use client";
// Connecting an account from the Mac app. Google or Meta asks in a system window while this page stays, so nothing typed here is lost.
// It is kept outside the Accounts page: the person may leave that page meanwhile, and finds how it went when they come back.
import { useEffect, useSyncExternalStore } from "react";
import { refresh, Problem } from "./call";
import { homeOf, type Provider } from "./connect";
import { askMac } from "./mac";

type Connecting = { provider: Provider; doing: string; /** Set while the window is open. */ url?: string; /** What the app said to a second Connect, and where that was pressed. */ said?: { provider: Provider; text: string } };
let now: Connecting | null = null, end: URLSearchParams | null = null, read = false;
const heard = new Set<() => void>(), tell = () => { for (const h of heard) h(); }, hear = (h: () => void) => { heard.add(h); return () => { heard.delete(h); }; };
const set = (next: Connecting | null) => { now = next; tell(); };

export const connecting = () => now;
/** How the last one ended, in the words the address has when a browser comes back from the provider. */
export const ended = () => end;
export const forget = () => { if (end) { end = null; tell(); } };
export const useConnecting = () => useSyncExternalStore(hear, connecting, connecting);
export const useEnded = () => useSyncExternalStore(hear, ended, ended);
/** Whether the Accounts page has said how it ended, so that the note on other pages needn't. */
export const wasRead = () => read;
/** For the Accounts page: notes that it says how it ended, and forgets that once the page is left. Not when React only draws it again. */
let leaving: ReturnType<typeof setTimeout> | undefined;
export function useReadHere() {
  const ended = useEnded();
  useEffect(() => { if (ended) read = true; }, [ended]);
  useEffect(() => { clearTimeout(leaving); return () => { leaving = setTimeout(() => { if (read) forget(); }); }; }, []);
}

/** Has the cloud finish what the app's answer holds, and returns how it went. */
async function finish(answer: string, home: string): Promise<URLSearchParams> {
  const { pathname, searchParams: q } = new URL(answer, "https://climbos.app");
  if (pathname !== "/link/finish") return q;
  set({ ...now!, url: undefined, said: undefined, doing: `Finishing with ${home}…` });
  try {
    const r = await fetch("/link/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: q.get("state"), code: q.get("code") }) }), { to } = (r.ok ? await r.json() : {}) as { to?: string };
    if (to) return to.startsWith("/sign-in") ? new URLSearchParams({ problem: "session" }) : new URL(to, "https://climbos.app").searchParams;
  } catch { /* said below */ }
  return new URLSearchParams({ problem: "offline" });
}

/** Opens the window and waits until it closes. While one is open, another Connect only brings it forward, without using up a start. */
export async function connectOnMac(provider: Provider, begin: () => Promise<string>): Promise<void> {
  if (now) {
    if (!now.url) return;
    try { await askMac("connect", { url: now.url }); } catch (e) { if (now) set({ ...now, said: { provider, text: e instanceof Problem ? e.message : "The window to connect an account is already open." } }); }
    return;
  }
  const home = homeOf(provider);
  end = null; read = false; set({ provider, doing: `Opening ${home}…` });
  try {
    const url = await begin();
    set({ provider, url, doing: `Waiting for you in ${home}’s window…` });
    const answer = await askMac("connect", { url });
    if (answer !== null) { end = await finish(answer, home); refresh("connections.list", "teams.history"); }
  } finally { set(null); }
}
