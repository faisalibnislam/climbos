// A group's traffic on the server: only a summary the cloud would take is passed on, and a group whose people change loses it. Nothing here reaches the cloud.
import { beforeEach, expect, test, vi } from "vitest";
import { builtIn, trafficShape, type Brain, type Shape } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "http://runner.invalid", site: () => "https://climbos.test",
}));
const people = builtIn[0]!.people;
vi.mock("./people", async (orig) => ({ ...(await orig<typeof import("./people")>()), writePeople: async () => ({ people: people.slice(5, 7) }), describePeople: async () => "Two people" }));
const { custom } = await import("./actions"), { decide } = await import("./assistant"), { cloud } = await import("./cloud");

const traffic = JSON.stringify(trafficShape([{ kind: "country", rows: [["France", 3], ["Spain", 1]], counted: "users" }], "2026-12-22") as Shape);
let saved: Record<string, unknown>[] = [], pending: Record<string, unknown> = {};
beforeEach(() => {
  saved = [];
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "runs.saveSet") return void saved.push(args);
    if (name === "runs.sets") return [{ id: "g1", name: "Shoppers", about: "", people: JSON.stringify(people.slice(0, 2)), count: 2, hidden: false, basedOn: "Matched to your traffic", traffic }];
    if (name === "teams.get") return { use: { people: "claude-haiku-5-5" } };
    if (name === "chats.get") return { id: "c1", title: "A chat", body: JSON.stringify({ messages: [], pending: { kind: "approve", id: "u1", name: "write_visitors", input: pending }, results: [] }) };
    if (name === "chats.save") return "c1";
    if (name === "chats.take") return null;
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
const save = (over: object) => custom["people.save"]({ token: "t" } as never, { team: "team1", id: "g2", name: "Matched", people: people.slice(0, 2), ...over } as never);

test("saving passes a good summary and its line on, and an empty one that clears it", async () => {
  await save({ traffic, basedOn: "Matched to your traffic" });
  await save({ traffic: "" });
  await save({});
  expect(saved.map((s) => s.traffic)).toEqual([traffic, "", undefined]);
  expect(saved[0]!.basedOn).toBe("Matched to your traffic");
});
test("a summary with anything else in it is refused before the cloud is asked", async () => {
  for (const bad of [JSON.stringify({ ...JSON.parse(traffic), email: "ann@x.test" }), `${traffic} `, "Country,Users"]) await expect(save({ traffic: bad })).rejects.toThrow("That traffic summary can’t be read.");
  expect(saved).toEqual([]);
});
test("the assistant adding people to a group clears its traffic; a new group has none to clear", async () => {
  const brain = { send: async () => ({ content: [{ type: "text", text: "Done." }] }) } as unknown as Brain, who = { token: "t", team: "team1" as never, signal: new AbortController().signal, brain };
  pending = { audience: "Bakers", count: 2, group_id: "g1" };
  await decide(who, "c1", true, "/app");
  pending = { audience: "Bakers", count: 2, new_group_name: "New" };
  await decide(who, "c1", true, "/app");
  expect(saved.map((s) => [s.count, s.traffic])).toEqual([[4, ""], [2, undefined]]);
});
test("a group may be empty: one that starts empty, one whose last person left, and a built-in one that is deleted", async () => {
  await save({ people: [] });
  await save({ id: builtIn[1]!.id, people: [], hidden: true });
  expect(saved.map((s) => [s.people, s.count, s.hidden])).toEqual([["[]", 0, undefined], ["[]", 0, true]]);
  await expect(save({ people: Array.from({ length: 51 }, () => people[0]!) })).rejects.toThrow();
});
