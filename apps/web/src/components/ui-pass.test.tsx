// @vitest-environment jsdom
// The 1.5.08 click-through: the shared menus close with Escape, a slow autosave shows a bar beside "Saving…", and
// the time zone field doesn't save "no zone" when its box is emptied to search again.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAVE_BAR_AFTER, SaveStatus } from "./autosave";
import { Combobox, matchesOption } from "./ui/combobox";
import { DropdownMenu, MenuItem } from "./ui/menu";
import { Select } from "./ui/select";
import { TimeZoneCombobox } from "./ui/time-zone-combobox";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A full mouse press, as apps/mac/scripts/click-probe.js does it. */
function press(el: HTMLElement) {
  const at = { bubbles: true, cancelable: true, composed: true, clientX: 4, clientY: 4, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true } as PointerEventInit;
  el.dispatchEvent(new PointerEvent("pointerdown", at));
  el.dispatchEvent(new MouseEvent("mousedown", at));
  el.focus();
  el.dispatchEvent(new PointerEvent("pointerup", at));
  el.dispatchEvent(new MouseEvent("mouseup", at));
  el.dispatchEvent(new MouseEvent("click", at));
}
/** Escape on whatever has focus, as a person (and the probe) presses it. */
const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("Escape closes the shared menus and pickers", () => {
  const cases: [string, () => React.ReactElement, () => HTMLElement][] = [
    ["Select (Digest time, Whose tasks, Reply label…)", () => <Select aria-label="Digest time" options={[{ value: "8", label: "8:00" }, { value: "9", label: "9:00" }]} />, () => screen.getByRole("combobox", { name: "Digest time" })],
    ["Combobox's Show options (time zones, Directory)", () => <Combobox aria-label="Time zone" options={[{ value: "Europe/London", label: "London" }, { value: "Europe/Paris", label: "Paris" }]} />, () => screen.getByRole("button", { name: "Show options" })],
    ["DropdownMenu (⋯)", () => <DropdownMenu trigger={<button type="button" aria-label="More">…</button>}><MenuItem>Open</MenuItem></DropdownMenu>, () => screen.getByRole("button", { name: "More" })],
  ];
  for (const [name, ui, trigger] of cases) {
    it(name, async () => {
      render(<main>{ui()}</main>);
      await act(async () => {
        press(trigger());
        await sleep(100);
      });
      expect(document.querySelector("[role=listbox],[role=menu]")).not.toBeNull();
      await act(async () => {
        escape();
        await sleep(100);
      });
      // Closed: gone, or hidden and marked closed (Base UI keeps a Select's list mounted). Behind other windows WebKit
      // holds the exit animation, which is what the probe saw ("layer still shown after Escape" with the window hidden).
      for (const l of document.querySelectorAll("[role=listbox],[role=menu]")) expect(l.closest("[hidden]") && l.closest("[data-closed]")).toBeTruthy();
      expect(document.querySelector("[aria-expanded=true]")).toBeNull();
    });
  }
});

describe("SaveStatus", () => {
  it("shows a bar beside Saving… once a save has run a moment, never while only waiting to save", () => {
    vi.useFakeTimers();
    const { rerender } = render(<SaveStatus state={{ status: "pending" }} onRetry={() => {}} />);
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    rerender(<SaveStatus state={{ status: "saving" }} onRetry={() => {}} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    act(() => void vi.advanceTimersByTime(SAVE_BAR_AFTER));
    expect(screen.getByRole("progressbar", { name: "Saving your change" })).toBeTruthy();
    expect(SAVE_BAR_AFTER).toBeLessThanOrEqual(400);
    rerender(<SaveStatus state={{ status: "saved" }} onRetry={() => {}} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("Saved")).toBeTruthy();
  });
});

describe("Time zone field", () => {
  const zones = [
    ...Array.from({ length: 400 }, (_, i) => ({ value: `Region/City_${i}`, label: `City ${i}`, region: "Region", offset: "GMT+1" })),
    { value: "Europe/London", label: "London", region: "Europe", offset: "GMT" },
  ];

  it("keeps the saved zone when the box is emptied or a search matches nothing", async () => {
    const change = vi.fn();
    render(<TimeZoneCombobox name="time_zone" aria-label="Time zone" options={zones} defaultValue="Europe/London" onValueChange={change} />);
    const input = screen.getByRole("combobox", { name: "Time zone" }) as HTMLInputElement;
    await act(async () => {
      input.focus();
      setValue(input, "");
      await sleep(20);
      setValue(input, "climbos probe");
      await sleep(20);
    });
    expect(change).not.toHaveBeenCalled();
    expect((document.querySelector('input[name="time_zone"]') as HTMLInputElement).value).toBe("Europe/London");
  });

  it("matches every word, with the query changing between calls", () => {
    const london = zones.at(-1)!;
    expect(matchesOption(london, "europe lon")).toBe(true);
    expect(matchesOption(london, "paris")).toBe(false);
    expect(matchesOption(london, "")).toBe(true);
    expect(matchesOption({ ...london, keywords: "Europe GMT" }, "gmt")).toBe(true);
    // A long list filters quickly: each row's text is normalised once, not on every key.
    const t0 = performance.now();
    for (const q of ["l", "lo", "lon", "lond", "londo", "london"]) zones.filter((z) => matchesOption(z, q));
    expect(performance.now() - t0).toBeLessThan(100);
  });
});
