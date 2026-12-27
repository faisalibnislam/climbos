// @vitest-environment happy-dom
// A number that is typed over, in a pretend browser. Firefox and Chromium lose the selection of a text that changes, as this one does; Safari keeps it.
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { clear, draw, said } from "@/screens/dom.fixture";
import { NumberField } from "./kit";

afterEach(clear);
const field = () => document.querySelector<HTMLInputElement>("input")!, picked = () => field().value.slice(field().selectionStart!, field().selectionEnd!);
/** Types as a browser does: over what is selected, else at the caret. */
const keys = async (text: string) => { for (const k of text) await act(async () => { const e = field(), [a, b] = [e.selectionStart!, e.selectionEnd!], next = e.value.slice(0, a) + k + e.value.slice(b); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, next); e.setSelectionRange(a + 1, a + 1); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
const enter = () => act(async () => field().focus()), leave = () => act(async () => field().blur());
function Limit({ told, onWrong, live, start = 2000 }: { told?: (n: number) => void; onWrong?: (why: string | null) => void; live?: boolean; start?: number }) {
  const [n, setN] = useState(start);
  return <><NumberField label="Limit" min={100} max={50_000} value={n} onChange={(v) => { told?.(v); setN(v); }} onWrong={onWrong} live={live} /><button type="button" onClick={() => setN(700)}>Another kind</button></>;
}

test("the whole number is selected when the field is entered, so typing replaces it", async () => {
  await draw(<Limit />);
  expect(field().value).toBe("2,000");
  await enter(); expect(picked()).toBe("2000");
  await keys("500"); expect(field().value).toBe("500");
  await leave(); expect(field().value).toBe("500");
});
test("a click selects it too, and a second click puts the caret where it was", async () => {
  await draw(<Limit />);
  const mouse = (type: string) => act(async () => { field().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });
  // A browser puts the caret where the mouse is after the field has the focus.
  await mouse("mousedown"); await enter(); field().setSelectionRange(2, 2); await mouse("mouseup");
  expect(picked()).toBe("2000");
  await mouse("mousedown"); field().setSelectionRange(2, 2); await mouse("mouseup");
  expect(field().selectionStart).toBe(2); expect(picked()).toBe("");
  // Safari still has all of it selected here, and puts its caret in once the mouse is let go, unless it is told not to.
  await leave(); await mouse("mousedown"); await enter(); expect(picked()).toBe("2000"); const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true }); await act(async () => { field().dispatchEvent(up); }); expect(up.defaultPrevented).toBe(true);
});
test("a number above the most is said and never taken", async () => {
  const told = vi.fn(), wrong = vi.fn(); await draw(<Limit told={told} onWrong={wrong} />);
  await enter(); await keys("2000500");
  expect(said()).toContain("At most 50,000"); expect(wrong).toHaveBeenLastCalledWith("At most 50,000");
  await leave();
  expect(told).not.toHaveBeenCalled(); expect(field().value).toBe("2000500"); expect(field().getAttribute("aria-invalid")).toBe("true");
  await enter(); expect(picked()).toBe("2000500"); await keys("900"); await leave();
  expect(told).toHaveBeenLastCalledWith(900); expect(wrong).toHaveBeenLastCalledWith(null); expect(said()).not.toContain("At most");
});
test("where nothing waits for it, the field also says what still holds", async () => {
  await draw(<Limit />); await enter(); await keys("60000"); await leave();
  expect(said()).toContain("At most 50,000. It is still 2,000.");
});
test("a number set from elsewhere takes the place of one that was refused", async () => {
  await draw(<Limit />); await enter(); await keys("60000"); await leave();
  await act(async () => document.querySelector("button")!.click());
  expect(field().value).toBe("700"); expect(said()).not.toContain("At most");
});
test("a field that is read while it is typed in tells each number that fits", async () => {
  const told = vi.fn(); await draw(<Limit told={told} live />);
  await enter(); await keys("5000"); expect(told.mock.calls.map(([n]) => n)).toEqual([500, 5000]);
  expect(field().value).toBe("5000"); await leave(); expect(field().value).toBe("5,000");
});
