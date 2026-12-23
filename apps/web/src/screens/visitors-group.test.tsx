// @vitest-environment happy-dom
// The People page opens with the group and its faces. Its name and description are changed in a sheet that saves by itself.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams("set=mine"), usePathname: () => "/app/visitors" }));
const { draw, clear, said, find, click, type } = await import("./dom.fixture");
const { server, askedFor, wait, Team, person } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call"), { Visitors } = await import("./visitors");

const group = (names: string[]) => [{ id: "mine", name: "Tea lovers", about: "They drink tea.", people: JSON.stringify(names.map(person)), hidden: false }];
beforeEach(() => { server.asked = []; server.answer = (fn) => (fn === "runs.sets" ? group(["Ann", "Bob", "Cat", "Dan", "Eve", "Fay", "Gus"]) : null); refresh("runs.sets"); });
afterEach(clear);

test("six faces stand on the hill, each a button with a name, and the form is not on the page", async () => {
  await draw(<Team><Visitors /></Team>); await wait();
  expect(document.querySelector("h1")!.textContent).toBe("Tea lovers"); expect(said()).toContain("They drink tea.");
  const faces = [...document.querySelectorAll(".hill-stand button")].map((b) => b.getAttribute("aria-label"));
  expect(new Set(faces).size).toBe(6); expect(faces[0]).toMatch(/^Ann, /);
  expect(document.querySelector("[aria-label='Group name']")).toBeNull();
  await click("button", /^Ann, /);
  expect(said()).toContain("Edit Ann");
});
test("a name typed in Edit group is kept when the sheet closes, once", async () => {
  await draw(<Team><Visitors /></Team>); await wait();
  await click("button", "Edit group"); await type("Group name", "Coffee lovers"); await click("button", "Done"); await wait(); await new Promise((r) => setTimeout(r, 400)); await wait();
  expect(find("button", "Done")).toBeUndefined();
  expect(askedFor("people.save").map((a) => a.name)).toEqual(["Coffee lovers"]);
});
