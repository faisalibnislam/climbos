// @vitest-environment happy-dom
// The password, the last day and the downloads of a shared link, as whoever shares it sets them.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/app", useSearchParams: () => new URLSearchParams() }));
const { clear, click, draw, find, said, type } = await import("./dom.fixture"), { askedFor, refuse, server, Team, wait } = await import("./audit.fixture");
const { LinkAccess } = await import("./report-sharing"), { DayPick, monthOf } = await import("@/ui/day-pick");
type Access = Parameters<typeof LinkAccess>[0]["access"];
const none = { password: false, last: null, download: false }, NOW = new Date(2027, 0, 11, 9).getTime();
const show = (access: Access = none, kind: "report" | "work" = "report") => draw(<Team><LinkAccess kind={kind} id="r1" access={access} /></Team>);
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); server.asked = []; server.answer = (_, a: Record<string, unknown>) => ({ ...none, ...("password" in a ? { password: a.password !== null } : {}) }); });
afterEach(async () => { await clear(); vi.useRealTimers(); });
const press = (e: Element | null | undefined, key: string) => act(async () => { e!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

describe("the password", () => {
  test("is typed, set once, and never shown again", async () => {
    await show(); expect(said()).toContain("Anyone with the link can open it."); await click("button", "Set a password"); await type("New password", "blue"); expect(find("button", "Save")!.hasAttribute("disabled")).toBe(true); expect(said()).toContain("At least 6 characters");
    await type("New password", "blue river 42"); expect(askedFor("links.setAccess")).toEqual([]); await click("button", "Save"); await wait();
    expect(askedFor("links.setAccess")).toEqual([{ team: "t1", kind: "report", id: "r1", password: "blue river 42" }]); expect(document.querySelector("input[aria-label='New password']")).toBeNull();
    await show({ ...none, password: true }); expect(said()).toContain("It is set. Send it to whoever gets the link."); await clear(); await show({ ...none, password: true }); expect(said()).toContain("People need it to open the link."); expect(document.body.innerHTML).not.toContain("blue river"); expect(find("button", "Change")).toBeTruthy();
  });
  test("goes with Enter, which doesn't close the sheet around it, and Cancel sets nothing", async () => {
    const sent = vi.fn(); await draw(<Team><form onSubmit={sent}><LinkAccess kind="work" id="w1" access={none} /></form></Team>); await click("button", "Set a password"); await type("New password", "blue river 42"); await press(document.querySelector("input[aria-label='New password']"), "Enter"); await wait();
    expect(askedFor("links.setAccess")).toMatchObject([{ kind: "work", id: "w1", password: "blue river 42" }]); expect(sent).not.toHaveBeenCalled();
    await click("button", "Set a password"); await click("button", "Cancel"); expect(find("button", "Set a password")).toBeTruthy(); expect(askedFor("links.setAccess")).toHaveLength(1);
  });
  test("is taken away again, and what went wrong is said", async () => {
    await show({ ...none, password: true }); await click("button", "Remove"); await wait(); expect(askedFor("links.setAccess")).toMatchObject([{ password: null }]);
    server.answer = () => refuse("Share the report first.", "not_found"); await click("button", "Remove"); await wait(); expect(said()).toContain("Share the report first.");
  });
});
describe("the last day", () => {
  test("is picked from a month of climbOS's own, never from the browser's, and saved at once with the zone", async () => {
    await show(); expect(document.querySelector("input[type=date]")).toBeNull(); expect(said()).toContain("It works until you turn it off."); await click("button", "Last day: None"); await wait();
    expect(said()).toContain("January 2027"); expect(find("button", /January 10, 2027/)!.hasAttribute("disabled")).toBe(true); expect(find("button", /January 11, 2027/)!.hasAttribute("disabled")).toBe(false);
    await click("button", "Next month"); expect(said()).toContain("February 2027"); await click("button", /February 14, 2027/); await wait();
    expect(askedFor("links.setAccess")).toEqual([{ team: "t1", kind: "report", id: "r1", last: { day: "2027-02-14", zone: Intl.DateTimeFormat().resolvedOptions().timeZone } }]);
  });
  test("can be walked through with the keyboard", async () => {
    const got: (string | null)[] = []; await draw(<DayPick label="Last day" value="2027-01-30" empty="None" from="2027-01-11" onChange={(d) => got.push(d)} />); await click("button", /^Last day:/); await wait();
    const now = () => document.querySelector("[data-day][tabindex='0']"); expect(now()!.getAttribute("data-day")).toBe("2027-01-30"); await press(now(), "ArrowRight"); await press(now(), "ArrowRight"); expect(now()!.getAttribute("data-day")).toBe("2027-02-01"); expect(said()).toContain("February 2027");
    await press(now(), "ArrowUp"); expect(now()!.getAttribute("data-day")).toBe("2027-01-25"); await press(now(), "PageUp"); expect(now()!.getAttribute("data-day")).toBe("2027-01-11"); await act(async () => (now() as HTMLElement).click()); expect(got).toEqual(["2027-01-11"]);
  });
  test("that is set is named, can be taken away, and once over the link is said to be off", async () => {
    await show({ ...none, last: { day: "2027-01-31", zone: "Asia/Dhaka", over: false } }); expect(said()).toMatch(/It works until that day ends \(Dhaka time\)\./); await click("button", /^Last day: .*31/); await wait(); await click("button", "No last day"); await wait(); expect(askedFor("links.setAccess")).toMatchObject([{ last: null }]);
    await show({ ...none, last: { day: "2027-01-01", zone: "UTC", over: true } }); expect(said()).toContain("That day is over, so the link is off. Pick a later one to open it again.");
  });
  test("a month is whole weeks from Monday or Sunday, with every day once", () => {
    const m = monthOf("2027-02", 1); expect(m.flat()).toHaveLength(28); expect([m[0]![0], m.at(-1)!.at(-1)]).toEqual(["2027-02-01", "2027-02-28"]);
    const s = monthOf("2027-01", 7); expect(s.every((w) => w.length === 7)).toBe(true); expect(s[0]).toEqual([null, null, null, null, null, "2027-01-01", "2027-01-02"]); expect(s.flat().filter(Boolean)).toHaveLength(31); expect(monthOf("2028-02", 1).flat().filter(Boolean)).toHaveLength(29);
  });
});
test("downloads are off until somebody turns them on", async () => {
  await show(); expect(find("switch", "Downloads")!.getAttribute("aria-checked")).toBe("false"); await click("switch", "Downloads"); await wait(); expect(askedFor("links.setAccess")).toEqual([{ team: "t1", kind: "report", id: "r1", download: true }]);
  await show({ ...none, download: true }); expect(find("switch", "Downloads")!.getAttribute("aria-checked")).toBe("true");
});
test("a wait over half a second shows a bar", async () => { server.answer = () => new Promise(() => {}); await show(); await click("switch", "Downloads"); expect(find("status", "Saving")).toBeTruthy(); });
