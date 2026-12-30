// The Design council on social media posts and digital ads: what may be asked, what the members are told, and what of their answers people may read.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const about = { who: "Walkers", task: "Buy a jacket" }, base = { kind: "pictures" as const, count: 2, about, freedom: "keep" as const };
const CAPTION = "Rain again? The Fell keeps you dry.\nFrom $89, free returns for 30 days.";
const post: E.CouncilAsk = { ...base, of: "social", post: { where: "instagram", text: CAPTION } }, ad: E.CouncilAsk = { ...base, of: "ad", post: { where: "meta", text: CAPTION, headline: "Dry on every fell", button: "Shop now" } };
const fits = (ask: object) => E.councilFits(JSON.stringify(ask));

describe("what may be asked", () => {
  it("each place takes posts, ads or both, and has a name", () => {
    const ids = (of: "social" | "ad") => E.POST_PLACES.filter((p) => p[of]).map((p) => p.id); expect(ids("social")).toEqual(["instagram", "facebook", "tiktok", "linkedin", "x", "youtube", "pinterest", "threads", "other"]); expect(ids("ad").sort()).toEqual(["google", "linkedin", "meta", "other", "pinterest", "tiktok", "web", "x", "youtube"]);
    expect(new Set(E.POST_PLACES.map((p) => p.id)).size).toBe(E.POST_PLACES.length); expect(E.POST_PLACES.find((p) => p.id === "meta")!.title).toBe("Facebook and Instagram");
  });
  it("the words stay within their lengths, at a place that fits, and only with a post or an ad", () => {
    for (const ask of [post, ad, { ...base, of: "social" }, { ...base, of: "ad" }, { ...base, of: "app" }, { ...base, of: "social", post: { where: "x", text: "" } }]) expect([ask, fits(ask)]).toEqual([ask, true]);
    const p = post.kind === "pictures" ? post.post! : null, a = ad.kind === "pictures" ? ad.post! : null;
    for (const ask of [{ ...post, post: { ...p, where: "meta" } }, { ...ad, post: { ...a, where: "instagram" } }, { ...post, post: { ...p, where: "myspace" } }, { ...post, post: { where: "x" } }, { ...post, post: null }, { ...post, post: { ...p, text: "x".repeat(5001) } }, { ...ad, post: { ...a, headline: "x".repeat(301) } }, { ...ad, post: { ...a, button: "x".repeat(61) } }, { ...post, post: { ...p, headline: "No" } }, { ...base, of: "app", post: p }]) expect([ask, fits(ask)]).toEqual([ask, false]);
  });
  it("is called by what it is and where people meet it", () => {
    const what = (of: "social" | "ad", where?: E.PostPlace) => E.councilWhat({ ...base, of, ...(where ? { post: { where, text: "" } } : {}) }); expect([what("social", "instagram"), what("social", "x"), what("social", "other"), what("social")]).toEqual(["Instagram post", "X post", "Social media post", "Social media post"]);
    expect([what("ad", "meta"), what("ad", "linkedin"), what("ad", "google"), what("ad", "web"), what("ad", "other"), what("ad")]).toEqual(["Ad on Facebook and Instagram", "Ad on LinkedIn", "Google display ad", "Banner on a website", "Digital ad", "Digital ad"]); expect([E.councilWhat({ ...base, of: "app" }), E.councilWhat({ kind: "page", url: "x", about, freedom: "keep" })]).toEqual(["App in pictures", "Web page"]);
  });
  it("a point about words that stand in no picture says where they stand, and any other one doesn't", () => {
    const at = (quote: string, x: object = {}, ask = ad) => E.wordsPlace({ shot: "", quote, ...x }, ask);
    expect([at("Shop now"), at("Dry on every fell"), at("free returns"), at("rain  again?")]).toEqual(["button", "headline", "text", "text"]); expect(at("free returns", {}, post)).toBe("caption"); expect(at("Shop now", { shot: "S1" })).toBeNull(); expect(at("Not there")).toBeNull(); expect(at("")).toBeNull(); expect(at("Rain again?", {}, { ...base, of: "app" })).toBeNull(); expect(at("Shop now", { words: "text" })).toBe("text");
  });
});
