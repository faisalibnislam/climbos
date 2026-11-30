// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const setPartnerStage = vi.hoisted(() => vi.fn());
vi.mock("@/app/partner-actions", () => ({ setPartnerStage, addPartner: vi.fn() }));

import { StageSelect } from "./add-partner-form";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => setPartnerStage.mockReset());
afterEach(cleanup);

async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Stage for Jo" }));
  await user.click(await screen.findByRole("option", { name }));
}

describe("StageSelect", () => {
  it("shows the new stage at once, before the save finishes", async () => {
    let finish!: (v: unknown) => void;
    setPartnerStage.mockReturnValue(new Promise((r) => (finish = r)));
    const user = userEvent.setup();
    render(<StageSelect slug="acme" id="p1" name="Jo" stage="prospect" />);
    await pick(user, "Active");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Stage for Jo" }).textContent).toContain("Active"));
    const fd = setPartnerStage.mock.calls[0]![1] as FormData;
    expect([fd.get("slug"), fd.get("id"), fd.get("stage")]).toEqual(["acme", "p1", "active"]);
    finish({ ok: "Saved" });
  });

  it("goes back to the saved stage and says why when the save fails", async () => {
    setPartnerStage.mockResolvedValue({ error: "We couldn't change the stage. Try again." });
    const user = userEvent.setup();
    render(<StageSelect slug="acme" id="p1" name="Jo" stage="prospect" />);
    await pick(user, "Paused");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "We couldn't change the stage. Try again.");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Stage for Jo" }).textContent).toContain("Prospect"));
  });
});
