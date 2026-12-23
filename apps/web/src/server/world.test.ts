// Countries on the server: what is offered, adding a group once and never over someone's changes, and what a plan passes on. Nothing here reaches the cloud.
import { beforeEach, expect, test, vi } from "vitest";
import type { Persona } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "http://runner.invalid", site: () => "https://climbos.test" }));
const written = vi.hoisted(() => vi.fn(async (..._: unknown[]) => ({ people: [] })));
vi.mock("./people", async (orig) => ({ ...(await orig<typeof import("./people")>()), writePeople: written }));
const { custom } = await import("./actions"), { cloud } = await import("./cloud"), { others, planFor, ready, readyGroup } = await import("./world"), { people } = await import("./tests");

let have: string[] = [], saved: Record<string, unknown>[] = [];
beforeEach(() => { have = []; saved = []; written.mockClear(); vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => (name === "runs.sets" ? have.map((id) => ({ id, name: "Mine", people: "[]" })) : name === "runs.saveSet" ? void saved.push(args) : { use: { people: "m" } })) as never); });
const ask = <T,>(fn: string, p: object) => (custom as unknown as Record<string, (a: object, p: object) => Promise<T>>)[fn]!({ token: "t", request: new Request("https://a.example") }, { team: "team1", ...p });

test("twelve countries are ready and every other one can be written", async () => {
  have = ["bd-1"]; const list = await ask<{ ready: { code: string; groups: { id: string; added: boolean }[] }[]; others: { code: string }[] }>("world.list", {});
  expect(list.ready).toHaveLength(12); expect(list.others.length).toBeGreaterThan(180); expect(list.others.some((c) => list.ready.some((r) => r.code === c.code))).toBe(false);
  expect(list.ready.find((c) => c.code === "bd")!.groups.map((g) => g.added)).toEqual([true, false]); expect(JSON.stringify(list)).not.toContain("temperament");
});
test("a group is added whole, once, and never over what a team changed", async () => {
  await ask("world.add", { id: "in-2" }); expect(saved).toHaveLength(1); expect(saved[0]).toMatchObject({ id: "in-2", name: "India 2", count: 50, /* The cloud leaves a group that is there as it is. */ onlyNew: true });
  expect(people.parse(JSON.parse(saved[0]!.people as string))).toHaveLength(50);
  await expect(ask("world.add", { id: "xx-1" })).rejects.toThrow("Choose a group"); expect(saved).toHaveLength(1);
});
test("every ready person can be saved as they are", () => { for (const c of ready) for (const g of c.groups) { const all = readyGroup(g.id)!.people; expect(people.parse(all)).toEqual(all as Persona[]); expect(JSON.stringify(all).length).toBeLessThan(200_000); } });
test("people for a country need no description, and an odd code is refused", async () => {
  await ask("people.write", { audience: "", count: 10, country: "ke" }); expect(written.mock.calls[0]!.at(-1)).toBe("ke");
  await expect(ask("people.write", { audience: "", count: 10, country: "bd" })).rejects.toThrow("ready to add"); await expect(ask("people.write", { audience: "", count: 10, country: "Kenya" })).rejects.toThrow(); await expect(ask("people.write", { audience: "", count: 10 })).rejects.toThrow("Say who");
  expect(planFor("ke", 10)).toMatchObject({ country: "Kenya" }); expect(planFor("ke", 10)!.rows).toHaveLength(10); expect(planFor("zz", 10)).toBeUndefined(); expect(others.some((c) => c.name === "Kenya")).toBe(true);
});
