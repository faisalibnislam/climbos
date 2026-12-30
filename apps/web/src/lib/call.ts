"use client";
// Talks to this site's own server, keeps answers for a moment, and asks who is there when a change needs to be sure.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WithCouncil as Calls } from "./council-calls";

export class Problem extends Error { constructor(readonly code: string, message: string) { super(message); } }
export type Fn = keyof Calls;
export type Answer<F extends Fn> = Calls[F]["result"];

/** Shown by the app when a change needs proof that it's really them. Answers false when they close it. */
export const proof: { ask: (() => Promise<boolean>) | null } = { ask: null };

export async function call<F extends Fn>(fn: F, args: Calls[F]["args"], signal?: AbortSignal, /** The page is going away, and this has to arrive all the same. */ leaving = false): Promise<Answer<F>> {
  let response: Response;
  try { response = await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }), signal, ...(leaving ? { keepalive: true } : {}) }); } catch (e) {
    if (signal?.aborted) throw e;
    throw new Problem("offline", "You’re offline, or climbOS can’t be reached.");
  }
  const body = (await response.json().catch(() => null)) as { value?: unknown; error?: { code: string; message: string } } | null;
  if (!body || body.error) {
    const e = body?.error ?? { code: "server", message: "climbOS had a problem. Try again in a minute." };
    if (e.code === "prove" && proof.ask) { if (await proof.ask()) return await call(fn, args, signal); throw new Problem("cancelled", ""); }
    if ((e.code === "signed_out" || e.code === "second_step") && location.pathname.startsWith("/app")) location.assign(`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`);
    throw new Problem(e.code, e.message);
  }
  return body.value as Answer<F>;
}

type Entry = { value?: unknown; error?: Problem; at: number; loading?: Promise<void> };
const kept = new Map<string, Entry>(), listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const keyOf = (fn: string, args: unknown) => `${fn} ${JSON.stringify(args)}`;
function load<F extends Fn>(fn: F, args: Calls[F]["args"]) {
  const key = keyOf(fn, args), old = kept.get(key);
  if (old?.loading) return old.loading;
  // A refresh asks again before the first answer is here. Only the newest question may write, or a late old answer would undo it.
  const write = (entry: Entry) => { if (kept.get(key)?.loading === loading) { kept.set(key, entry); tell(); } };
  const loading: Promise<void> = call(fn, args).then((value) => write({ value, at: Date.now() }), (error: Problem) => write({ value: kept.get(key)?.value, error, at: Date.now() }));
  kept.set(key, { ...old, at: old?.at ?? 0, loading });
  return loading;
}
/** Answers that the server is sending along with the page. Null for one it couldn't get. */
export type Early = { fn: Fn; args: object; value: Promise<{ value: unknown } | null> }[];
/** Takes them in before anything asks. On the server this does nothing: what is kept here would be shared by everyone. */
export function seed(early: Early) {
  if (typeof window === "undefined") return;
  for (const { fn, args, value } of early) {
    const key = keyOf(fn, args);
    if (kept.has(key)) continue;
    // React's promise for something the server sends is not a whole one: its `then` gives nothing back. So it is put into one that is.
    const loading: Promise<void> = new Promise<{ value: unknown } | null>((done) => { value.then(done, () => done(null)); }).then((got) => {
      if (kept.get(key)?.loading !== loading) return;
      if (got) kept.set(key, { value: got.value, at: Date.now() }); else kept.delete(key);
      if (!got) return load(fn, args as never);
      tell();
    });
    kept.set(key, { at: 0, loading });
  }
}
/** Asks once, or takes the answer that came with the page if it is still new. For screens that keep their own copy. */
export async function first<F extends Fn>(fn: F, args: Calls[F]["args"]): Promise<Answer<F>> {
  const key = keyOf(fn, args);
  await kept.get(key)?.loading;
  const got = kept.get(key);
  return got?.value !== undefined && Date.now() - got.at < 5000 ? (got.value as Answer<F>) : await call(fn, args);
}
/** Loads again whatever is on screen from these functions. */
export function refresh(...fns: Fn[]) {
  for (const [key] of kept) if (fns.some((f) => key.startsWith(`${f} `))) {
    const space = key.indexOf(" ");
    kept.get(key)!.loading = undefined;
    void load(key.slice(0, space) as Fn, JSON.parse(key.slice(space + 1)) as never);
  }
}
/** An answer from the server, kept fresh: on return to the window, and every `every` milliseconds. */
/** How often to ask for the projects again: often while a test waits or runs, or while there is no answer yet, and seldom otherwise. */
export const whileRunning = (sites?: { running: boolean }[]) => (!sites || sites.some((s) => s.running) ? 6000 : 30_000);
export function useData<F extends Fn>(fn: F, args: Calls[F]["args"] | null, /** Milliseconds between looks, or how to tell from the newest answer. */ every?: number | ((data: Answer<F> | undefined) => number)) {
  const key = args === null ? "" : keyOf(fn, args);
  const entry = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => kept.get(key), () => undefined);
  const wait = typeof every === "function" ? every(entry?.value as Answer<F> | undefined) : every;
  useEffect(() => {
    if (!key) return;
    const again = () => { if (!document.hidden) void load(fn, JSON.parse(key.slice(fn.length + 1)) as never); };
    if (Date.now() - (kept.get(key)?.at ?? 0) > 2000) again();
    const timer = wait ? setInterval(again, wait) : undefined;
    addEventListener("focus", again);
    return () => { clearInterval(timer); removeEventListener("focus", again); };
  }, [fn, key, wait]);
  return { data: entry?.value as Answer<F> | undefined, error: entry?.value === undefined ? entry?.error : undefined };
}

/** Runs something a person asked for: whether it's going, and what went wrong. */
export function useAct() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const act = useCallback(async (work: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await work(); return true; } catch (e) {
      if (alive.current && !(e instanceof Problem && e.code === "cancelled") && !(e instanceof DOMException)) setError(e instanceof Problem ? e.message : "Something went wrong. Try again.");
      return false;
    } finally { if (alive.current) setBusy(false); }
  }, []);
  return { busy, error, setError, act };
}
