"use client";

import { desktopBridge } from "@/lib/desktop/bridge";
import { Popover } from "@base-ui/react/popover";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconChevronLeft, IconCircleCheck, IconCirclePause, IconCloudSlash, IconSync, type IconProps } from "@/components/icons";
import { Button } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { DropdownMenu, MenuItem } from "@/components/ui/menu";
import { buttonClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import {
  ago,
  bytes,
  clockTime,
  countsSentence,
  headline,
  iconView,
  lasted,
  macLine,
  pausedUntil,
  percentOf,
  pollMs,
  type IconView,
  type SyncCenterStatus,
  type SyncConflict,
  type SyncItem,
  type Transfer,
  type TypeCount,
} from "@/lib/sync-center";
import { useVisiblePoll } from "@/lib/visible-poll";
import { requestRefresh } from "@/lib/data-changed";

// The Mac app's sync center (owner, 2026-12-01): an icon beside the bell with
// the sync state and a count, and a popup with team data sync, downloads, and
// (once they exist) the cloud backup and shared work. It asks the engine
// (/__climbos/sync/status) only while the window is visible: every second
// while syncing, every 2 s while open, then every 15 to 30 s when idle. Both
// interfaces render it (the desktop bundle reuses the sidebar); it calls the
// engine directly, so it has no server actions to twin. Mac app only.

type Answer<T> = { ok: true; body: T } | { ok: false; message: string };

async function call<T>(path: string, body?: unknown): Promise<Answer<T>> {
  try {
    const r = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    const data = (await r.json().catch(() => ({}))) as T & { message?: string };
    if (!r.ok) return { ok: false, message: data.message ?? "climbOS didn't answer. Try again in a moment." };
    return { ok: true, body: data };
  } catch {
    return { ok: false, message: "climbOS didn't answer. Try again in a moment." };
  }
}

/** A wait the person started: after 0.5 s it shows a bar and what's happening (the progress rule). */
function useSlowFlag(active: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setSlow(true), 500);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [active]);
  return active && slow;
}

const SYNC_HASH = "#sync";
const atSyncHash = () => typeof window !== "undefined" && window.location.hash === SYNC_HASH;

