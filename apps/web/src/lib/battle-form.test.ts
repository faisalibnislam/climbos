import { describe, expect, test } from "vitest";
import { NAME_IT, type Setup } from "@climbos/engine";
import { blank, type Draft } from "@/screens/app";
import { asBattle, battleAgain, battleTime, battleSent, battleSites, battleWhy, newSite, twice, withName, type SiteDraft } from "./battle-form";
import { pickType } from "./pick-type";

const other = (address: string, more: Partial<SiteDraft> = {}): SiteDraft => ({ ...newSite(), address, ...more });
const filled = (others: (string | SiteDraft)[] = ["quillbeck.com"], more: Partial<Draft> = {}): Draft => { const d = asBattle({ ...blank(), address: "larkmoor.com" }); return { ...d, battle: { ...d.battle!, others: others.map((o) => (typeof o === "string" ? other(o) : o)), goal: "A present" }, ...more }; };
const why = (d: Draft, mac = false) => battleWhy(d, mac).map((x) => x.text);

describe("what is missing", () => {
  test("nothing, once there are two websites and a wish", () => {
    expect(why(filled())).toEqual([]);
    expect(why(asBattle(blank()))).toEqual(["Type your website’s address.", "Add a competitor.", "Say what the buyer wants."]);
    // A box left empty is no mistake.
    expect(why(filled(["quillbeck.com", "", " "]))).toEqual([]);
  });
  test("an address nobody can open is named, and one on this network only a Mac opens", () => {
    expect(why(filled(["not a site"]))).toEqual(["“not a site” isn’t a web address."]);
    expect(why(filled(["192.168.1.4"], { address: "localhost:3000" }))).toEqual(["Your address isn’t open to the internet.", "192.168.1.4 isn’t open to the internet."]);
    expect(why(filled(["192.168.1.4"], { address: "localhost:3000" }), true).filter((t) => t !== NAME_IT)).toEqual([]);
  });
  test("a name for every website once an address would show buyers whose it is", () => {
    const own = (name: string, others: (string | SiteDraft)[]) => { const d = filled(others, { address: "localhost:3000" }); return { ...d, battle: { ...d.battle!, own: { ...d.battle!.own, name } } }; };
    const d = own("", ["quillbeck.com", other("umberfield.com", { name: "Umberfield" })]);
    expect(battleWhy(d, true)).toEqual([{ text: NAME_IT, at: "address" }, { text: NAME_IT, at: d.battle!.others[0]!.key }]);
    expect(why(own("Larkmoor", [other("quillbeck.com", { name: "Quillbeck" })]), true)).toEqual([]);
    expect(why(own("Larkmoor", [other("quillbeck.com", { name: "larkmoor" })]), true)).toEqual(["Two websites are called “larkmoor”. Give each a name of its own."]);
    expect(why(filled(["93.184.216.34"]))).toEqual([NAME_IT, NAME_IT]);
    // Nobody is asked for a name otherwise.
    expect(why(filled(["quillbeck.com"]))).toEqual([]);
  });
  test("the same website twice, however it is written", () => {
    expect(why(filled(["https://www.larkmoor.com/de/"]))).toEqual(["larkmoor.com/de is your own website. Choose another competitor."]);
    expect(why(filled(["quillbeck.com", "http://www.quillbeck.com/en"]))).toEqual(["quillbeck.com and quillbeck.com/en are the same website. Keep one of them."]);
    expect(why(filled(["quillbeck.com/shop", "quillbeck.com"]))).toEqual(["quillbeck.com/shop and quillbeck.com are the same website. Keep one of them."]);
    // The field that has to change is the one that opens.
    const d = filled(["umberfield.com", "larkmoor.com"]);
    expect(battleWhy(d)[0]!.at).toBe(d.battle!.others[1]!.key);
  });
  test("two that lead to one, when a page said so", () => {
    const moved = other("old-quill.com", { at: "https://old-quill.com", leads: "https://quillbeck.com/en" });
    expect(why(filled(["quillbeck.com", moved]))).toEqual(["old-quill.com leads to quillbeck.com/en. They are the same website. Keep one of them."]);
    expect(why(filled([other("lark.shop", { at: "https://lark.shop", leads: "https://www.larkmoor.com/" })]))).toEqual(["lark.shop leads to larkmoor.com. That is your own website. Choose another competitor."]);
    // What was read for another address says nothing about this one.
    expect(why(filled(["quillbeck.com", { ...moved, address: "umberfield.com" }]))).toEqual([]);
  });
  test("two shops on one market are two", () => { expect(twice(battleSites({ url: "https://market.com/shop/ada" }, [{ url: "https://market.com/shop/ben" }]))).toBeNull(); });
});

test("the name comes from the page until somebody types one", () => {
  const s = other("quillbeck.com"), got = { url: "https://quillbeck.com", name: "Quillbeck", leads: null };
  const named = withName(s, s.address, got);
  expect(named).toMatchObject({ name: "Quillbeck", read: "Quillbeck", at: "https://quillbeck.com" });
  expect(withName(named, "umberfield.com", { url: "https://umberfield.com", name: "Umberfield", leads: null }).name).toBe("Umberfield");
  expect(withName({ ...named, name: "The big one" }, s.address, got).name).toBe("The big one");
  expect(withName(s, "umberfield.com", got)).toBe(s);
});
test("sends what was typed and nothing else, and comes back for Test again", () => {
  const d = filled([other(" quillbeck.com ", { name: " Quillbeck " }), ""]);
  expect(battleSent({ ...d, battle: { ...d.battle!, budget: " under $40 " } })).toEqual({ others: [{ url: "quillbeck.com", name: "Quillbeck" }], goal: "A present", budget: "under $40" });
  const battle = { sites: battleSites({ url: "https://larkmoor.com/", name: "Larkmoor" }, [{ url: "https://quillbeck.com/", name: "Quillbeck" }]), goal: "A present", deadline: "Friday" }, again = battleAgain({ battle } as Setup);
  expect(again).toMatchObject({ address: "https://larkmoor.com/", battling: true, battle: { own: { name: "Larkmoor" }, others: [{ address: "https://quillbeck.com/", name: "Quillbeck" }], goal: "A present", budget: "", deadline: "Friday" } });
  // Ids that buyers' records carry say nothing.
  expect(battle.sites.map((s) => s.id)).toEqual(["own", "c1"]);
});
test("another type puts the form away and keeps what was typed", () => {
  const d = pickType(filled(), "page");
  expect([d.battling, d.battle!.goal]).toEqual([undefined, "A present"]);
  expect(asBattle(d).battle!.goal).toBe("A present");
  expect(asBattle({ ...blank(), signedIn: true }).signedIn).toBe(false);
});

test("how long a battle takes, since every website gets one buyer at a time", () => {
  // Counted with the real turns, at eight seconds a step: 37, 91, 32 and 75 minutes.
  expect([battleTime(2, 10), battleTime(2, 25), battleTime(6, 10), battleTime(6, 25), battleTime(2, 3)]).toEqual(["About 40 minutes", "About 90 minutes", "About 30 minutes", "About 80 minutes", "About 10 minutes"]);
});
