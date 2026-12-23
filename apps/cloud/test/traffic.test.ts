// A group's traffic: shares of countries and devices only, checked by the cloud whatever the browser says.
import { describe, expect, test } from "vitest";
import { convexTest } from "convex-test";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { fitsTraffic } from "../convex/trafficRules";

const good = { v: 1, countries: [["US", 0.41], ["DE", 0.12], ["ZZ", 0.47]], devices: [0.64, 0.36, 0], returning: 0.3, at: "2026-12-22" };
const fits = (over: object) => fitsTraffic(JSON.stringify({ ...good, ...over }));

describe("what a traffic summary may be", () => {
  test("a good one, with and without a returning share, and with nothing known by country", () => {
    expect(fits({})).toBe(true);
    expect(fits({ returning: null })).toBe(true);
    expect(fits({ countries: [] })).toBe(true);
    expect(fits({ countries: Array.from({ length: 12 }, (_, n) => [`A${String.fromCharCode(65 + n)}`, 0.1]), devices: [1, 0, 0] })).toBe(true);
  });
  test("nothing about a person, and nothing typed freely", () => {
    expect(fits({ email: "ann@x.test" })).toBe(false);
    expect(fits({ countries: [["United States", 0.4]] })).toBe(false);
    expect(fits({ countries: [["us", 0.4]] })).toBe(false);
    expect(fits({ countries: [["US", 0.4, "ann@x.test"]] })).toBe(false);
    expect(fits({ countries: [{ code: "US", share: 0.4 }] })).toBe(false);
    expect(fits({ at: "last week" })).toBe(false);
    expect(fits({ at: "2026-13-45" })).toBe(false);
    // A key given twice reads as its last one, so the first could hold anything.
    expect(fitsTraffic(JSON.stringify(good).replace('"at"', '"at":"ann@x.test","at"'))).toBe(false);
    expect(fitsTraffic(`${JSON.stringify(good)}\n`)).toBe(false);
  });
  test("numbers from 0 to 1, in the right places", () => {
    for (const bad of [1.2, -0.1, "0.4", null]) { expect(fits({ countries: [["US", bad]] })).toBe(false); expect(fits({ devices: [bad, 0, 0] })).toBe(false); }
    for (const bad of [1.2, -0.1, "0.4"]) expect(fits({ returning: bad })).toBe(false);
    expect(fits({ devices: [0.5, 0.5] })).toBe(false);
    expect(fits({ devices: [0.5, 0.5, 0, 0] })).toBe(false);
    expect(fits({ v: 2 })).toBe(false);
  });
  test("not too long, not something else", () => {
    expect(fits({ countries: Array.from({ length: 13 }, () => ["US", 0.01]) })).toBe(false);
    expect(fits({ devices: [Number(`0.${"1".repeat(15)}`), 0, 0], at: `2026-12-22${" ".repeat(2000)}` })).toBe(false);
    for (const s of ["", "null", "[]", "1", "{", '"x"']) expect(fitsTraffic(s)).toBe(false);
    for (const key of Object.keys(good)) expect(fits({ [key]: undefined })).toBe(false);
  });
});

