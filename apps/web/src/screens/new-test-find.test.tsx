// @vitest-environment happy-dom
// The search over the types of test and the ready tasks, used as a person would: typing, the arrow keys, Enter and Escape. Nothing here reaches the cloud.
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
const { all, clear, click, draw, find, said, type } = await import("./dom.fixture"), { opened, TypeChooser } = await import("./new-test-types"), { ReadyTasks } = await import("./ready-tasks"), { blank } = await import("./app");
type Draft = import("./app").Draft; type SubjectType = import("@climbos/engine").SubjectType;

const SEARCH = "Search the types of test", box = () => document.querySelector<HTMLInputElement>(`input[aria-label="${SEARCH}"]`)!, options = () => all("option").map((o) => o.querySelector("span span")!.textContent), active = () => document.getElementById(box().getAttribute("aria-activedescendant") ?? "")?.querySelector("span span")?.textContent;
const key = async (k: string) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); await act(async () => { box().dispatchEvent(e); }); return e.defaultPrevented; };
const chosen: (SubjectType | null)[] = [];
function Chooser() { const [t, setT] = useState<SubjectType>("website"); return <TypeChooser value={t} onChange={(x) => { chosen.push(x); setT(x); }} websites={<button type="button">Competitor battle</button>}><button type="button">Whole campaign</button></TypeChooser>; }
beforeEach(() => { chosen.length = 0; opened.tab = null; });
afterEach(clear);

describe("search over the types", () => {
  test("shows what fits in place of the tabs, and the tabs again when it is empty", async () => {
    await draw(<Chooser />); expect(all("tab").length).toBeGreaterThan(5);
    await type(SEARCH, "logo"); expect([all("tab").length, options()[0], box().getAttribute("aria-expanded")]).toEqual([0, "Quick look", "true"]);
    await type(SEARCH, ""); expect(all("tab").length).toBeGreaterThan(5);
  });
  test("the arrows go through the results and round, Enter takes one and opens its tab", async () => {
    await draw(<Chooser />); await type(SEARCH, "email");
    const names = options(); expect([names.length > 2, active()]).toEqual([true, names[0]]);
    expect(await key("ArrowDown")).toBe(true); expect(active()).toBe(names[1]);
    await key("ArrowUp"); await key("ArrowUp"); expect(active()).toBe(names.at(-1));
    await key("ArrowDown"); expect(active()).toBe(names[0]);
    expect(await key("Enter")).toBe(true);
    expect([chosen.length, box().value]).toEqual([1, ""]);
    expect(document.activeElement!.getAttribute("aria-checked")).toBe("true");
    await type(SEARCH, "receipt"); await key("Enter");
    expect([chosen.at(-1), find("tab", "Email")!.getAttribute("aria-selected"), document.activeElement!.textContent]).toEqual(["productEmail", "true", expect.stringContaining("Product email")]);
  });
  test("a press takes one too, also the type that is chosen already", async () => {
    await draw(<Chooser />); await click("tab", "Email"); await type(SEARCH, "home page"); await click("option", /Website/);
    expect(chosen).toEqual(["website"]); expect(find("radio", /^Website/)!.getAttribute("aria-checked")).toBe("true");
  });
  test("Escape clears it, and Enter in it never sends the form", async () => {
    await draw(<Chooser />); expect(await key("Enter")).toBe(true); await type(SEARCH, "logo"); expect(await key("Escape")).toBe(true); expect(box().value).toBe(""); expect(chosen).toEqual([]);
  });
  test("nothing found says what to do, and a page is one press away", async () => {
    await draw(<Chooser />); await type(SEARCH, "zebra"); expect(await key("Enter")).toBe(true);
    expect(said()).toContain("Nothing is called “zebra” here."); expect(said()).toContain("Try another word, or test it as a page"); expect(chosen).toEqual([]);
    await click("button", "Test it as a page"); expect(chosen).toEqual(["page"]); expect(box().value).toBe("");
  });
  test("finds the battle and the whole campaign as they stand in their tabs", async () => {
    await draw(<Chooser />); await type(SEARCH, "rivals"); expect(find("button", "Competitor battle")).toBeDefined();
    await type(SEARCH, "campaign"); expect(find("button", "Whole campaign")).toBeDefined(); expect(find("button", "Competitor battle")).toBeUndefined();
  });
});

describe("ready tasks", () => {
  let now: Draft;
  function Form({ start = {} }: { start?: Partial<Draft> }) { const [d, setD] = useState<Draft>({ ...blank(), mode: "task", ...start }); now = d; return <ReadyTasks d={d} set={(part) => setD({ ...d, ...part })} />; }
  test("one press fills the task and says what shows success and what never happens", async () => {
    await draw(<Form />); await click("button", "Contact support");
    expect(now.task).toMatch(/send them your question/); expect(now.goalPage).toBe("/thank-you*");
    expect(find("button", "Contact support")!.getAttribute("aria-pressed")).toBe("true");
    expect(said()).toContain("last button"); expect(said()).toContain("Nobody gets a message");
    await click("button", "Find the price"); expect([now.goalPage, find("button", "Contact support")!.getAttribute("aria-pressed")]).toEqual(["", "false"]);
  });
  test("what somebody typed comes back with one press", async () => {
    await draw(<Form start={{ task: "Buy a mug", goalPage: "/thanks" }} />); expect(find("button", "Put back what I typed")).toBeUndefined();
    await click("button", "Find the price"); await click("button", "Contact support"); await click("button", "Put back what I typed");
    expect(now).toMatchObject({ task: "Buy a mug", goalPage: "/thanks", goalText: "" }); expect(find("button", "Put back what I typed")).toBeUndefined();
  });
});
