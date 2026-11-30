"use client";

import { startTransition, useOptimistic } from "react";
import { markNotificationsRead } from "@/app/notification-actions";
import type { NotificationItem } from "@/lib/notifications";
import { NotificationRow } from "../notification-bell";

/**
 * The full list. Opening an unread notification marks it read at once
 * (useOptimistic); the server's refresh then confirms it.
 */
export function NotificationList({ slug, items }: { slug: string; items: NotificationItem[] }) {
  const [read, markRead] = useOptimistic(new Set<string>(), (s: Set<string>, id: string) => new Set(s).add(id));
  const now = new Date(0).toISOString();
  return (
    <ul>
      {items.map((n) => {
        const shown = !n.read_at && read.has(n.id) ? { ...n, read_at: now } : n;
        return (
          <li key={n.id}>
            <NotificationRow
              n={shown}
              onOpen={
                shown.read_at
                  ? undefined
                  : () =>
                      startTransition(async () => {
                        markRead(n.id);
                        await markNotificationsRead(slug, [n.id]);
                      })
              }
            />
          </li>
        );
      })}
    </ul>
  );
}
