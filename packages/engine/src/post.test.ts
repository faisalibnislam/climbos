// What a social ad, a post, a banner, a profile and a prototype are made of, read from a stored subject.
import { describe, expect, it } from "vitest";
import { BANNER_SIZES, BUTTONS, cutText, FEED_STYLES, graphemes, PLACE, POST_LIMITS, readBanner, readPost, readProfile, readScreens, shapeOf, slotOf, tagsOf } from "./post.ts";
import type { Subject, SubjectFile } from "./types.ts";

const file = (name: string, mime = "image/png"): SubjectFile => ({ name, mime, size: 10, asset: name });
const film = file("clip.mp4", "video/mp4");
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "T", files: [], fields: {}, ...over });

describe("words as a person sees them", () => {
  it("counts and cuts by what a person sees", () => {
    expect(graphemes("👍🏽 ok")).toBe(4);
    expect(graphemes("")).toBe(0);
    expect(cutText("👨‍👩‍👧 family", 3)).toBe("👨‍👩‍👧 f");
    expect(cutText("שלום 🎉", 6)).toBe("שלום 🎉");
    expect(cutText("short", 125)).toBe("short");
    expect(cutText("short", 0)).toBe("");
  });

  it("finds hashtags, but not numbers or the end of an address", () => {
    expect(tagsOf("#one two #3 #thr_ee")).toEqual(["#one", "#thr_ee"]);
    expect(tagsOf("#one#two, #café! #हिन्दी #a1")).toEqual(["#one", "#two", "#café", "#हिन्दी", "#a1"]);
    expect(tagsOf("See https://shop.example/page#top and www.shop.example/#more #sale")).toEqual(["#sale"]);
    expect(tagsOf("abc#tag 9#tag shop.example/#more shop.example/a-#more shop.example#more (#ok) and/#fine")).toEqual(["#ok", "#fine"]);
    expect(tagsOf("")).toEqual([]);
  });
});

describe("shapes and sizes", () => {
  it("names the nearest shape within 3 percent", () => {
    expect([shapeOf(1080, 1080), shapeOf(1080, 1350), shapeOf(1080, 1920), shapeOf(1920, 1080), shapeOf(1200, 628)]).toEqual(["1:1", "4:5", "9:16", "16:9", "1.91:1"]);
    expect(shapeOf(1080, 1100)).toBe("1:1");
    for (const [w, h] of [[1000, 700], [0, 100], [100, 0], [NaN, 1]] as const) expect(shapeOf(w, h)).toBeNull();
  });

  it("finds a banner's place at its size or double it", () => {
    expect([slotOf([600, 500]), slotOf([300, 250]), slotOf([1456, 180]), slotOf([320, 100])]).toEqual(["300x250", "300x250", "728x90", "320x100"]);
    expect([slotOf([301, 250]), slotOf([900, 750]), slotOf([250, 300])]).toEqual([null, null, null]);
    expect(Object.keys(BANNER_SIZES)).toHaveLength(8);
  });

  it("has limits and a place for every feed", () => {
    for (const s of FEED_STYLES) {
      expect(PLACE[s]).toMatch(/^a /);
      expect(POST_LIMITS[s].cut).toBeLessThanOrEqual(POST_LIMITS[s].most);
      for (const shape of POST_LIMITS[s].shapes) expect(["1:1", "4:5", "9:16", "16:9", "1.91:1"]).toContain(shape);
    }
    expect(POST_LIMITS.photo).toEqual({ cut: 125, most: 2200, headline: 40, tags: 30, shapes: ["1:1", "4:5", "1.91:1"] });
    expect(POST_LIMITS.work).toEqual({ cut: 150, most: 3000, headline: 70, tags: 5, shapes: ["1:1", "1.91:1", "4:5"] });
    expect(POST_LIMITS.short).toEqual({ cut: 280, most: 280, headline: 70, tags: 2, shapes: ["16:9", "1:1", "1.91:1"] });
    expect(POST_LIMITS.video).toEqual({ cut: 100, most: 2200, headline: 40, tags: 5, shapes: ["9:16"] });
    expect(BUTTONS).toHaveLength(10);
  });
});

describe("reading a subject", () => {
  it("a post's pictures, their sizes and its video", () => {
    const post = readPost(subject("socialAd", { text: "Hello", files: [file("a.png"), film], fields: { sizes: "1080x1350,-", seconds: "14.5", feed: "work", brand: "shop.example" } }));
    expect(post).toMatchObject({ style: "work", sponsored: true, name: "shop.example", text: "Hello", sizes: [[1080, 1350]], video: film, seconds: 14.5 });
    expect(post.pictures.map((p) => p.name)).toEqual(["a.png"]);
    // The sizes follow the files, so a video in the middle doesn't shift them.
    expect(readPost(subject("socialPost", { files: [file("a.png"), film, file("b.png"), file("c.png")], fields: { sizes: "10x20,-,30x40,junk" } })).sizes).toEqual([[10, 20], [30, 40], null]);
  });

  it("a post with no fields at all", () => {
    expect(readPost(subject("socialPost"))).toEqual({ style: "photo", sponsored: false, name: "", handle: "", text: "", headline: "", button: "", finalUrl: "", pictures: [], video: null, sizes: [], seconds: null, captions: "", speech: "", seed: "" });
    for (const feed of ["", "toString", "Work"]) expect(readPost(subject("socialPost", { fields: { feed } })).style).toBe("photo");
    for (const seconds of ["", "x", "0", "-1", "Infinity"]) expect(readPost(subject("socialPost", { fields: { seconds } })).seconds).toBeNull();
    expect(readPost(subject("socialPost", { files: [file("a.svg", "image/svg+xml"), file("b.html", "text/html"), file("c.png")] })).pictures.map((p) => p.name)).toEqual(["c.png"]);
  });

  it("a set of banners", () => {
    const files = [file("a.png"), file("b.png"), file("c.png")];
    expect(readBanner(subject("banner", { files, fields: { finalUrl: " https://shop.example ", seed: "ab", sizes: "728x90,301x250" } }))).toEqual({
      finalUrl: "https://shop.example", seed: "ab",
      banners: [{ file: files[0], size: [728, 90], slot: "728x90" }, { file: files[1], size: [301, 250], slot: null }, { file: files[2], size: null, slot: null }],
    });
  });

  it("a profile", () => {
    const files = [file("me.png"), ...Array.from({ length: 11 }, (_, i) => file(`p${i}.png`))];
    const p = readProfile(subject("profile", { title: "Larkfield", text: "We fix pipes", files, fields: { style: "work", avatar: "me.png", posts: "One\nstill one\r\n\r\nTwo\n \n\nThree\n\n4\n\n5\n\n6\n\n7", followers: "1,204" } }));
    expect(p).toMatchObject({ style: "work", name: "Larkfield", bio: "We fix pipes", followers: "1,204", handle: "", category: "", link: "", seed: "" });
    expect(p.avatar?.name).toBe("me.png");
    expect(p.pictures.map((x) => x.name)).toEqual(files.slice(1, 10).map((x) => x.name));
    expect(p.posts).toEqual(["One\nstill one", "Two", "Three", "4", "5", "6"]);
    expect(readProfile(subject("profile", { fields: { style: "video" } }))).toMatchObject({ style: "photo", avatar: null, posts: [], pictures: [] });
  });

  it("a prototype's device and link", () => {
    expect(readScreens(subject("prototype"))).toEqual({ device: "desktop", link: null });
    expect(readScreens(subject("prototype", { link: "https://x.example/p", fields: { device: "phone" } }))).toEqual({ device: "phone", link: "https://x.example/p" });
  });
});
