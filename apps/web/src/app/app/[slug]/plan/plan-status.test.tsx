// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/app/actions";
import { AdviceActions, AdviceStatusTag } from "./advice-status";
import { PlanStatusActions, PlanStatusTag } from "./plan-status";
import { StatusScope } from "./status-scope";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function PlanItem({ status, action }: { status: string; action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  return (
    <StatusScope action={action} status={status} fields={{ id: "item-1" }}>
      <PlanStatusTag />
      <PlanStatusActions />
    </StatusScope>
  );
}

describe("plan item status", () => {
  it("shows the new status at once and rolls back when the action returns an error", async () => {
    const user = userEvent.setup();
    const result = deferred<FormState>();
    const action = vi.fn<(s: FormState, fd: FormData) => Promise<FormState>>(() => result.promise);
    render(<PlanItem status="suggested" action={action} />);
    expect(screen.queryByText("On the list")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add to my list" }));
    // Optimistic: the tag and the next action show before the server answers.
    expect(screen.getByText("On the list")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark done" })).toBeTruthy();
    const fd = action.mock.calls[0][1];
    expect(fd.get("id")).toBe("item-1");
    expect(fd.get("status")).toBe("accepted");

    await act(async () => result.resolve({ error: "We couldn't change this item. Try again." }));
    // Rolled back, with the reason.
    expect(screen.queryByText("On the list")).toBeNull();
    expect(screen.getByRole("button", { name: "Add to my list" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("We couldn't change this item. Try again.");
  });

  it("keeps the new status once the server confirms it", async () => {
    const user = userEvent.setup();
    const result = deferred<FormState>();
    const action = vi.fn(() => result.promise);
    const { rerender } = render(<PlanItem status="accepted" action={action} />);
    await user.click(screen.getByRole("button", { name: "Mark done" }));
    expect(screen.getByText("Done")).toBeTruthy();
    // The page refresh brings the saved status with the action's result.
    await act(async () => {
      rerender(<PlanItem status="done" action={action} />);
      result.resolve({ ok: "Saved." });
    });
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks a recommendation done or dismissed optimistically", async () => {
    const user = userEvent.setup();
    const result = deferred<FormState>();
    const action = vi.fn<(s: FormState, fd: FormData) => Promise<FormState>>(() => result.promise);
    render(
      <StatusScope action={action} status="new" fields={{ slug: "acme", rec: "rec-1" }}>
        <AdviceStatusTag />
        <AdviceActions full />
      </StatusScope>,
    );
    await user.click(screen.getByRole("button", { name: "Not for us" }));
    expect(screen.getByText("Not for us")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(action.mock.calls[0][1].get("rec")).toBe("rec-1");
    await act(async () => result.resolve({ error: "We couldn't change this recommendation. Try again." }));
    expect(screen.getByRole("button", { name: "Not for us" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});