export function SyncCenter() {
  const [status, setStatus] = useState<SyncCenterStatus | null>(null);
  // A Mac notification or the bell links to …#sync: the popup opens.
  const [open, setOpen] = useState(atSyncHash);
  const last = useRef("");
  const unchanged = useRef(0);
  const live = useRef({ status, open });
  useEffect(() => {
    live.current = { status, open };
  });
  // Only a state change is announced to screen readers, not every count.
  const [announce, setAnnounce] = useState("");
  const lastState = useRef<string | null>(null);
  // undefined until the first status: data that arrived before the window opened is already on screen.
  const arrivedAt = useRef<number | null | undefined>(undefined);

  const load = useCallback(async () => {
    const r = await fetch("/__climbos/sync/status", { cache: "no-store" }).catch(() => null);
    if (!r?.ok) return;
    const text = await r.text();
    if (text === last.current) {
      unchanged.current += 1;
      return;
    }
    unchanged.current = 0;
    last.current = text;
    const next = JSON.parse(text) as SyncCenterStatus;
    // Rows from a teammate's Mac (or Directory changes) arrived since the last look: every open view reloads.
    const arrived = next.receive?.lastAppliedAt ?? null;
    if (arrivedAt.current !== undefined && arrived !== null && arrived !== arrivedAt.current) requestRefresh({ source: "sync" });
    arrivedAt.current = arrived;
    if (lastState.current !== null && lastState.current !== next.state) setAnnounce(iconView(next).label);
    lastState.current = next.state;
    setStatus(next);
    // climbOS for Mac's menu bar icon shows the same state (desktop/tray.rs).
    void desktopBridge().quietly("Tray", "setSync", next as unknown as Record<string, unknown>);
  }, []);
  // Opening the popup asks at once and polls faster (the idle wait may be 30 s).
  useVisiblePoll(load, () => pollMs(live.current.status, live.current.open, unchanged.current), open);

  useEffect(() => {
    const clear = () => history.replaceState(null, "", window.location.pathname + window.location.search);
    if (atSyncHash()) clear();
    const onHash = () => {
      if (!atSyncHash()) return;
      setOpen(true);
      clear();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!status) return null;
  const view = iconView(status);
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {announce}
      </span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Tooltip content={headline(status, status.at).title}>
          <Popover.Trigger aria-label={view.label} className="relative grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:scale-[0.97]">
            <SyncGlyph view={view} />
          </Popover.Trigger>
        </Tooltip>
        <Popover.Portal>
          <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="start" sideOffset={6} collisionPadding={8}>
            <Popover.Popup className={`${popupClass} flex max-h-[min(640px,var(--available-height))] w-[380px] max-w-[calc(100vw-16px)] flex-col overflow-hidden`}>
              <Popover.Title className="sr-only">Sync status</Popover.Title>
              <SyncPanel status={status} reload={load} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

// ---------------------------------------------------------------- the icon

const TONE: Record<IconView["tone"], string> = { good: "text-leaf", busy: "text-fg-2", warn: "text-fg-2", bad: "text-red", quiet: "text-fg-3" };

export function SyncGlyph({ view, size = 16 }: { view: IconView; size?: number }) {
  return (
    <span className={`relative grid place-items-center ${TONE[view.tone]}`} data-glyph={view.glyph} data-tone={view.tone}>
      {view.ring !== null ? (
        <svg aria-hidden="true" width={size + 10} height={size + 10} viewBox="0 0 26 26" className="absolute -rotate-90" data-ring={view.ring}>
          <circle cx="13" cy="13" r="12" fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.5" />
          <circle cx="13" cy="13" r="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={`${(view.ring / 100) * 75.4} 75.4`} />
        </svg>
      ) : null}
      <SyncIcon glyph={view.glyph} width={size} height={size} className={view.spinning ? "motion-safe:animate-[spin_1.6s_linear_infinite]" : undefined} />
      {view.count ? (
        <span
          className={`absolute -right-2.5 -top-2 grid h-3.5 min-w-3.5 place-items-center rounded-full px-0.5 text-[10px] leading-none font-semibold tabular-nums text-surface ring-2 ring-shell ${view.tone === "bad" ? "bg-red" : view.tone === "quiet" ? "bg-fg-3" : "bg-amber"}`}
          data-count={view.count}
        >
          {view.count > 99 ? "99+" : view.count}
        </span>
      ) : null}
    </span>
  );
}

const SYNC_ICONS = { check: IconCircleCheck, pause: IconCirclePause, arrows: IconSync, slash: IconCloudSlash } as const;

function SyncIcon({ glyph, ...p }: { glyph: IconView["glyph"] } & IconProps) {
  const Icon = SYNC_ICONS[glyph];
  return <Icon {...p} />;
}

// ---------------------------------------------------------------- the popup

type View = { kind: "main" } | { kind: "items"; list: "send" | "failed"; type: TypeCount } | { kind: "conflicts"; type: TypeCount };

export function SyncPanel({ status: s, reload }: { status: SyncCenterStatus; reload: () => Promise<void> | void }) {
  const [view, setView] = useState<View>({ kind: "main" });
  const [busy, setBusy] = useState<string | null>(null);
  const slow = useSlowFlag(busy !== null);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);
  const now = s.at;

  /** Runs one action; `what` says what's happening while it runs. */
  const act = async (what: string, path: string, body: unknown = {}): Promise<boolean> => {
    setBusy(what);
    const r = await call<unknown>(path, body);
    setBusy(null);
    if (!r.ok) toast(r.message, { tone: "error" });
    await reload();
    return r.ok;
  };

  if (view.kind === "items") return <ItemList list={view.list} type={view.type} back={() => setView({ kind: "main" })} reload={reload} />;
  if (view.kind === "conflicts") return <ConflictList type={view.type} back={() => setView({ kind: "main" })} reload={reload} />;

  const h = headline(s, now);
  const copy = async () => {
    setBusy("Putting the diagnostics together");
    const r = await call<{ text: string }>("/__climbos/sync/diagnostics", {});
    setBusy(null);
    if (!r.ok) return void toast(r.message, { tone: "error" });
    try {
      await navigator.clipboard.writeText(r.body.text);
      toast("Diagnostics copied", { description: "No records, names or keys are in them.", tone: "success" });
    } catch {
      // The clipboard can refuse: show the text to copy by hand.
      setDiagnostics(r.body.text);
    }
  };
  const syncTransfers = s.transfers.filter((t) => t.kind === "sync_send" || t.kind === "sync_receive");
  const downloads = s.transfers.filter((t) => t.kind !== "sync_send" && t.kind !== "sync_receive");

  return (
    <>
      <div className="flex items-start gap-3 border-b border-line px-3 py-2.5">
        <span className="mt-0.5">
          <SyncGlyph view={{ ...iconView(s), count: null, ring: null }} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-section-title text-fg">{h.title}</p>
          <p className="truncate text-meta text-fg-2">{h.subtitle}</p>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {s.problem ? (
          <div role="alert" className={`mx-3 mt-3 rounded-control px-3 py-2 text-meta ${s.state === "failed" ? "bg-red-soft text-fg" : "bg-amber-soft text-fg"}`}>
            <p className="font-medium">
              {s.problem.title} <span className="font-normal text-fg-2">· for {lasted(now - s.problem.since)}</span>
            </p>
            <p className="mt-0.5 text-fg-2">{[s.problem.message, s.problem.action].filter(Boolean).join(" ")}</p>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {s.paused ? (
            <Button size="sm" onClick={() => void act("Resuming sync", "/__climbos/sync/resume", {})} disabled={s.paused.by === "admin" && !s.can.pauseOthers}>
              Resume sync
            </Button>
          ) : s.state !== "local" ? (
            <Button size="sm" onClick={() => void act("Syncing now", "/__climbos/sync/now", {})}>
              {s.state === "offline" || s.state === "failed" ? "Retry now" : "Sync now"}
            </Button>
          ) : null}
          {!s.paused && s.state !== "local" ? <PauseMenu label="Pause sync" onPick={(f) => void act("Pausing sync", "/__climbos/sync/pause", { for: f })} /> : null}
          <Button size="sm" variant="ghost" onClick={() => void copy()}>
            Copy diagnostics
          </Button>
        </div>
        {busy && slow ? (
          <div className="px-3 pt-3">
            <ProgressBar label={busy} />
            <p className="mt-1 text-meta text-fg-2">{busy}…</p>
          </div>
        ) : null}
        {diagnostics !== null ? (
          <div className="px-3 pt-3">
            <p className="text-meta text-fg-2">{"Copying wasn't allowed here. Select the text and copy it."}</p>
            <pre className="mt-1 max-h-40 select-all overflow-auto rounded-control border border-line bg-surface-2 p-2 text-caption text-fg">{diagnostics}</pre>
          </div>
        ) : null}

        <Section title="Team data">
          <Row label="Last synced" value={s.lastSyncedAt ? ago(now - s.lastSyncedAt) : "Not yet"} />
          <CountRows title="Waiting to send" empty="Nothing" byType={s.send.byType} open={(t) => setView({ kind: "items", list: "send", type: t })} />
          {s.receive.inProgress > 0 ? <Row label="Receiving now" value={countsSentence(s.receive.byType) || `${s.receive.inProgress}`} /> : null}
          {s.failed.total > 0 ? (
            <>
              <CountRows title="Couldn't be saved here" byType={s.failed.byType} tone="bad" open={(t) => setView({ kind: "items", list: "failed", type: t })} />
              <div className="px-3 pb-1">
                <Button size="sm" variant="secondary" onClick={() => void act(`Saving ${s.failed.total} ${s.failed.total === 1 ? "change" : "changes"} again`, "/__climbos/sync/retry-failed", { all: true })}>
                  Retry all
                </Button>
              </div>
            </>
          ) : null}
          {s.conflicts && s.conflicts.total > 0 ? (
            <>
              <CountRows title="Edits overwritten" byType={s.conflicts.byType} open={(t) => setView({ kind: "conflicts", type: t })} />
              <p className="px-3 pb-1 text-meta text-fg-2">Two people changed the same field at once. Open one to choose which value stays.</p>
            </>
          ) : null}
          <Row
            label="climbOS cloud"
            value={s.relay.reachable === false ? "Can't connect" : s.relay.reachable ? `Connected${s.relay.latencyMs !== null ? ` · ${s.relay.latencyMs} ms` : ""}` : "Connecting"}
            tone={s.relay.reachable === false ? "warn" : undefined}
            // The problem box above already says it.
            note={s.relay.reachable === false && !s.problem ? (s.relay.error ?? undefined) : undefined}
          />
          <Row label="This network" value={!s.network.on ? "Off" : s.network.nearby ? `${s.network.nearby} ${s.network.nearby === 1 ? "Mac" : "Macs"} nearby` : "No teammates nearby"} />
          <Row label="Sends scheduled work" value={s.thisMac.sendingHere ? "This Mac" : (s.thisMac.leaseHolder ?? (s.thisMac.isSender ? "This Mac (waiting for the cloud)" : "Another Mac"))} />
          {syncTransfers.map((t) => (
            <TransferRow key={t.id} t={t} />
          ))}
        </Section>

        {s.macs.length > 1 ? (
          <Section title={s.macs.some((m) => m.kind === "cloud") ? "Team Macs and cloud" : "Team Macs"}>
            <ul>
              {s.macs.map((m) => (
                <li key={m.deviceId} className="flex items-start gap-2 px-3 py-1.5">
                  <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${m.thisMac || m.nearby || (m.lastContactAt !== null && now - m.lastContactAt < 15 * 60_000) ? "bg-leaf" : m.paused ? "bg-fg-3" : "bg-amber"}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ui text-fg">{m.name}</p>
                    <p className="truncate text-meta text-fg-2" data-testid="mac-line">
                      {macLine(m, now)}
                      {m.sending ? " · sending now" : m.kind === "cloud" ? " · sends only while no Mac does" : m.isSender ? " · sends scheduled work" : ""}
                    </p>
                    {m.report ? (
                      <p className="truncate text-meta text-fg-3" data-testid="mac-report">
                        {m.version ? `climbOS ${m.version} · ` : ""}
                        {m.report.waitingToSend} waiting · {m.report.failed} not saved · cloud {m.report.relayOk === null ? "unknown" : m.report.relayOk ? `ok${m.report.latencyMs !== null ? ` ${m.report.latencyMs} ms` : ""}` : "failing"}
                        {m.report.lastError ? ` · ${m.report.lastError}` : ""}
                      </p>
                    ) : null}
                  </div>
                  {s.can.pauseOthers && !m.thisMac ? (
                    m.paused ? (
                      <Button size="sm" variant="ghost" onClick={() => void act(`Resuming ${m.name}`, "/__climbos/sync/resume", { deviceId: m.deviceId })}>
                        Resume
                      </Button>
                    ) : (
                      <PauseMenu label="Pause" variant="ghost" remote onPick={(f) => void act(`Pausing ${m.name}`, "/__climbos/sync/pause", { for: f, deviceId: m.deviceId })} />
                    )
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {s.backup ? (
          <Section title="Cloud backup">
            <Row label="Last encrypted copy" value={s.backup.lastCopyAt ? ago(now - s.backup.lastCopyAt) : "None yet"} />
            {s.backup.bytes !== null ? <Row label="Size" value={bytes(s.backup.bytes)} /> : null}
            <Row label="Next copy" value={s.backup.nextRunAt ? clockTime(s.backup.nextRunAt, now) : "Not scheduled"} />
            {s.backup.restore ? <Row label="Restore" value={s.backup.restore.state === "ready" ? "Ready" : s.backup.restore.state === "restoring" ? "Restoring" : "Failed"} note={s.backup.restore.detail ?? undefined} tone={s.backup.restore.state === "failed" ? "bad" : undefined} /> : null}
            {s.backup.error ? <p className="px-3 pb-1 text-meta text-red">{s.backup.error}</p> : null}
          </Section>
        ) : null}

        {downloads.length ? (
          <Section title="Downloads">
            {downloads.map((t) => (
              <TransferRow key={t.id} t={t} />
            ))}
          </Section>
        ) : null}

        {s.sharedWork ? (
          <Section title="Shared work">
            <Row
              label="This Mac"
              value={s.sharedWork.thisMac.paused ? `Paused ${pausedUntil(s.sharedWork.thisMac.paused, now)}` : (s.sharedWork.thisMac.doing ?? "Idle")}
              note={s.sharedWork.thisMac.paused?.reason}
            />
            {s.sharedWork.teammates.map((t) => (
              <Row key={t.deviceId} label={t.name} value={t.paused ? "Paused" : (t.doing ?? "Idle")} />
            ))}
            <Row label="Waiting in the queue" value={s.sharedWork.queue.length ? s.sharedWork.queue.map((q) => `${q.count.toLocaleString("en-US")} ${q.label}`).join(", ") : "Nothing"} />
            <Row label="Done this week" value={s.sharedWork.doneThisWeek.toLocaleString("en-US")} />
            {s.can.pauseSharedWork ? (
              <div className="px-3 pb-1">
                {s.sharedWork.thisMac.paused ? (
                  <Button size="sm" variant="secondary" onClick={() => void act("Resuming shared work", "/__climbos/sync/shared-work/pause", { for: "resume" })}>
                    Resume shared work
                  </Button>
                ) : (
                  <PauseMenu label="Pause shared work" onPick={(f) => void act("Pausing shared work", "/__climbos/sync/shared-work/pause", { for: f })} />
                )}
              </div>
            ) : null}
          </Section>
        ) : null}
        <div className="h-2" />
      </div>
      {s.can.seeDiagnostics ? (
        <div className="border-t border-line px-3 py-2">
          <Link href="/admin/devices" className="text-meta text-fg-2 hover:text-fg">
            Admin › Devices
          </Link>
        </div>
      ) : null}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pt-3" aria-label={title}>
      <h3 className="px-3 pb-1 text-caption font-medium text-fg-2">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warn" | "bad" }) {
  return (
    <div className="px-3 py-1">
      <div className="flex items-baseline justify-between gap-3 text-ui">
        <span className="shrink-0 text-fg-2">{label}</span>
        <span className={`min-w-0 truncate text-right tabular-nums ${tone === "bad" ? "text-red" : tone === "warn" ? "text-fg" : "text-fg"}`}>{value}</span>
      </div>
      {note ? <p className="mt-0.5 text-meta text-fg-2">{note}</p> : null}
    </div>
  );
}

/** "Waiting to send" with one line per type; each line opens the records behind it. */
/** Types shown before "Show all": the popup stays short when many kinds of record wait. */
const FEW_TYPES = 4;

function CountRows({ title, empty, byType, open, tone }: { title: string; empty?: string; byType: TypeCount[]; open: (t: TypeCount) => void; tone?: "bad" }) {
  const total = byType.reduce((n, t) => n + t.count, 0);
  const [all, setAll] = useState(false);
  const shown = all ? byType : byType.slice(0, FEW_TYPES);
  const hidden = byType.length - shown.length;
  return (
    <div className="py-1">
      <div className="flex items-baseline justify-between gap-3 px-3 text-ui">
        <span className="text-fg-2">{title}</span>
        <span className={`tabular-nums ${tone === "bad" ? "text-red" : "text-fg"}`}>{total ? total.toLocaleString("en-US") : (empty ?? "0")}</span>
      </div>
      {byType.length ? (
        <ul className="mt-0.5 px-1.5">
          {shown.map((t) => (
            <li key={t.type}>
              <button
                type="button"
                onClick={() => open(t)}
                className="flex h-7 w-full items-center justify-between gap-2 rounded-chip px-1.5 text-left text-meta text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
              >
                <span className="truncate">
                  {t.count.toLocaleString("en-US")} {t.label}
                </span>
                <span aria-hidden className="text-fg-3">
                  ›
                </span>
              </button>
            </li>
          ))}
          {hidden > 0 ? (
            <li>
              <button type="button" onClick={() => setAll(true)} className="flex h-7 w-full items-center rounded-chip px-1.5 text-left text-meta text-fg-2 hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:outline-none">
                Show {hidden} more {hidden === 1 ? "kind" : "kinds"}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

function TransferRow({ t }: { t: Transfer }) {
  const pct = percentOf(t);
  const amount = t.unit === "bytes" && t.total ? null : t.unit === "changes" ? `${t.done.toLocaleString("en-US")}${t.total ? ` of ${t.total.toLocaleString("en-US")}` : ""}` : pct !== null ? `${Math.round(pct)}%` : null;
  return (
    <div className="px-3 py-1.5">
      <div className="flex items-baseline justify-between gap-3 text-ui">
        <span className="truncate text-fg">{t.label}</span>
        {amount ? <span className="shrink-0 tabular-nums text-fg-2">{amount}</span> : null}
      </div>
      <div className="mt-1">
        <ProgressBar percent={pct} label={t.label} />
      </div>
      {t.detail ? <p className="mt-1 truncate text-meta text-fg-2">{t.detail}</p> : null}
      {t.slow ? <p className="mt-0.5 text-meta text-fg">{t.slow}</p> : null}
    </div>
  );
}

function PauseMenu({ label, onPick, variant = "secondary", remote = false }: { label: string; onPick: (f: "1h" | "tomorrow" | "until_resumed") => void; variant?: "secondary" | "ghost"; remote?: boolean }) {
  return (
    <DropdownMenu trigger={<button type="button" className={buttonClass(variant, "sm")}>{label}</button>}>
      <MenuItem onClick={() => onPick("1h")}>For 1 hour</MenuItem>
      <MenuItem onClick={() => onPick("tomorrow")}>Until tomorrow, 8 AM</MenuItem>
      {/* Another Mac can't hear a resume while it's paused, so its pause always ends by itself. */}
      {remote ? null : <MenuItem onClick={() => onPick("until_resumed")}>Until I resume</MenuItem>}
    </DropdownMenu>
  );
}

// ---------------------------------------------------------------- the records behind a count

function ItemList({ list, type, back, reload }: { list: "send" | "failed"; type: TypeCount; back: () => void; reload: () => Promise<void> | void }) {
  const [items, setItems] = useState<SyncItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // "Changed 3 min ago" counts from when the list arrived.
  const [now, setNow] = useState(0);
  const slow = useSlowFlag(loading || busy !== null);

  const fetchPage = useCallback((cursor: string | null) => call<{ items: SyncItem[]; next: string | null }>("/__climbos/sync/items", { list, type: type.type, cursor }), [list, type.type]);
  const show = useCallback((r: Answer<{ items: SyncItem[]; next: string | null }>, more: boolean) => {
    setLoading(false);
    setNow(Date.now());
    if (!r.ok) return setError(r.message);
    setError(null);
    setItems((xs) => (more ? [...xs, ...r.body.items] : r.body.items));
    setNext(r.body.next);
  }, []);
  const page = async (cursor: string | null) => {
    setLoading(true);
    show(await fetchPage(cursor), cursor !== null);
  };
  useEffect(() => {
    let live = true;
    void fetchPage(null).then((r) => live && show(r, false));
    return () => {
      live = false;
    };
  }, [fetchPage, show]);

  const retry = async (keys: { origin: string; hlc: string } | null, what: string) => {
    setBusy(what);
    const r = await call<{ saved: number; stillFailing: number }>("/__climbos/sync/retry-failed", keys ?? { all: true });
    setBusy(null);
    if (!r.ok) toast(r.message, { tone: "error" });
    else if (r.body.stillFailing) toast(`${r.body.stillFailing} still couldn't be saved`, { description: "The reason is shown beside each one.", tone: "error" });
    else toast(r.body.saved === 1 ? "Saved" : `${r.body.saved} saved`, { tone: "success" });
    await Promise.all([page(null), reload()]);
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line px-2 py-2">
        <Tooltip content="Back to sync status">
          <button type="button" onClick={back} aria-label="Back to sync status" className="grid size-7 place-items-center rounded-chip text-fg-2 hover:bg-hover hover:text-fg">
            <IconChevronLeft className="size-3.5" />
          </button>
        </Tooltip>
        <p className="min-w-0 flex-1 truncate text-section-title text-fg">
          {type.count.toLocaleString("en-US")} {type.label} {list === "send" ? "waiting to send" : "not saved"}
        </p>
        {list === "failed" ? (
          <Button size="sm" variant="secondary" onClick={() => void retry(null, "Saving them again")}>
            Retry all
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {(loading || busy) && slow ? (
          <div className="px-3 py-2">
            <ProgressBar label={busy ?? "Loading the changes"} />
            <p className="mt-1 text-meta text-fg-2">{busy ?? "Loading the changes on this Mac"}…</p>
          </div>
        ) : null}
        {error ? <p className="px-3 py-2 text-meta text-red">{error}</p> : null}
        <ul>
          {items.map((it) => (
            <li key={`${it.origin}/${it.hlc}`} className="flex items-start gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-ui text-fg">{it.label ?? (it.op === "delete" ? "A deleted record" : "A record in a workspace you're not in")}</p>
                <p className="truncate text-meta text-fg-2">
                  {it.op === "delete" ? "Deleted" : "Changed"} {ago(now - it.changedAt)}
                  {it.byPerson ? ` by ${it.byPerson}` : ""} on {it.byMac}
                </p>
                {it.reason ? <p className="mt-0.5 text-meta text-fg">{it.reason}</p> : null}
              </div>
              {list === "failed" ? (
                <Button size="sm" variant="ghost" onClick={() => void retry({ origin: it.origin, hlc: it.hlc }, "Saving it again")}>
                  Retry
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {!loading && !items.length && !error ? <p className="px-3 py-2 text-meta text-fg-2">{list === "send" ? "All sent." : "Nothing left to retry."}</p> : null}
        {next ? (
          <div className="px-3 py-2">
            <Button size="sm" variant="ghost" onClick={() => void page(next)}>
              Show more
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- edits overwritten (two people, one field, at once)

function ConflictList({ type, back, reload }: { type: TypeCount; back: () => void; reload: () => Promise<void> | void }) {
  const [items, setItems] = useState<SyncConflict[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const slow = useSlowFlag(loading || busy !== null);

  const fetchPage = useCallback((cursor: string | null) => call<{ items: SyncConflict[]; next: string | null }>("/__climbos/sync/conflicts", { type: type.type, cursor }), [type.type]);
  const show = useCallback((r: Answer<{ items: SyncConflict[]; next: string | null }>, more: boolean) => {
    setLoading(false);
    setNow(Date.now());
    if (!r.ok) return setError(r.message);
    setError(null);
    setItems((xs) => (more ? [...xs, ...r.body.items] : r.body.items));
    setNext(r.body.next);
  }, []);
  useEffect(() => {
    let live = true;
    void fetchPage(null).then((r) => live && show(r, false));
    return () => {
      live = false;
    };
  }, [fetchPage, show]);

  const settle = async (body: { id?: string; use: "lost" | "kept"; all?: boolean }, what: string, done: string) => {
    setBusy(what);
    const r = await call<{ ok: boolean }>("/__climbos/sync/conflict", body);
    setBusy(null);
    if (!r.ok) toast(r.message, { tone: "error" });
    else {
      toast(done, { tone: "success" });
      if (body.use === "lost") requestRefresh({ source: "sync" });
    }
    setLoading(true);
    show(await fetchPage(null), false);
    await reload();
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line px-2 py-2">
        <Tooltip content="Back to sync status">
          <button type="button" onClick={back} aria-label="Back to sync status" className="grid size-7 place-items-center rounded-chip text-fg-2 hover:bg-hover hover:text-fg">
            <IconChevronLeft className="size-3.5" />
          </button>
        </Tooltip>
        <p className="min-w-0 flex-1 truncate text-section-title text-fg">
          {type.count.toLocaleString("en-US")} {type.label} overwritten
        </p>
        <Button size="sm" variant="secondary" onClick={() => void settle({ use: "kept", all: true }, "Keeping every value as it is", "Kept as they are")}>
          Keep all
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {(loading || busy) && slow ? (
          <div className="px-3 py-2">
            <ProgressBar label={busy ?? "Loading the edits"} />
            <p className="mt-1 text-meta text-fg-2">{busy ?? "Loading the edits on this Mac"}…</p>
          </div>
        ) : null}
        {error ? <p className="px-3 py-2 text-meta text-red">{error}</p> : null}
        <ul>
          {items.map((it) => (
            <li key={it.id} className="px-3 py-2">
              <p className="truncate text-ui text-fg">
                {it.label ?? "A record in a workspace you're not in"} · {it.field}
              </p>
              <p className="truncate text-meta text-fg-2">
                Now: <span className="text-fg">{it.kept ?? "hidden"}</span> (from {it.keptBy})
              </p>
              <p className="truncate text-meta text-fg-2">
                Overwritten: <span className="text-fg">{it.lost ?? "hidden"}</span> (from {it.lostBy}, {ago(now - it.at)})
              </p>
              <div className="mt-1 flex gap-2">
                {it.canRestore ? (
                  <Button size="sm" variant="secondary" onClick={() => void settle({ id: it.id, use: "lost" }, "Putting the overwritten value back", "Put back. Your teammates get it at the next sync.")}>
                    Use overwritten
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => void settle({ id: it.id, use: "kept" }, "Keeping the value there now", "Kept")}>
                  Keep current
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {!loading && !items.length && !error ? <p className="px-3 py-2 text-meta text-fg-2">Nothing left to look at.</p> : null}
        {next ? (
          <div className="px-3 py-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void (async () => {
                  setLoading(true);
                  show(await fetchPage(next), true);
                })()
              }
            >
              Show more
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}
