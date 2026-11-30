"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import type { SVGProps } from "react";
import { markNotificationsRead } from "@/app/notification-actions";
import { Tooltip } from "@/components/ui";
import type { NotificationItem } from "@/lib/notifications";
import { ago } from "./notification-time";

const COLUMNS = "id, workspace_id, kind, title, body, link, read_at, created_at";
const KEEP = 10;
const POLL_MS = 60_000;
/** Realtime UPDATEs arrive one per row ("Mark all read" on 30 rows is 30): reload once after they settle. */
const RELOAD_DEBOUNCE_MS = 300;

export const IconBell = (p: SVGProps<SVGSVGElement>) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1.5H3z" />
    <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
  </svg>
);

/**
 * The bell in the workspace sidebar: unread count and the latest
 * notifications. Live over Supabase Realtime; if that isn't available it
 * checks every minute while the tab is visible and whenever the window
 * regains focus.
 */
export function NotificationBell({
  slug,
  userId,
  workspaceId,
  initial,
  initialUnread,
}: {
  slug: string;
  userId: string;
  workspaceId: string;
  initial: NotificationItem[];
  initialUnread: number;
}) {
  const [items, setItems] = useState(initial);
  const [unread, setUnread] = useState(initialUnread);
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);

  // Each reload gets a number; a response that arrives after a newer one started is dropped.
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    const supabase = (await import("@/lib/supabase/client")).createClient();
    const [list, count] = await Promise.all([
      supabase.from("notifications").select(COLUMNS).eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(KEEP),
      supabase.from("notifications").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).is("read_at", null),
    ]);
    if (mine !== seq.current) return;
    if (list.data) setItems(list.data as NotificationItem[]);
    if (typeof count.count === "number") setUnread(count.count);
  }, [workspaceId]);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reloadSoon = useCallback(() => {
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void reload(), RELOAD_DEBOUNCE_MS);
  }, [reload]);
  useEffect(() => () => clearTimeout(debounce.current), []);

  // Supabase's browser client loads after the page is interactive. While
  // Realtime is connected nothing polls; if it drops, the bell checks every
  // minute (not while the tab is hidden) and when the window regains focus.
  useEffect(() => {
    let stopped = false;
    let live = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let cleanup: (() => void) | undefined;
    const startPolling = () => {
      if (!poll) poll = setInterval(() => { if (!document.hidden) void reload(); }, POLL_MS);
    };
    const stopPolling = () => {
      if (poll) clearInterval(poll);
      poll = undefined;
    };
    const onFocus = () => { if (!live) void reload(); };
    window.addEventListener("focus", onFocus);

    void import("@/lib/supabase/client").then(({ createClient }) => {
      if (stopped) return;
      const supabase = createClient();
      const channel = supabase
        .channel(`notifications:${userId}:${workspaceId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, (payload) => {
          const row = (payload.new ?? {}) as Partial<NotificationItem>;
          if (row.workspace_id !== workspaceId) return;
          if (payload.eventType === "INSERT") {
            setItems((xs) => [row as NotificationItem, ...xs.filter((x) => x.id !== row.id)].slice(0, KEEP));
            if (!row.read_at) setUnread((n) => n + 1);
          } else if (payload.eventType === "UPDATE") {
            setItems((xs) => xs.map((x) => (x.id === row.id ? { ...x, ...row } : x)));
            reloadSoon(); // the count may include rows not in the list
          }
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            live = true;
            stopPolling();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            live = false;
            startPolling();
          }
        });
      cleanup = () => void supabase.removeChannel(channel);
    }).catch(() => startPolling());

    return () => {
      stopped = true;
      window.removeEventListener("focus", onFocus);
      stopPolling();
      cleanup?.();
    };
  }, [reload, reloadSoon, userId, workspaceId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const markRead = (ids: string[]) => {
    const now = new Date().toISOString();
    const all = ids.length === 0;
    const changed = all ? items.filter((x) => !x.read_at).length : items.filter((x) => ids.includes(x.id) && !x.read_at).length;
    setItems((xs) => xs.map((x) => (all || ids.includes(x.id) ? { ...x, read_at: x.read_at ?? now } : x)));
    setUnread((n) => (all ? 0 : Math.max(0, n - changed)));
    startTransition(() => markNotificationsRead(slug, ids, { refresh: false }));
  };

  const label = unread ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <div ref={root} className="relative">
      <Tooltip content={label}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:scale-[0.97]"
      >
        <IconBell />
        {unread ? (
          <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-caption font-semibold tabular-nums text-lime-ink">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      </Tooltip>
      {open ? (
        // Grows from the bell's corner: 160ms fade and scale from 0.97.
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute left-0 top-9 z-50 w-[360px] max-w-[calc(100vw-16px)] origin-top-left overflow-hidden rounded-control border border-line bg-surface shadow-md animate-[pop_var(--dur-pop)_var(--ease-out-quint)]"
        >
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <p className="text-section-title">Notifications</p>
            {unread ? (
              <button type="button" onClick={() => markRead([])} className="rounded-chip px-1.5 py-0.5 text-meta text-fg-2 hover:bg-hover hover:text-fg">
                Mark all read
              </button>
            ) : null}
          </div>
          {items.length ? (
            <ul className="max-h-96 overflow-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <NotificationRow n={n} onOpen={() => { if (!n.read_at) markRead([n.id]); setOpen(false); }} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-6 text-center text-ui text-fg-2">Nothing yet. Approvals, finished audits and searches show up here.</p>
          )}
          <Link
            href={`/app/${slug}/notifications`}
            onClick={() => setOpen(false)}
            className="block border-t border-line px-3 py-2 text-center text-meta text-fg-2 hover:bg-hover hover:text-fg"
          >
            See all
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function NotificationRow({ n, onOpen }: { n: NotificationItem; onOpen?: () => void }) {
  const body = (
    <div className="flex gap-2.5">
      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${n.read_at ? "bg-transparent" : "bg-leaf"}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className={`text-ui ${n.read_at ? "text-fg-2" : "font-medium"}`}>{n.title}</p>
        {n.body ? <p className="line-clamp-2 text-meta text-fg-2">{n.body}</p> : null}
      </div>
      <span className="shrink-0 text-caption font-normal tabular-nums text-fg-2" suppressHydrationWarning>{ago(n.created_at)}</span>
    </div>
  );
  const cls = "block border-b border-line px-3 py-2.5 last:border-b-0 hover:bg-hover";
  return n.link ? (
    <Link href={n.link} onClick={onOpen} className={cls}>{body}</Link>
  ) : (
    <button type="button" onClick={onOpen} className={`${cls} w-full text-left`}>{body}</button>
  );
}

