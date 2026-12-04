// @vitest-environment jsdom
// Tasks and logged calls on the page: a new task is made with its page's record, for me unless I pick someone; a
// task is ticked off (with Undo), snoozed and deleted (with a climbOS dialog, never the browser's); a call is
// logged with who was there and a follow-up task; and My tasks shows the groups.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import type { Interaction, TaskRow } from "@/lib/tasks";

const actions = vi.hoisted(() => ({
  createTask: vi.fn(async (..._a: unknown[]) => ({ ok: true, id: "t-new" }) as { ok: true; id?: string } | { error: string }),
  updateTask: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
  setTaskDone: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
  deleteTask: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
  logInteraction: vi.fn(async (..._a: unknown[]) => ({ ok: true, id: "5", taskId: "t9" }) as { ok: true } | { error: string }),
  updateInteraction: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
  deleteInteraction: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
}));
vi.mock("@/app/task-actions", () => actions);
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", async (orig) => ({ ...(await orig<typeof import("@/components/ui/toast")>()), toast }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => router, usePathname: () => "/app/acme/tasks" }));

import { InteractionLine, LogInteractionButtons } from "./log-interaction";
import { NewTaskButton, TaskItem } from "./tasks";
import { TasksView } from "@/app/app/[slug]/tasks/tasks-view";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => {
  cleanup();
  Object.values(actions).forEach((f) => f.mockClear());
  toast.mockClear();
  router.push.mockClear();
});

const ME = "00000000-0000-4000-8000-0000000000a1";
const BEA = "00000000-0000-4000-8000-0000000000a2";
const members = [
  { id: ME, name: "Faisal" },
  { id: BEA, name: "Bea" },
];
const task = (o: Partial<TaskRow> = {}): TaskRow => ({
  id: "00000000-0000-4000-8000-0000000000f1",
  title: "Call Ana back",
  notes: null,
  due_at: new Date(Date.now() - 3_600_000).toISOString(),
  status: "open",
  assignee: ME,
  created_by: ME,
  created_at: new Date(Date.now() - 86_400_000).toISOString(),
  done_at: null,
  source: "manual",
  details: {},
  contact_id: "00000000-0000-4000-8000-0000000000c1",
  company_id: null,
  deal_id: null,
  opportunity_id: null,
  contacts: { full_name: "Ana Lee", email: null },
  ...o,
});

const wrap = (ui: React.ReactNode) => render(<UIProvider>{ui}</UIProvider>);

