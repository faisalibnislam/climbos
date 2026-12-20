"use client";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Button, ButtonLink, Empty, Icon, Notice } from "./kit";

/** A page this person can't open. */
export const Blocked = ({ text, children }: { text: string; children?: ReactNode }) => <Empty icon="lock" title="This isn’t yours to open" text={text}>{children ?? <ButtonLink kind="primary" href="/app">Back to Home</ButtonLink>}</Empty>;
export const Failed = ({ text, onAgain }: { text: string; onAgain?: () => void }) => <Notice text={text}>{onAgain && <button type="button" onClick={onAgain} className="shrink-0 rounded-tiny font-medium underline underline-offset-2">Try again</button>}</Notice>;
/** The customer list can't be reached, so this is an earlier copy. */
export const Stale = ({ at, onNow }: { at: number; onNow?: () => void }) => (
  <div role="status" className="flex min-h-9 shrink-0 items-center gap-2 border-b border-line-2 bg-surface-2 px-gutter py-1.5 text-meta text-fg-2"><Icon name="clock" size={12} /><span className="flex-1">The customer list isn’t answering. This is what climbOS last saw, at {new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(at)}. Trying again…</span>{onNow && <Button size="small" onClick={onNow}>Try now</Button>}</div>
);
export function useOnline() {
  const [on, setOn] = useState(true);
  useEffect(() => { const read = () => setOn(navigator.onLine); read(); addEventListener("online", read); addEventListener("offline", read); return () => { removeEventListener("online", read); removeEventListener("offline", read); }; }, []);
  return on;
}
/** Mounted once in the shell. */
export const OfflineBar = () => useOnline() ? null : <div role="status" className="flex min-h-9 shrink-0 items-center gap-2 bg-amber-soft px-gutter py-1.5 text-amber"><Icon name="triangle-exclamation" size={13} />You’re offline. What you see may be old, and changes are off until you’re back.</div>;
