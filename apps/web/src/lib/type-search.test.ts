// Finding a type of test by its name, by what people call the thing they have, and by what it is for.
import { describe, expect, test, vi } from "vitest";
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const { searchTypes, CALLED } = await import("./type-search"), { TYPES } = await import("./test-types");
const first = (q: string) => searchTypes(q).types[0], all = (q: string) => searchTypes(q).types;

describe("search among the types", () => {
  test("finds each by its own name, whole or begun, in any case", () => {
    for (const t of TYPES) expect([t.title, first(t.title)]).toEqual([t.title, t.id]);
    expect([first("web"), first("NEWS"), first("  job  post ")]).toEqual(["website", "newsletter", "jobPost"]);
  });
  test("finds what people call it", () => {
    for (const [q, type] of Object.entries({ reel: "video", logo: "look", beat: "song", manuscript: "story", trailer: "video", screenplay: "script", "price list": "idea", podcast: "spoken", tagline: "look", "landing page": "website", figma: "prototype", powerpoint: "deck", vacancy: "jobPost", receipt: "productEmail", thumbnail: "youtube", chatgpt: "aiAnswer", jingle: "audioAd", packaging: "shelf", outreach: "coldEmail", google: "searchAd", blog: "article" })) expect([q, first(q)]).toEqual([q, type]);
    expect(all("reel")).toContain("socialPost");
    expect(first("logos")).toBe("look");
  });
  test("finds by what it is for", () => {
    expect(all("follow")).toContain("profile"); expect(first("investors")).toBe("deck"); expect(first("hiring")).toBe("jobPost"); expect(all("app")).toEqual(expect.arrayContaining(["appListing", "prototype"]));
  });
  test("every word has to fit", () => { expect(all("cold email")).toEqual(["coldEmail"]); expect(all("logo zebra")).toEqual([]); expect(searchTypes("zebra")).toEqual({ types: [], battle: false, campaign: false }); expect(all(" ")).toEqual([]); });
  test("a name says more than a nickname, and that more than a description", () => { expect(all("ad").slice(0, 3).sort()).toEqual(["audioAd", "searchAd", "socialAd"]); expect(all("video").slice(0, 3).sort()).toEqual(["video", "videoScript", "youtube"]); });
  test("the battle and the whole campaign are found too", () => { expect(searchTypes("competitors").battle).toBe(true); expect(searchTypes("campaign").campaign).toBe(true); expect(searchTypes("logo")).toMatchObject({ battle: false, campaign: false }); });
  test("knows other names for every type there is, and never one it doesn't have", () => expect(Object.keys(CALLED).sort()).toEqual(TYPES.map((t) => t.id).sort()));
});
