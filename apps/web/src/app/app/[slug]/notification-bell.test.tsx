// @vitest-environment jsdom
// The bell reads the notifications again after any action or refresh (docs/action-results.md). In the Mac window
// Realtime is off, so before it waited up to a minute (or for window focus) to show an approval's notification
// or a "mark read".
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { announceDataChanged } from "@/lib/data-changed";

const db = vi.hoisted(() => ({ unread: 0, reads: 0 }));
vi.mock("@/app/notification-actions", () => ({ markNotificationsRead: async () => ({}) }));
vi.mock("@/lib/supabase/client", () => {
  const channel = { on: () => channel, subscribe: (cb: (s: string) => void) => (cb("CLOSED"), channel) };
  const query = () => {
    const q = {
      select: (_c: string, o?: { head?: boolean }) => {
        q.head = !!o?.head;
        return q;
      },
      head: false,
      eq: () => q,
      order: () => q,
      is: async () => ({ count: db.unread }),
      limit: async () => {
        db.reads++;
        return { data: [] };
      },
    };
    return q;
  };
  return { createClient: () => ({ from: query, channel: () => channel, removeChannel: () => {} }) };
});

import { NotificationBell } from "./notification-bell";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

describe("Notification bell", () => {
  it("shows a new unread count right after an action, without waiting for the minute's poll", async () => {
    render(<NotificationBell slug="fixture" userId="u-1" workspaceId="ws-1" initial={[]} initialUnread={0} />);
    expect(screen.queryByText("1")).toBeNull();
    db.unread = 1;
    announceDataChanged({ source: "refresh" });
    await waitFor(() => expect(screen.getByText("1")).toBeTruthy());
  });
});
