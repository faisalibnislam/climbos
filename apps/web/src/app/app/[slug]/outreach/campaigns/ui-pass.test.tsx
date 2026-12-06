// @vitest-environment jsdom
// The 1.5.08 click-through over Outreach: the campaign row's ⋯ menu opens at once with nothing to load, and the
// People tab's "Lead list" opens its list inside the window (no form post, no reload).
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  archiveCampaign: vi.fn(),
  createCampaign: vi.fn(),
  deleteCampaignDraft: vi.fn(),
  duplicateCampaign: vi.fn(),
  setCampaignPaused: vi.fn(),
  setWorkspaceOutreachPaused: vi.fn(),
  addPeople: vi.fn(),
  removePerson: vi.fn(),
  writeFirstLines: vi.fn(),
}));
vi.mock("@/app/outreach-campaign-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/app/acme/outreach/campaigns", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));

import { ConfirmProvider } from "@/components/ui/confirm";
import { CampaignRowActions } from "./list-controls";
import { AddPeopleForm } from "./[id]/people/people-forms";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A full mouse press, as apps/mac/scripts/click-probe.js does it (Base UI opens on pointer down). */
function press(el: HTMLElement) {
  const at = { bubbles: true, cancelable: true, composed: true, clientX: 4, clientY: 4, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true } as PointerEventInit;
  el.dispatchEvent(new PointerEvent("pointerdown", at));
  el.dispatchEvent(new MouseEvent("mousedown", at));
  el.focus();
  el.dispatchEvent(new PointerEvent("pointerup", at));
  el.dispatchEvent(new MouseEvent("mouseup", at));
  el.dispatchEvent(new MouseEvent("click", at));
}
const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
  vi.stubGlobal("fetch", fetchSpy);
  for (const f of Object.values(actions)) f.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("campaign row menu", () => {
  it("opens with every item at once and loads nothing", async () => {
    render(
      <ConfirmProvider>
        <CampaignRowActions slug="acme" id="c1" name="New campaign" status="draft" archived={false} canEdit />
      </ConfirmProvider>,
    );
    // Everything the menu shows comes with the row: opening it sends no request and runs no action, so there is no
    // wait to show a bar for (the probe's 1590 ms was an earlier press's request still running, click-probe.js).
    act(() => press(screen.getByRole("button", { name: "Actions for New campaign" })));
    const menu = await screen.findByRole("menu");
    const items = [...menu.querySelectorAll("[role=menuitem]")].map((e) => e.textContent);
    expect(items).toEqual(["Open", "Sequence", "People", "Schedule", "Settings", "Duplicate", "Archive", "Delete draft"]);
    await act(() => sleep(50));
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const f of Object.values(actions)) expect(f).not.toHaveBeenCalled();
    act(() => escape());
    await act(() => sleep(50));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("People › Add people › Lead list", () => {
  it("opens the list in place: no form post, no navigation, and Escape closes it", async () => {
    const submitted = vi.fn((e: SubmitEvent) => e.preventDefault());
    document.addEventListener("submit", submitted);
    const href = window.location.href;
    render(<AddPeopleForm slug="acme" batchId="c1" lists={[{ id: "l1", name: "Leeds dentists" }, { id: "l2", name: "Vets" }]} preset={{ companies: [], people: [] }} />);
    const trigger = screen.getByRole("combobox", { name: "Lead list" });
    expect(trigger.getAttribute("type")).toBe("button");
    await act(async () => {
      press(trigger);
      await sleep(100);
    });
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Leeds dentists" })).toBeTruthy();
    await act(async () => {
      escape();
      await sleep(100);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(submitted).not.toHaveBeenCalled();
    expect(actions.addPeople).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.location.href).toBe(href);
    document.removeEventListener("submit", submitted);
  });
});
