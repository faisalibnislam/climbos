"use client";
// The check that a person asks, by Cloudflare Turnstile. Most people see nothing: it shows itself only when it needs a click. Without its keys on the server there is no check.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "@/lib/call";

type Turnstile = { render: (box: HTMLElement, o: Record<string, unknown>) => string; reset: (id: string) => void; remove: (id: string) => void };
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<Turnstile> | null = null;
const load = () => (loading ??= new Promise<Turnstile>((done, lost) => {
  const s = document.createElement("script");
  s.src = SCRIPT; s.async = true;
  s.onload = () => done((window as unknown as { turnstile: Turnstile }).turnstile);
  s.onerror = () => { loading = null; s.remove(); lost(new Error("Turnstile didn't load")); };
  document.head.append(s);
}));

/** Starts once `on`, so a page that only might need it loads nothing from Cloudflare. `box` goes where the check may show. `ready` is false while an answer is still to come. After each use, `spent` asks for a new one, since an answer works once. */
export function usePersonCheck(on: boolean) {
  const [key, setKey] = useState<string | null>(null), [asked, setAsked] = useState(false), [answer, setAnswer] = useState<string | null>(null), [at, setAt] = useState<HTMLDivElement | null>(null), id = useRef<string | null>(null);
  useEffect(() => { if (on && !asked) call("bots.key", undefined).then((r) => setKey(r.key), () => {}).finally(() => setAsked(true)); }, [on, asked]);
  useEffect(() => {
    if (!key || !at) return;
    let gone = false;
    load().then((t) => { if (!gone) id.current = t.render(at, { sitekey: key, appearance: "interaction-only", size: "flexible", callback: setAnswer, "expired-callback": () => setAnswer(null), "error-callback": () => setAnswer(null) }); }, () => {});
    return () => { gone = true; if (id.current) void load().then((t) => t.remove(id.current!)).catch(() => {}); id.current = null; };
  }, [key, at]);
  const spent = useCallback(() => { setAnswer(null); const was = id.current; if (was) void load().then((t) => t.reset(was)).catch(() => {}); }, []);
  return { box: <div ref={setAt} />, answer, ready: asked && (!key || Boolean(answer)), spent };
}
