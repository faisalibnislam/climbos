// @vitest-environment happy-dom
// The People page opens with the group and its people. Its name and description are changed in a sheet that saves by itself.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams("set=mine"), usePathname: () => "/app/visitors" }));
const { draw, clear, said, find, click, type } = await import("./dom.fixture");
const { server, askedFor, wait, Team, person } = await import("./audit.fixture");
const { refresh, Problem } = await import("@/lib/call"), { Visitors } = await import("./visitors");

const group = (names: string[]) => [{ id: "mine", name: "Tea lovers", about: "They drink tea.", people: JSON.stringify(names.map(person)), hidden: false }];
beforeEach(() => { server.asked = []; server.answer = (fn) => (fn === "runs.sets" ? group(["Ann", "Bob", "Cat", "Dan", "Eve", "Fay", "Gus"]) : null); refresh("runs.sets"); });
afterEach(clear);

test("the group and its people come first, and the form is not on the page", async () => {
  await draw(<Team><Visitors /></Team>); await wait();
  expect(document.querySelector("h1")!.textContent).toBe("People"); expect(said()).toContain("7 people in Tea lovers"); expect(said()).toContain("They drink tea.");
  expect(document.querySelector(".hill")).toBeNull(); expect(document.querySelector("[aria-label='Group name']")).toBeNull();
});
test("a name typed in Edit group is kept when the sheet closes, once", async () => {
  await draw(<Team><Visitors /></Team>); await wait();
  await click("button", "Edit group"); await type("Group name", "Coffee lovers"); await click("button", "Done"); await wait(); await new Promise((r) => setTimeout(r, 400)); await wait();
  expect(find("button", "Done")).toBeUndefined();
  expect(askedFor("people.save").map((a) => a.name)).toEqual(["Coffee lovers"]);
});
test("an error about one group goes away when another is opened", async () => {
  server.answer = (fn) => { if (fn === "runs.sets") return group(["Ann", "Bob"]); if (fn === "people.save") throw new Problem("server", "The group couldn’t be saved."); return null; }; refresh("runs.sets");
  await draw(<Team><Visitors /></Team>); await wait();
  await click("button", "More for Ann"); await click("menuitem", "Delete…"); await click("button", "Delete"); await wait();
  expect(said()).toContain("The group couldn’t be saved.");
  await click("combobox", "Group"); await click("option", /Everyday people/); await wait();
  expect(said()).toContain("in Everyday people"); expect(said()).not.toContain("The group couldn’t be saved.");
});
