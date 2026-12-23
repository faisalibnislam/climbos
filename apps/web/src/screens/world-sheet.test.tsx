// @vitest-environment happy-dom
// Adding people from a country: ready ones with one press, others written on the spot, and nobody twice.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/visitors" }));
const { draw, clear, said, find, click, type } = await import("./dom.fixture");
const { server, askedFor, wait, Team, person } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call"), { WorldSheet } = await import("./world-sheet"), { HomeAndHabits } = await import("./visitors");

const list = (one = false, two = false) => ({ ready: [{ code: "bd", name: "Bangladesh", groups: [{ id: "bd-1", name: "Bangladesh", about: "", added: one }, { id: "bd-2", name: "Bangladesh 2", about: "", added: two }] }], others: [{ code: "ci", name: "Côte d’Ivoire" }, { code: "ke", name: "Kenya" }] });
const open = async (l: object, done = vi.fn()) => { server.answer = (fn) => (fn === "world.list" ? l : fn === "world.add" ? { id: "x" } : fn === "people.write" ? { people: [person("a"), person("b")] } : null); refresh("world.list"); await draw(<Team><WorldSheet onClose={() => {}} onDone={done} /></Team>); await wait(60); return done; };
beforeEach(() => { server.asked = []; });
afterEach(clear);

test("adds the first fifty, then the other fifty, and then there is nothing left to add", async () => {
  const done = await open(list()); await click("button", "Add Bangladesh"); await wait(60);
  expect(askedFor("world.add")).toMatchObject([{ id: "bd-1" }]); expect(done).toHaveBeenCalledWith("bd-1"); await clear();
  await open(list(true)); await click("button", "Add 50 more from Bangladesh"); await wait(60); expect(askedFor("world.add")[1]).toMatchObject({ id: "bd-2" }); await clear();
  await open(list(true, true)); expect(said()).toContain("Added"); expect(find("button", /^Add /)).toBeUndefined();
});
test("finds a country without its accents, and creates people there with the team's credit", async () => {
  const done = await open(list()); await type("Find any country", "cote d"); expect(said()).not.toContain("Kenya");
  await type("Find any country", "kenya"); await click("button", "Create people from Kenya"); expect(said()).toContain("credit");
  await click("button", "Create 20 people"); await wait(80);
  expect(askedFor("people.write")[0]).toMatchObject({ country: "ke", count: 20 }); expect(askedFor("people.save")[0]).toMatchObject({ name: "Kenya" }); expect(done).toHaveBeenCalled();
});
test("a country we don't know says so", async () => { await open(list()); await type("Find any country", "Atlantis"); expect(said()).toContain("No country called “Atlantis”"); });
test("someone without a home keeps none, and a habit emptied is gone", async () => {
  const set = vi.fn(), p = { ...person("a") } as never;
  await draw(<Team><HomeAndHabits p={p} set={set} /></Team>); expect(find("textbox", "Region")).toBeUndefined(); await clear();
  await draw(<Team><HomeAndHabits p={{ ...(p as object), life: { place: "city", region: "Dhaka", home: "alone", net: "fast", schooling: "degree", pays: ["bKash"], habits: { food: "You cook." } } } as never} set={set} /></Team>);
  await type("Food", ""); expect(set).toHaveBeenLastCalledWith({ life: expect.objectContaining({ habits: undefined }) });
});
