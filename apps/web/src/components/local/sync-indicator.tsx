"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ago, syncLabel, type SyncState, type SyncTone } from "@/lib/local-sync-label";
import { useVisiblePoll } from "@/lib/visible-poll";

// The Mac app's sync status in the sidebar (docs/Plan.md 10.5): always
// visible, written out in words, with a details panel and Retry. It asks the
// app's engine (/__climbos/sync) every two seconds while the window is
// visible (not while it is minimised or hidden). Mac app only.

/** The climbOS cloud relay's status, as the engine reports it. */
export type CloudStatus = { ok: boolean; lastOk: number | null; error: string | null };

export type SyncInfo = {
  state: SyncState;
  pending: number;
  teammates: number;
  teammatesOnline: number;
  isSender: boolean;
  /** The climbOS cloud relay, always used alongside the local network. */
  cloud?: CloudStatus;
};

export const DOT: Record<SyncTone, string> = { good: "bg-leaf", busy: "bg-blue", warn: "bg-amber", bad: "bg-red", quiet: "bg-fg-3" };
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The cloud relay in words, for the sync details and Admin › Devices. */
export function describeCloud(cloud: CloudStatus | undefined, now: number): { text: string; detail: string; tone: SyncTone } {
  if (!cloud) return { text: "Not set up", detail: "This Mac isn't using the climbOS cloud.", tone: "quiet" };
  if (cloud.ok) return { text: "Connected", detail: `Last reached ${ago(now - (cloud.lastOk ?? now))}. Work reaches Macs that aren't on this network.`, tone: "good" };
  if (cloud.error) return { text: "Can't connect", detail: `${cloud.lastOk ? `Last reached ${ago(now - cloud.lastOk)}. ` : ""}Macs on this network still sync; climbOS keeps trying.`, tone: "warn" };
  return { text: "Connecting", detail: "Reaching the climbOS cloud.", tone: "busy" };
}

/** What to say, given the engine's state and who's online. */
export function describeSync(info: SyncInfo, now: number): { text: string; detail: string; tone: SyncTone; retry: boolean } {
  if (info.teammates === 0) {
    // Say so when the cloud relay can't be reached, even with no teammates yet.
    if (info.cloud && !info.cloud.ok && info.cloud.error) return { text: "Cloud sync can't connect", detail: "Your work is saved on this Mac. climbOS keeps trying the cloud in the background.", tone: "warn", retry: true };
    return { text: "Only this Mac", detail: "Add a teammate's Mac in Admin › Devices to share your work.", tone: "quiet", retry: false };
  }
  // The cloud relay keeps teammates in sync when they aren't on this network.
  if (info.cloud?.ok && info.state.kind !== "retrying") {
    const via = info.teammatesOnline > 0 ? `${plural(info.teammatesOnline, "teammate")} nearby and the climbOS cloud` : "the climbOS cloud";
    if (info.pending > 0) return { text: `Syncing ${plural(info.pending, "change")}`, detail: `Sending through ${via}.`, tone: "busy", retry: false };
    return { text: `Synced · ${ago(now - (info.cloud.lastOk ?? now))}`, detail: `Up to date through ${via}.`, tone: "good", retry: false };
  }
  if (info.teammatesOnline === 0) {
    return info.pending > 0
      ? { text: `No teammates online · ${plural(info.pending, "change")} waiting`, detail: "Saved on this Mac. They're sent when a teammate's Mac is on this network.", tone: "warn", retry: true }
      : { text: "No teammates online", detail: "Everything made here has reached your team.", tone: "quiet", retry: true };
  }
  const base = syncLabel(info.state, now);
  if (info.state.kind === "synced") return { text: `Synced with ${plural(info.teammatesOnline, "teammate")} · ${ago(now - info.state.at)}`, detail: base.detail, tone: "good", retry: false };
  return { text: base.text, detail: base.detail, tone: base.tone, retry: base.action === "retry" };
}

export function LocalSyncIndicator() {
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const box = useRef<HTMLDivElement>(null);

  const last = useRef("");
  useVisiblePoll(async () => {
    setNow(Date.now());
    const r = await fetch("/__climbos/sync", { cache: "no-store" }).catch(() => null);
    if (!r?.ok) return;
    const text = await r.text();
    // Only a changed answer re-renders with new facts (the "· 5 s ago" text follows `now`).
    if (text === last.current) return;
    last.current = text;
    setInfo(JSON.parse(text) as SyncInfo);
  }, 2000);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  if (!info) return null;
  const d = describeSync(info, now);
  return (
    <div ref={box} className="relative w-full min-w-0 px-2 pb-1 [[data-compact]_&]:hidden">
      {open && (
        <div role="dialog" aria-label="Sync details" className="absolute bottom-full left-2 z-30 mb-2 w-72 rounded-control border border-line-2 bg-surface p-3 shadow-md">
          <p className="text-section-title text-fg">{d.text}</p>
          <p className="mt-0.5 text-meta text-fg-2">{d.detail}</p>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-meta">
            <dt className="text-fg-2">Changes waiting to send</dt>
            <dd className="text-fg tabular-nums">{info.pending.toLocaleString("en-US")}</dd>
            <dt className="text-fg-2">Teammates online</dt>
            <dd className="text-fg tabular-nums">
              {info.teammatesOnline} of {info.teammates}
            </dd>
            <dt className="text-fg-2">climbOS cloud</dt>
            <dd className="text-fg">{describeCloud(info.cloud, now).text}</dd>
            <dt className="text-fg-2">Sends scheduled work</dt>
            <dd className="text-fg">{info.isSender ? "This Mac" : "Another Mac"}</dd>
          </dl>
          <div className="mt-3 flex gap-2">
            {d.retry && (
              <button
                type="button"
                onClick={() => void fetch("/__climbos/sync/retry", { method: "POST", body: "{}" })}
                className="inline-flex h-8 flex-1 items-center justify-center rounded-control bg-lime text-ui font-medium text-lime-ink hover:bg-lime-hover"
              >
                Retry now
              </button>
            )}
            <Link href="/admin/devices" className="inline-flex h-8 flex-1 items-center justify-center rounded-control border border-line-2 text-ui text-fg hover:bg-hover">
              Devices
            </Link>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-meta text-fg-2 hover:bg-hover hover:text-fg"
      >
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[d.tone]} ${d.tone === "busy" ? "animate-pulse" : ""}`} />
        <span className="truncate">{d.text}</span>
      </button>
    </div>
  );
}
