"use client";

// The owner's rule: any wait over 0.5 s shows a bar, what is happening and what is slow. Pages show their own bars
// for jobs and long waits (components/progress.tsx), but many presses only turn their button into a spinner, and some
// show nothing while the data layer answers. This is the safety net for all of them, mounted once in each shell:
//
// - It watches what a person starts: a press or a key in the page, then the requests that begin within 1.5 s of it
//   (window.fetch; background polling that nobody started is ignored), and buttons or forms that say they're busy
//   (`data-pending`, `aria-busy`, which Button and SubmitButton set).
// - Once such a wait passes 0.5 s and nothing else on the page already shows a progress bar, a small card appears at
//   the top of the window: a moving bar, the action in words (the pressed control's label, e.g. "Pause…"), and after
//   3 s what it's still waiting for and for how long.
// - It never blocks anything (no pointer events) and goes as soon as the wait ends.
import { useEffect, useRef, useState } from "react";
import { ProgressBar } from "./progress";

const SHOW_AFTER_MS = 500;
const SLOW_AFTER_MS = 3000;
const STARTED_BY_PRESS_MS = 1500;
/** Requests that are the app's own plumbing, not a wait anyone started. */
const IGNORED = /\/__climbos\/(client-log|startup|session|perf)|\/auth\/v1\/user|sentry|\/realtime\//;

type Wait = { id: number; what: string; url: string; at: number };

const words = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60);

/** The label of the control a person pressed or typed in. */
function labelOf(target: EventTarget | null): string {
  if (!(target instanceof Element)) return "";
  const el = target.closest("button, [role='button'], [role='tab'], [role='menuitem'], [role='option'], a[href], input, textarea, [role='combobox'], [role='switch'], [role='checkbox']");
  if (!el) return "";
  const aria = el.getAttribute("aria-label");
  if (aria) return words(aria);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const label = el.labels?.[0]?.innerText || el.placeholder || el.name;
    return label ? words(label) : "";
  }
  return words((el as HTMLElement).innerText || el.textContent || "");
}

/** What a request is waiting for, in words: the data it reads or the action it runs. */
export function slowPart(url: string): string {
  try {
    const u = new URL(url, "http://x");
    const rpc = /\/rest\/v1\/rpc\/([\w-]+)/.exec(u.pathname);
    if (rpc) return rpc[1].replace(/_/g, " ");
    const table = /\/rest\/v1\/([\w-]+)/.exec(u.pathname);
    if (table) return `reading ${table[1].replace(/_/g, " ")}`;
    if (/\/storage\/v1\//.test(u.pathname)) return "a file";
    if (u.pathname.startsWith("/__climbos/")) return u.pathname.slice("/__climbos/".length).replace(/[/_-]+/g, " ");
    return u.hostname && u.hostname !== "x" ? u.hostname : "this Mac";
  } catch {
    return "this Mac";
  }
}

const clock = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/** Busy controls on the page (not ours), with their labels. */
function busyControls(): string[] {
  const out: string[] = [];
  document.querySelectorAll<HTMLElement>("[data-pending], button[aria-busy='true'], form[aria-busy='true']").forEach((el) => {
    if (el.closest("[data-activity]") || !el.isConnected || el.getClientRects().length === 0) return;
    out.push(words(el.getAttribute("aria-label") || el.innerText || el.textContent || ""));
  });
  return out;
}

/** Whether the page already shows its own progress bar in view (then this card stays away). A bar that's scrolled away,
 *  folded or hidden doesn't tell anyone anything, and a meter isn't a wait, so neither counts. */
function pageShowsBar(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>("[role='progressbar']")) {
    if (el.closest("[data-activity], [hidden], [aria-hidden='true'], [inert]")) continue;
    // A meter drawn as a progress bar (disk used, budget spent: a value, not busy) isn't a wait.
    if (el.getAttribute("aria-busy") !== "true" && el.hasAttribute("aria-valuenow")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > window.innerHeight) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    return true;
  }
  return false;
}

export function PendingActivity() {
  const waits = useRef(new Map<number, Wait>());
  const lastPress = useRef<{ at: number; what: string }>({ at: -Infinity, what: "" });
  const busySince = useRef<{ at: number; what: string } | null>(null);
  const [shown, setShown] = useState<{ what: string; slow: string | null; ms: number } | null>(null);

  useEffect(() => {
    let seq = 0;
    const realFetch = window.fetch;
    const onPress = (e: Event) => {
      if (e.target instanceof Element && e.target.closest("[data-activity]")) return;
      lastPress.current = { at: performance.now(), what: labelOf(e.target) };
    };
    // Requests started soon after a press are that press's wait.
    const tracked: typeof fetch = function (this: unknown, input, init) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const press = lastPress.current;
      if (IGNORED.test(url) || performance.now() - press.at > STARTED_BY_PRESS_MS) return realFetch.call(this ?? window, input, init);
      const id = ++seq;
      waits.current.set(id, { id, what: press.what, url, at: performance.now() });
      return realFetch.call(this ?? window, input, init).finally(() => waits.current.delete(id));
    };
    window.fetch = tracked;
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onPress, true);
    const timer = window.setInterval(() => {
      const now = performance.now();
      const busy = busyControls();
      if (busy.length && !busySince.current) busySince.current = { at: now, what: busy[0] };
      if (!busy.length) busySince.current = null;
      const oldest = [...waits.current.values()].sort((a, b) => a.at - b.at)[0];
      const since = Math.min(oldest?.at ?? Infinity, busySince.current?.at ?? Infinity);
      const ms = now - since;
      if (!Number.isFinite(since) || ms < SHOW_AFTER_MS || pageShowsBar()) {
        setShown((s) => (s ? null : s));
        return;
      }
      const what = busySince.current?.what || oldest?.what || "Working";
      const slow = ms >= SLOW_AFTER_MS ? (oldest ? slowPart(oldest.url) : null) : null;
      setShown({ what, slow, ms });
    }, 200);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onPress, true);
      if (window.fetch === tracked) window.fetch = realFetch;
    };
  }, []);

  if (!shown) return null;
  const what = shown.what.replace(/[.…]+$/, "");
  return (
    <div
      data-activity
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed left-1/2 top-[calc(var(--sticky-top,0px)+12px)] z-[70] flex w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2.5 shadow-md print:hidden"
    >
      <ProgressBar label={`${what}…`} />
      <p className="truncate text-meta text-fg">{what}…</p>
      {shown.slow ? (
        <p className="truncate text-meta text-fg-2">
          Still waiting for {shown.slow} · <span className="tnum">{clock(shown.ms)}</span>
        </p>
      ) : null}
    </div>
  );
}