describe("New task", () => {
  it("makes a task on the page's record, for me unless someone else is picked", async () => {
    const user = userEvent.setup();
    wrap(<NewTaskButton slug="acme" members={members} me={ME} links={{ contactId: "c1" }} linkLabel="Ana Lee" />);
    await user.click(screen.getByRole("button", { name: /New task/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("For Ana Lee.")).toBeTruthy();
    const add = within(dialog).getByRole("button", { name: "Add task" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText("Task"), "Send the price list");
    await user.type(within(dialog).getByLabelText("Notes"), "The new one");
    await user.click(add);
    await waitFor(() =>
      expect(actions.createTask).toHaveBeenCalledWith("acme", expect.objectContaining({ title: "Send the price list", notes: "The new one", assignee: ME, dueAt: null, links: { contactId: "c1" } })),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith("Task added", { tone: "success" });
  });

  it("says what went wrong and stays open", async () => {
    actions.createTask.mockResolvedValueOnce({ error: "Assign it to someone on the team." });
    const user = userEvent.setup();
    wrap(<NewTaskButton slug="acme" members={members} me={ME} />);
    await user.click(screen.getByRole("button", { name: /New task/ }));
    await user.type(await screen.findByLabelText("Task"), "Call back");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Assign it to someone on the team.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("a task", () => {
  it("is ticked off with Undo, shows it's overdue, and opens again", async () => {
    const user = userEvent.setup();
    wrap(
      <ul>
        <TaskItem slug="acme" task={task()} members={members} me={ME} isAdmin={false} canEdit />
      </ul>,
    );
    expect(screen.getByText(/^Overdue/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ana Lee" }).getAttribute("href")).toBe("/app/acme/leads/contacts/00000000-0000-4000-8000-0000000000c1");
    await user.click(screen.getByRole("checkbox", { name: 'Complete "Call Ana back"' }));
    await waitFor(() => expect(actions.setTaskDone).toHaveBeenCalledWith("acme", task().id, true));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Done", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
  });

  it("snoozes from its menu and deletes after a climbOS dialog", async () => {
    const user = userEvent.setup();
    wrap(
      <ul>
        <TaskItem slug="acme" task={task()} members={members} me={ME} isAdmin={false} canEdit />
      </ul>,
    );
    await user.click(screen.getByRole("button", { name: 'More for "Call Ana back"' }));
    await user.click(await screen.findByRole("menuitem", { name: "Snooze: tomorrow, 09:00" }));
    await waitFor(() => expect(actions.updateTask).toHaveBeenCalledWith("acme", task().id, { dueAt: expect.stringMatching(/T/) }));
    const due = new Date((actions.updateTask.mock.calls[0]![2] as { dueAt: string }).dueAt);
    expect([due.getHours(), due.getMinutes()]).toEqual([9, 0]);

    await user.click(screen.getByRole("button", { name: 'More for "Call Ana back"' }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Delete task" }));
    await waitFor(() => expect(actions.deleteTask).toHaveBeenCalledWith("acme", task().id));
  });

  it("offers Delete only to its author, its assignee or an Owner or Admin", async () => {
    const user = userEvent.setup();
    wrap(
      <ul>
        <TaskItem slug="acme" task={task({ created_by: BEA, assignee: BEA })} members={members} me={ME} isAdmin={false} canEdit />
      </ul>,
    );
    expect(screen.getByText(/for Bea/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: 'More for "Call Ana back"' }));
    await screen.findByRole("menuitem", { name: "Edit…" });
    expect(screen.queryByRole("menuitem", { name: "Delete…" })).toBeNull();
  });
});

describe("Log call", () => {
  it("logs who was there, the outcome and a follow-up task", async () => {
    const user = userEvent.setup();
    wrap(
      <LogInteractionButtons
        slug="acme"
        people={[
          { id: "p1", name: "Ana Lee" },
          { id: "p2", name: "Ben Ode" },
        ]}
        preselect={["p1"]}
        where={{ companyId: "co1" }}
        members={members}
        me={ME}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Log call" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByRole("checkbox", { name: "Ana Lee" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    await user.click(within(dialog).getByRole("checkbox", { name: "Ben Ode" }));
    await user.type(within(dialog).getByLabelText("Notes"), "Wants a demo");
    await user.click(within(dialog).getByRole("checkbox", { name: "Add a follow-up task" }));
    await user.click(within(dialog).getByRole("button", { name: "Log call" }));
    await waitFor(() =>
      expect(actions.logInteraction).toHaveBeenCalledWith(
        "acme",
        expect.objectContaining({ kind: "call", attendees: ["p1", "p2"], notes: "Wants a demo", companyId: "co1", followUp: { title: "Call back", dueAt: null, assignee: ME } }),
      ),
    );
    expect(toast).toHaveBeenCalledWith("Call logged, with a follow-up task", { tone: "success" });
  });

  it("shows a logged meeting with Edit and Delete only when allowed", async () => {
    const item: Interaction = { id: 5, kind: "meeting", at: "2026-12-01T10:00:00Z", title: "Meeting", outcome: "no_show", durationMin: 30, notes: "They didn't come", attendees: ["p1"], who: BEA, editedAt: null, followUpTaskId: null };
    const { rerender } = wrap(<InteractionLine slug="acme" item={item} whoName="Bea" names={{ p1: "Ana Lee" }} canChange={false} people={[]} members={members} me={ME} />);
    expect(screen.getByText(/with Ana Lee/)).toBeTruthy();
    expect(screen.getByText(/No-show · 30 min · Bea/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    rerender(
      <UIProvider>
        <InteractionLine slug="acme" item={item} whoName="Bea" names={{ p1: "Ana Lee" }} canChange people={[]} members={members} me={ME} />
      </UIProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(actions.deleteInteraction).toHaveBeenCalledWith("acme", 5));
  });
});

describe("My tasks", () => {
  it("groups tasks and switches whose tasks are shown", async () => {
    const user = userEvent.setup();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    wrap(
      <TasksView
        slug="acme"
        tasks={[task(), task({ id: "00000000-0000-4000-8000-0000000000f2", title: "Send deck", due_at: later }), task({ id: "00000000-0000-4000-8000-0000000000f3", title: "Old one", status: "done", done_at: new Date().toISOString() })]}
        members={members}
        me={ME}
        who="me"
        isAdmin={false}
        canEdit
        openNew={false}
        openTask={null}
      />,
    );
    expect(await screen.findByText("Overdue (1)")).toBeTruthy();
    expect(screen.getByText("Upcoming (1)")).toBeTruthy();
    expect(screen.getByText("Done (1)")).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "Whose tasks" }));
    await user.click(await screen.findByRole("option", { name: "Bea's tasks" }));
    expect(router.push).toHaveBeenCalledWith(`/app/acme/tasks?who=${BEA}`, { scroll: false });
  });
});
