"use client";

import { markNotificationsRead } from "@/app/notification-actions";
import type { NotificationItem } from "@/lib/notifications";
import { NotificationRow } from "../notification-bell";

/** The full list; opening an unread notification marks it read. */
export function NotificationList({ slug, items }: { slug: string; items: NotificationItem[] }) {
  return (
    <ul>
      {items.map((n) => (
        <li key={n.id}>
          <NotificationRow n={n} onOpen={n.read_at ? undefined : () => void markNotificationsRead(slug, [n.id])} />
        </li>
      ))}
    </ul>
  );
}
