// @vitest-environment jsdom
// Pipeline basics (G13): moving a deal to Lost asks why, and Owners and Admins edit the stages with autosave.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  moveDealStage: vi.fn(async (..._: unknown[]) => ({})),
  savePipelineStages: vi.fn(async (_slug: string, stages: { key: string | null; name: string; probability: number }[]) => ({
    ok: true as const,
    stages: stages.map((s, i) => ({ ...s, key: s.key ?? `snew${i}` })),
  })),
  deletePipelineStage: vi.fn(async (..._: unknown[]) => ({ moved: 2 })),
  deleteDeal: vi.fn(),
  updateDeal: vi.fn(),
}));
vi.mock("@/app/crm-actions", () => actions);

import { StagePicker } from "./[id]/deal-forms";
import { StagesEditor, stagesProblem } from "./stages-editor";
import { DEFAULT_STAGES } from "./stages";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Lost reason", () => {
  it("asks why before moving a deal to Lost, and saves the reason and note", async () => {
    render(<StagePicker slug="acme" id="d1" stage="booked" title="Smile Dental" stages={DEFAULT_STAGES} />);
    fireEvent.click(screen.getByRole("radio", { name: "Lost" }));
    expect(actions.moveDealStage).not.toHaveBeenCalled();
    expect(await screen.findByText("Why was Smile Dental lost?")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Went cheaper" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark as lost" })));
    expect(actions.moveDealStage).toHaveBeenCalledWith("acme", "d1", "lost", { reason: "price", note: "Went cheaper" });
  });

  it("moves to other stages at once", async () => {
    actions.moveDealStage.mockClear();
    render(<StagePicker slug="acme" id="d1" stage="lead" stages={DEFAULT_STAGES} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Qualified" })));
    expect(actions.moveDealStage).toHaveBeenCalledWith("acme", "d1", "qualified", undefined);
  });
});

describe("StagesEditor", () => {
  it("adds a stage before Won and Lost and saves the order", async () => {
    render(<StagesEditor slug="acme" stages={DEFAULT_STAGES} counts={{ lead: 3 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit stages" }));
    const add = await screen.findByRole("button", { name: "Add a stage" });
    vi.useFakeTimers();
    fireEvent.click(add);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const saved = actions.savePipelineStages.mock.calls.at(-1)![1];
    expect(saved.map((s) => s.key)).toEqual(["lead", "qualified", "booked", null, "won", "lost"]);
    expect(saved[3]).toEqual({ key: null, name: "Stage 4", probability: 50 });
  });

  it("says what the database would refuse", () => {
    const rows = DEFAULT_STAGES.map((s) => ({ id: s.key, ...s }));
    expect(stagesProblem(rows)).toBeNull();
    expect(stagesProblem([...rows, { id: "x", key: null, name: "won", probability: 1 }])).toMatch(/same name/);
    expect(stagesProblem([...rows, { id: "x", key: null, name: " ", probability: 1 }])).toMatch(/name/);
  });

  it("moves a stage's deals before deleting it", async () => {
    render(<StagesEditor slug="acme" stages={DEFAULT_STAGES} counts={{ booked: 2 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit stages" }));
    const deletes = await screen.findAllByRole("button", { name: "Delete" });
    // Qualified and Booked can go; Lead, Won and Lost can't.
    expect(deletes).toHaveLength(2);
    fireEvent.click(deletes[1]!);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete Booked or quoted" })));
    expect(actions.deletePipelineStage).toHaveBeenCalledWith("acme", "booked", "lead");
  });
});
