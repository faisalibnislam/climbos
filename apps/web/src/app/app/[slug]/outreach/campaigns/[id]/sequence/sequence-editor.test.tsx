// @vitest-environment jsdom
// Task steps in the sequence editor (G24): add one, choose what it is, and the preview says it's a task, not an email.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveSteps = vi.hoisted(() => vi.fn(async (..._: unknown[]) => ({ ok: true })));
vi.mock("@/app/outreach-campaign-actions", () => ({ saveSteps }));
vi.mock("@/app/outreach-template-actions", () => ({ listTemplates: vi.fn(async () => ({ templates: [] })), saveTemplate: vi.fn(), deleteTemplate: vi.fn() }));

import { SequenceEditor } from "./sequence-editor";

afterEach(cleanup);

const footer = { senderName: "Ada", postalAddress: "1 Main St" };

describe("SequenceEditor task steps", () => {
  it("adds a task after the emails and saves it", async () => {
    vi.useFakeTimers();
    render(<SequenceEditor slug="acme" id="c1" initial={[{ subject: "Hi", body: "Hello" }]} readOnly={false} people={[]} footer={footer} results={{}} winners={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a task" }));
    expect(screen.getByRole("heading", { name: "Step 2: Task" })).toBeTruthy();
    expect(screen.getByText("Task: Visit their LinkedIn profile")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("What to do"), { target: { value: "Connect with a note." } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    vi.useRealTimers();
    expect(saveSteps).toHaveBeenLastCalledWith("acme", "c1", [
      { subject: "Hi", body: "Hello" },
      { type: "task", task: "linkedin_visit", body: "Connect with a note.", delay_days: 2 },
    ]);
  });

  it("shows a saved call step read-only", () => {
    render(
      <SequenceEditor
        slug="acme"
        id="c1"
        initial={[
          { subject: "Hi", body: "Hello" },
          { type: "task", task: "call", body: "Ring them.", delay_days: 3 },
        ]}
        readOnly
        people={[]}
        footer={footer}
        results={{}}
        winners={{}}
      />,
    );
    expect(screen.getByText("Task: Call them")).toBeTruthy();
    expect((screen.getByLabelText("What to do") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Add a task" })).toBeNull();
  });
});