describe("a group's traffic", () => {
  const start = async () => {
    const t = convexTest(schema, import.meta.glob("../convex/**/*.ts")), hash = await sha256("ann"), { createTeam } = await import("../convex/teams");
    const team = await t.run(async (c) => {
      const user = await c.db.insert("users", { email: "ann@x.test", name: "Ann", staff: false, recovery: [], createdAt: 1 });
      await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "T", createdAt: 1, seenAt: 1, expiresAt: Date.now() * 2 });
      return await createTeam(c as never, user, "A");
    });
    const who = { token: "ann", team }, save = (over: object = {}) => t.mutation(i.runs.saveSet, { ...who, id: "g1", name: "Shoppers", people: "[]", count: 0, ...over });
    return { t, who, save, traffic: async () => (await t.query(i.runs.sets, who)).find((s) => s.id === "g1")?.traffic };
  };
  const line = JSON.stringify(good);
  test("is kept with the group and given back; an older group has none", async () => {
    const { t, who, save, traffic } = await start();
    await t.run(async (c) => { await c.db.insert("visitorSets", { team: who.team, setId: "g1", name: "Old", people: "[]", count: 0, updatedAt: 1 }); });
    expect(await traffic()).toBe("");
    await save({ traffic: line, basedOn: "Matched to your traffic" });
    expect(await traffic()).toBe(line);
  });
  test("a ready group is added once: one the team has stays as it is, and a deleted one comes back", async () => {
    const { t, who, save } = await start(), mine = async () => (await t.query(i.runs.sets, who)).filter((s) => s.id === "g1");
    await save({ onlyNew: true, name: "India" }); expect((await mine()).map((s) => s.name)).toEqual(["India"]);
    await save({ name: "Our India", people: '[{"id":"x"}]', count: 1 }); await save({ onlyNew: true, name: "India" });
    expect(await mine()).toMatchObject([{ name: "Our India", count: 1 }]);
    await save({ people: null }); await save({ onlyNew: true, name: "India" }); expect((await mine()).map((s) => s.name)).toEqual(["India"]);
  });
  test("a summary that doesn't fit is refused, and nothing is stored", async () => {
    const { t, who, save } = await start();
    await expect(save({ traffic: JSON.stringify({ ...good, email: "ann@x.test" }) })).rejects.toThrow("That traffic summary can’t be read.");
    expect(await t.query(i.runs.sets, who)).toEqual([]);
  });
  test("a later save keeps it, unless the people now come from something else or the group was deleted", async () => {
    const { save, traffic } = await start();
    await save({ traffic: line, basedOn: "Matched to your traffic" });
    await save({ name: "Shoppers again" });
    await save({ basedOn: "Matched to your traffic" });
    expect(await traffic()).toBe(line);
    await save({ basedOn: "Written from 2 files of customer notes" });
    expect(await traffic()).toBe("");
    await save({ traffic: line });
    await save({ people: null }); await save();
    expect(await traffic()).toBe("");
  });
  test("an empty one clears it and the line about the match; a line about something else stays", async () => {
    const { t, who, save, traffic } = await start(), line2 = async () => (await t.query(i.runs.sets, who))[0]!.basedOn;
    await save({ traffic: line, basedOn: "Matched to your traffic" });
    await save({ traffic: "" });
    expect([await traffic(), await line2()]).toEqual(["", ""]);
    await save({ basedOn: "Written from 2 files" });
    await save({ traffic: "" });
    expect(await line2()).toBe("Written from 2 files");
    await save({ traffic: line, basedOn: "Matched to your traffic" });
    await save({ traffic: "", basedOn: "Written from 1 file" });
    expect([await traffic(), await line2()]).toEqual(["", "Written from 1 file"]);
  });
  test("the cloud itself sees that the people changed, whatever an old tab sends; a new name or age keeps the match", async () => {
    const { t, who, save, traffic } = await start(), basedOn = "Matched to your traffic", mix = (...people: object[]) => ({ people: JSON.stringify(people), count: people.length });
    const ann = { id: "a", name: "Ann", age: 30, country: "France", device: "phone" }, bob = { ...ann, id: "b", device: "desktop" };
    const kept = async () => [await traffic(), (await t.query(i.runs.sets, who))[0]!.basedOn], reset = () => save({ ...mix(ann, bob), traffic: line, basedOn });
    await reset();
    await save(mix({ ...ann, name: "Anne", age: 31, face: "f1" }, bob));
    expect(await kept()).toEqual([line, basedOn]);
    for (const other of [mix(ann), mix(ann, bob, { ...bob, id: "c" }), mix({ ...ann, country: "Spain" }, bob), mix({ ...ann, device: "desktop" }, bob), mix(ann, { ...bob, id: "c" }), { people: "{", count: 0 }]) {
      await reset();
      await save(other);
      expect(await kept()).toEqual(["", ""]);
    }
    await reset();
    await save({ ...mix(ann), basedOn });
    expect(await kept()).toEqual(["", ""]);
  });
});
