// Which project a test goes to, and who reads it when nobody chose.
import { expect, test, describe } from "vitest";
import { builtIn } from "@climbos/engine";
import { blank, type Draft, type DraftSubject } from "@/screens/app";
import { pickType } from "@/screens/new-test-types";
import { homeOf, projectsFor, startIn, type Known } from "./home";
import { usualReaders } from "./readers";
import { TYPES } from "./test-types";

const KEY = "~k3f9a2m7q1xz", known: Known = { names: [{ host: KEY, name: "Job search" }], last: { any: "shop.com", types: [{ type: "coldEmail", host: KEY }] } };
const goes = (d: Draft, k: Known = known) => homeOf(d, k)!;
const typed = (type: DraftSubject["type"], more: Partial<Draft> = {}, fields?: Record<string, string>): Draft => ({ ...blank(), type, subject: { type, title: "", text: "", files: [], ...(fields ? { fields } : {}) }, ...more });

describe("the project of a typed test", () => {
  test("the last one for its type, else the website typed before, else the last one, else My tests", () => {
    expect(goes(typed("coldEmail"), known)).toEqual({ project: KEY, name: "Job search", site: null });
    expect(goes(typed("newsletter"), known)).toEqual({ project: "shop.com", name: "shop.com", site: "shop.com" });
    expect(goes(typed("newsletter", { address: "larkfield.example/a" }), known)).toMatchObject({ project: "larkfield.example" });
    expect(goes(typed("newsletter"), { names: [], last: { any: null, types: [] } })).toEqual({ project: "My tests", name: "My tests", site: null });
  });
  test("what the person chose comes first, by key, website or a new name", () => {
    expect(goes(typed("newsletter", { project: KEY, address: "x.com" }), known).name).toBe("Job search");
    expect(goes(typed("newsletter", { project: "x.com" }), known)).toMatchObject({ site: "x.com" });
    expect(goes(typed("newsletter", { project: "Wedding" }), known)).toEqual({ project: "Wedding", name: "Wedding", site: null });
    // Typed again after it was made: the project there is.
    expect(goes(typed("newsletter", { project: "job SEARCH" }), known).project).toBe(KEY);
  });
  test("a project deleted since is left for the next best one", () => {
    expect(goes(typed("newsletter", { project: "~aaaaaaaaaaaa" }), known).project).toBe("shop.com");
  });
  test("an ad goes to the website it opens, unless the project is that website or one was chosen", () => {
    const ad = (finalUrl: string, more: Partial<Draft> = {}) => goes(typed("searchAd", more, { finalUrl }), known).project;
    expect(ad("https://larkfield.example/sheds")).toBe("larkfield.example");
    expect(ad("https://go.shop.com/x")).toBe("shop.com");
    expect(ad("https://larkfield.example/", { project: KEY })).toBe(KEY);
    expect(ad("lark")).toBe("shop.com");
  });
  test("until the list has loaded, nothing is claimed", () => { expect(homeOf(typed("coldEmail"), undefined)).toBeNull(); });
  test("a page about a project starts a test in it, without its key as an address", () => {
    expect(startIn("shop.com")).toEqual({ address: "https://shop.com", project: "shop.com" });
    expect(startIn(KEY)).toEqual({ address: "", project: KEY });
  });
  test("the list to choose from has every name and the team's own websites, newest first", () => {
    expect(projectsFor([{ host: "b.com", archived: false, competitor: false, project: null }, { host: KEY, archived: false, competitor: false, project: "Job search" }, { host: "rival.com", archived: false, competitor: true, project: null }, { host: "old.com", archived: true, competitor: false, project: null }], { ...known, names: [...known.names, { host: "~bbbbbbbbbbbb", name: "Wedding" }] }))
      .toEqual([{ host: "b.com", name: "b.com" }, { host: KEY, name: "Job search" }, { host: "~bbbbbbbbbbbb", name: "Wedding" }]);
  });
});
describe("who reads it when nobody chose", () => {
  test("every type has a ready-made group and a reason", () => {
    for (const { id } of TYPES) { const u = usualReaders(id); expect([id, builtIn.some((b) => b.id === u.set)]).toEqual([id, true]); expect(u.why).toMatch(/^Because .+\.$/); }
    expect([usualReaders("pressRelease").set, usualReaders("coldEmail").set, usualReaders("website").set]).toEqual(["journalists", "us-small-business", "built-in"]);
  });
  test("changes with the type, and a choice is kept for its own type", () => {
    const cold = pickType(blank(), "coldEmail");
    expect(cold.set).toBe("us-small-business");
    const chosen: Draft = { ...cold, set: "us-shoppers", picked: { coldEmail: { set: "us-shoppers", sets: [] } } };
    expect(pickType(chosen, "newsletter").set).toBe("built-in");
    expect(pickType(pickType(chosen, "newsletter"), "coldEmail").set).toBe("us-shoppers");
    expect(pickType({ ...blank(), set: "us-shoppers", picked: { website: { set: "us-shoppers", sets: ["us-shoppers", "built-in"] } } }, "website")).toMatchObject({ set: "us-shoppers" });
  });
});
