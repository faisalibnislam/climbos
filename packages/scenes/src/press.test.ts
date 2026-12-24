import { describe, expect, it } from "vitest";
import { builtIn, groupSpread, INBOXES, spread, TRAITS } from "@climbos/engine";
import { fillers, hash, TIMES } from "./fillers.ts";
import { namesBrand } from "./results-bank.ts";
import POOL from "./fillers.json" with { type: "json" };

/** What these inboxes held before journalists had their own. */
const BEFORE = [[710271286,2830739173,3265699634],[1417815418,661210717,940402365]];

describe("a journalist's inbox", () => {
  it("holds pitches of its own, never two from one sender", () => {
    const f = fillers("ab12cd34", "press", 8), senders = new Set(POOL.press.map((p) => p.address));
    expect(new Set(f.map((x) => x.subject)).size).toBe(8);
    expect(f.every((x) => senders.has(x.address))).toBe(true);
    expect(f.map((x) => x.time)).toEqual(TIMES.press.slice(0, 8));
    expect(TIMES.press).not.toEqual(TIMES.work);
    expect(TIMES.press.length).toBeGreaterThanOrEqual(9);
  });
  it("has 16 pitches as rich as a release: made up, on ordinary addresses, without gender or income", () => {
    expect(POOL.press).toHaveLength(16);
    expect(new Set(POOL.press.map((p) => p.from)).size).toBe(16);
    for (const p of POOL.press) {
      const all = Object.values(p).join(" "), n = p.body.split(/\s+/).length;
      expect(namesBrand(all, ""), p.from).toBe(false);
      expect(all, p.from).not.toMatch(/\b(he|she|his|her|hers|him|man|woman|men|women|male|female|gender|income|salary|wages?)\b/i);
      expect(p.address, p.from).toMatch(/^[a-z]+@[a-z-]+\.(com|org|co|io)$/);
      expect(n, p.from).toBeGreaterThanOrEqual(80);
      expect(n, p.from).toBeLessThanOrEqual(130);
      expect(p.body.split("\n\n").length, p.from).toBe(3);
      expect(p.preview.length, p.from).toBeGreaterThanOrEqual(110);
      expect(p.preview.length, p.from).toBeLessThanOrEqual(140);
      expect(p.subject.length, p.from).toBeLessThanOrEqual(60);
    }
  });
  it("leaves the other inboxes as they were", () => {
    const mark = (inbox: "work" | "personal") => ["a", "b", "seed 3"].map((s) => hash(JSON.stringify(fillers(s, inbox))));
    expect([mark("work"), mark("personal")]).toEqual(BEFORE);
  });
});

describe("the ten journalists", () => {
  const group = builtIn.find((g) => g.id === "journalists")!, people = group.people;
  it("are ten different people with a job and an inbox", () => {
    expect(people.map((p) => p.id)).toEqual(["J01", "J02", "J03", "J04", "J05", "J06", "J07", "J08", "J09", "J10"]);
    expect(new Set(people.map((p) => p.name)).size).toBe(10);
    expect(new Set(people.map((p) => p.face)).size).toBe(10);
    expect(new Set(people.map((p) => p.country)).size).toBe(6);
    for (const p of people) { expect(p.need).toBe("none"); expect(p.work, p.id).toBeDefined(); expect(p.media, p.id).toBeDefined(); }
    expect(new Set(people.map((p) => p.media!.inbox)).size).toBe(INBOXES.length);
  });
  it("are spread evenly over every trait, with nothing lopsided", () => {
    for (const t of TRAITS) expect(people.map((p) => p[t]).sort((a, b) => a - b), t).toEqual([8, 17, 27, 36, 45, 55, 64, 74, 83, 92]);
    expect(spread(people).tied).toEqual([]);
    expect(groupSpread(people, "mixed").lopsided).toEqual([]);
  });
  it("are described without their gender or income", () => {
    for (const p of people) expect(`${p.occupation} ${p.temperament}`, p.id).not.toMatch(/\b(he|she|his|her|him|man|woman|income|salary|wage)\b/i);
  });
});
