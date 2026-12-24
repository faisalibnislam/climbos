import { expect, test } from "vitest";
import { KINDS } from "./kinds/index.ts";
import { socialChecks } from "./socialChecks.ts";
import { BAIT } from "./socialWords.ts";
import type { CheckResult, Subject, SubjectFile } from "./types.ts";

type Type = Subject["type"];
const file = (name: string, mime = "image/jpeg", size = 90_000): SubjectFile => ({ name, mime, size, asset: name });
const pics = (n: number, mime?: string) => Array.from({ length: n }, (_, i) => file(`p${i}.jpg`, mime));
const film = file("clip.mp4", "video/mp4", 4_000_000);
const made = (type: Type, o: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield Plumbing", files: [], fields: {}, ...o });
const link = { finalUrl: "https://larkfield.example/offer", landing: "ok" };
const post = (text: string, fields: Record<string, string> = {}, files = pics(1), type: Type = "socialPost") =>
  made(type, { text, files, fields: { sizes: files.map((f) => (f.mime.startsWith("video") ? "-" : "1080x1080")).join(","), brand: "larkfield.example", ...fields } });
const one = (s: Subject, id: string) => socialChecks(s).find((c) => c.id === id);
const result = (s: Subject, id: string): CheckResult | undefined => one(s, id)?.result;
const ids = (s: Subject) => socialChecks(s).map((c) => `${c.id} ${c.area} ${c.weight}`);

test("an ad and a post get the table's rows, areas and weights", () => {
  const files = [...pics(1), film];
  const rows = ["creativeThere creative 3", "pictureShape creative 2", "pictureSize creative 2", "carousel creative 0", "videoLength creative 2", "videoShape creative 2", "captions creative 2",
    "textLength words 3", "textCut words 1", "opening words 1", "hashtags words 1", "capitals words 1", "emoji words 0", "bait words 2"];
  expect(ids(post("Hello", link, files, "socialAd"))).toEqual([...rows, "headlineLength words 2", "button words 1", "finalUrl landing 3", "landingOpens landing 3"]);
  expect(ids(post("Hello", {}, files))).toEqual([...rows, "linkInPost words 0"]);
  // Nothing about a video without one, and nothing about pictures without any.
  expect(ids(post("Hello", {}, [])).filter((r) => r.includes("creative"))).toEqual(["creativeThere creative 3"]);
  expect(ids(post("Hello", {}, [film])).map((r) => r.split(" ")[0]).slice(0, 4)).toEqual(["creativeThere", "videoLength", "videoShape", "captions"]);
});

test("something to show", () => {
  expect(result(post("", {}, pics(1), "socialAd"), "creativeThere")).toBe("pass");
  expect(result(post("Words only", {}, [], "socialAd"), "creativeThere")).toBe("fail");
  expect(one(post("Words only", {}, [], "socialAd"), "creativeThere")!.detail).toBe("An ad needs a picture or a video.");
  expect(result(post("Words only", {}, []), "creativeThere")).toBe("pass");
  expect(result(post("", {}, []), "creativeThere")).toBe("fail");
});

test("picture shape, size and count", () => {
  const at = (sizes: string, feed = "photo", n = 1) => post("Hi", { sizes, feed }, pics(n));
  for (const [s, r] of [["1080x1350", "pass"], ["1200x628", "pass"], ["1080x1920", "warning"], ["1000x700", "pass"], ["3024x4032", "pass"], ["1200x900", "pass"], ["1080x1500", "warning"], ["2200x1000", "warning"]] as const) expect(result(at(s), "pictureShape"), s).toBe(r);
  expect(result(at("1080x1920", "video"), "pictureShape")).toBe("pass");
  expect(one(at("1080x1920"), "pictureShape")!.detail).toBe("This feed may crop it or show it small.");
  // 3:4 is only known to show whole in the photo feed.
  for (const [feed, s, r] of [["work", "3024x4032", "warning"], ["work", "1200x900", "pass"], ["short", "1200x900", "pass"], ["short", "1080x1350", "warning"], ["video", "1200x900", "warning"]] as const) expect(result(at(s, feed), "pictureShape"), `${feed} ${s}`).toBe(r);
  for (const [s, r] of [["1080x1080", "pass"], ["1079x1079", "warning"], ["600x600", "warning"], ["500x500", "warning"], ["200x200", "warning"], ["199x199", "fail"]] as const) expect(result(at(s), "pictureSize"), s).toBe(r);
  expect(result(at(""), "pictureShape")).toBe("notChecked");
  expect(result(at(""), "pictureSize")).toBe("notChecked");
  expect(result(at("1080x1080,400x400", "photo", 2), "pictureSize")).toBe("warning");
  expect(one(at("500x500"), "pictureSize")!.detail).toContain("600 pixels");
  expect(result(at("1080x1080"), "carousel")).toBe("pass");
  expect(result(at("1080x1080,1080x1080", "photo", 2), "carousel")).toBe("warning");
});

test("video length, shape and captions", () => {
  const video = (fields: Record<string, string>) => post("Hi", fields, [film]);
  for (const [s, r] of [["8", "pass"], ["30.4", "pass"], ["31", "warning"], ["60", "warning"], ["", "notChecked"]] as const) expect(result(video({ seconds: s }), "videoLength"), s).toBe(r);
  for (const [feed, size, r] of [["video", "1080x1920", "pass"], ["video", "1080x1080", "warning"], ["photo", "1080x1350", "pass"], ["photo", "1920x1080", "warning"], ["work", "1920x1080", "pass"], ["short", "1080x1080", "pass"], ["work", "1080x1920", "warning"]] as const)
    expect(result(video({ feed, videoSize: size }), "videoShape"), `${feed} ${size}`).toBe(r);
  expect(result(video({}), "videoShape")).toBe("notChecked");
  expect(result(video({ captions: "Hello there" }), "captions")).toBe("pass");
  expect(result(video({}), "captions")).toBe("warning");
});

test("text length: a short post only warns, and an emoji counts once", () => {
  const family = "👨‍👩‍👧‍👦";
  expect(result(post(family.repeat(280), { feed: "short" }), "textLength")).toBe("pass");
  expect(result(post(family.repeat(281), { feed: "short" }), "textLength")).toBe("warning");
  for (const [feed, most] of [["photo", 2200], ["work", 3000], ["video", 2200]] as const) {
    expect(result(post("a".repeat(most), { feed }), "textLength"), feed).toBe("pass");
    expect(result(post("a".repeat(most + 1), { feed }), "textLength"), feed).toBe("fail");
  }
});

test("text behind more, and how it opens", () => {
  expect(result(post("a".repeat(125)), "textCut")).toBe("pass");
  const long = one(post(`${"a".repeat(125)}zzz`), "textCut")!;
  expect(long.result).toBe("warning");
  expect(long.detail).toContain(`“${"a".repeat(125)}”`);
  for (const t of ["#spring is here", "@ana made this", "https://larkfield.example/offer now", "www.larkfield.example"]) expect(result(post(t), "opening"), t).toBe("warning");
  for (const t of ["Spring is here #spring", "#1 reason to call us", "🌷 Spring is here", "@ 9am we open"]) expect(result(post(t), "opening"), t).toBe("pass");
});

test("hashtags: only a photo post over 30 fails", () => {
  const tags = (n: number) => `New in ${Array.from({ length: n }, (_, i) => `#tag${"x".repeat(i + 1)}`).join(" ")}`;
  expect(result(post(tags(5)), "hashtags")).toBe("pass");
  expect(one(post(tags(6)), "hashtags")).toMatchObject({ result: "warning", detail: "6 hashtags. Photo apps now often take 5 at most, so it may be refused or lose the rest." });
  expect(result(post(tags(30)), "hashtags")).toBe("warning");
  expect(result(post(tags(31)), "hashtags")).toBe("fail");
  expect(result(post(tags(40)), "hashtags")).toBe("fail");
  for (const feed of ["work", "short", "video"]) expect(result(post(tags(40), { feed }), "hashtags"), feed).toBe("warning");
  expect(result(post(tags(2), { feed: "short" }), "hashtags")).toBe("pass");
  expect(result(post(tags(3), { feed: "short" }), "hashtags")).toBe("warning");
});

test("capitals, emoji and posts that ask for likes", () => {
  for (const t of ["Made in the USA", "HVAC and CCTV", "LARKFIELD is open", "Use code #SPRINGSALE", "BOSCH boilers fitted", "In aid of UNICEF", "HUGE savings", "BOSCH fitted. Ask us about BOSCH", "See larkfield.example/OFFER"]) expect(result(post(t), "capitals"), t).toBe("pass");
  expect(one(post("HUGE SAVINGS today"), "capitals")).toMatchObject({ result: "warning", examples: ["“HUGE”", "“SAVINGS”"] });
  expect(result(post("Hi", { headline: "MASSIVE DEALS" }, pics(1), "socialAd"), "capitals")).toBe("warning");
  expect(result(post("🌷🌷🌷🌷 ©®™"), "emoji")).toBe("pass");
  expect(result(post("🌷🌷🌷🌷🌷"), "emoji")).toBe("warning");
  expect(BAIT.length).toBeGreaterThanOrEqual(20);
  for (const t of ["Tag a friend who needs this", "LIKE AND SHARE!", "Comment below to win", "Double tap if you agree", "Like, share and win", "Tag a friend's name below and tag a mate"]) expect(result(post(t), "bait"), t).toBe("warning");
  for (const t of ["A friendly team", "Tag a friendly face", "Tell us what you like", "If you like, share a table", "If you’d like, comment", "Come and tag a friend's dog", "Tag a friend’s dog", "Share your photos with us"]) expect(result(post(t), "bait"), t).toBe("pass");
});

test("headline, button and a link in the post", () => {
  const ad = (fields: Record<string, string>) => post("Hi", fields, pics(1), "socialAd");
  expect(result(ad({}), "headlineLength")).toBe("pass");
  expect(result(ad({ headline: "a".repeat(40) }), "headlineLength")).toBe("pass");
  expect(result(ad({ headline: "a".repeat(41) }), "headlineLength")).toBe("warning");
  expect(result(ad({ button: "Book now" }), "button")).toBe("pass");
  expect(result(ad({}), "button")).toBe("warning");
  for (const feed of ["work", "short"]) expect(result(post("Read larkfield.example/offer", { feed }), "linkInPost"), feed).toBe("warning");
  for (const feed of ["photo", "video"]) expect(result(post("Read https://larkfield.example", { feed }), "linkInPost"), feed).toBe("pass");
  expect(result(post("Mail hi@larkfield.example", { feed: "work" }), "linkInPost")).toBe("pass");
});

test("banners", () => {
  const banner = (sizes: string, files = pics(sizes.split(",").length), fields = link) => made("banner", { files, fields: { ...fields, sizes } });
  const good = banner("600x500,320x50,728x90");
  expect(ids(good)).toEqual(["bannerSize creative 3", "bannerWeight creative 2", "bannerSet creative 1", "bannerMoving creative 0", "finalUrl landing 3", "landingOpens landing 3"]);
  expect(socialChecks(good).map((c) => c.result)).toEqual(["pass", "pass", "pass", "pass", "pass", "pass"]);
  expect(one(banner("301x250"), "bannerSize")).toMatchObject({ result: "fail", examples: ["p0.jpg is 301 × 250"] });
  // Sizes Google Ads takes that aren't among the usual ones are only pointed out.
  for (const s of ["250x250", "468x60", "970x90", "940x120"]) expect(result(banner(s), "bannerSize"), s).toBe(s === "940x120" ? "fail" : "warning");
  expect(result(banner(""), "bannerSize")).toBe("notChecked");
  expect(result(banner("300x250", [file("a.png", "image/png", 153_600)]), "bannerWeight")).toBe("pass");
  expect(result(banner("300x250", [file("a.png", "image/png", 153_601)]), "bannerWeight")).toBe("fail");
  expect(result(banner("300x250"), "bannerSet")).toBe("warning");
  expect(one(banner("320x50,728x90"), "bannerSet")!.detail).toContain("300 × 250");
  expect(result(banner("300x250,970x250"), "bannerSet")).toBe("pass");
  expect(result(banner("300x250", [file("a.gif", "image/gif")]), "bannerMoving")).toBe("warning");
});

test("a profile", () => {
  const avatar = file("me.png", "image/png");
  const profile = (fields: Record<string, string> = {}, o: Partial<Subject> = {}) => made("profile", {
    text: "Plumbers in Leeds. Book online.", files: [avatar, ...pics(6)], fields: { avatar: "me.png", handle: "@larkfield.plumbing_1", link: "https://larkfield.example", ...fields }, ...o,
  });
  expect(ids(profile())).toEqual(["bioLength words 2", "bioCut words 1", "bioAction words 1", "profileLink landing 2", "avatar creative 2", "nameLength words 1", "handle words 1", "recentPosts creative 1"]);
  expect(socialChecks(profile()).filter((c) => c.result !== "pass")).toEqual([]);
  // No limit on a description is confirmed on the network's own page, so none fails.
  for (const [style, most] of [["photo", 150], ["short", 160], ["work", 2000]] as const) {
    expect(result(profile({ style }, { text: "a".repeat(most) }), "bioLength"), style).toBe("pass");
    expect(result(profile({ style }, { text: "a".repeat(most + 1) }), "bioLength"), style).toBe("warning");
  }
  expect(result(profile({ style: "work" }, { text: "a".repeat(221) }), "bioCut")).toBe("warning");
  expect(result(profile({}, { text: "a".repeat(221) }), "bioCut")).toBe("pass");
  expect(result(profile({}, { text: "We fix your pipes and you stay dry." }), "bioAction")).toBe("warning");
  expect(result(profile({}, { text: "Follow for tips." }), "bioAction")).toBe("pass");
  expect(result(profile({}, { text: "Fontaneros en Sevilla desde 1998" }), "bioAction")).toBe("notChecked");
  expect(result(profile({ link: "http://larkfield.example" }), "profileLink")).toBe("warning");
  expect(result(profile({ link: "larkfield.example/book" }), "profileLink")).toBe("pass");
  expect(result(profile({ link: "ask at the desk" }), "profileLink")).toBe("warning");
  for (const [style, r] of [["work", "pass"], ["photo", "warning"], ["short", "warning"]] as const) {
    expect(result(profile({ style, handle: "larkfield-plumbing" }), "handle"), style).toBe(r);
    expect(result(profile({ style }, { title: "Larkfield Plumbing and Heating Limited" }), "nameLength"), style).toBe(r);
  }
  expect(result(profile({ style: "work", handle: "lark field!" }), "handle")).toBe("warning");
  expect(result(profile({ style: "work" }, { title: "L".repeat(101) }), "nameLength")).toBe("warning");
  expect(result(profile({ link: "" }), "profileLink")).toBe("warning");
  expect(result(profile({ avatar: "" }), "avatar")).toBe("warning");
  expect(result(profile({}, { title: "Larkfield Plumbing and Heating Limited" }), "nameLength")).toBe("warning");
  expect(result(profile({ handle: "lark field!" }), "handle")).toBe("warning");
  expect(result(profile({ handle: "" }), "handle")).toBe("notChecked");
  expect(result(profile({}, { files: [avatar, ...pics(5)] }), "recentPosts")).toBe("warning");
  expect(result(profile({ style: "work", posts: "One\n\nTwo\n\nThree" }), "recentPosts")).toBe("pass");
  expect(result(profile({ style: "short", posts: "One\n\nTwo" }), "recentPosts")).toBe("warning");
});

test("a prototype", () => {
  const proto = (sizes: string, device = "phone", files = pics(sizes.split(",").length)) => made("prototype", { files, fields: { sizes, device } });
  expect(ids(proto("390x844,390x844"))).toEqual(["screenCount creative 2", "screenWidths creative 1", "screenFits creative 1"]);
  expect(socialChecks(proto("390x844,390x844")).map((c) => c.result)).toEqual(["pass", "pass", "pass"]);
  expect(result(proto("390x844"), "screenCount")).toBe("warning");
  expect(result(proto("-", "phone", [file("a.pdf", "application/pdf")]), "screenCount")).toBe("pass");
  expect(result(proto("390x844,400x844"), "screenWidths")).toBe("warning");
  expect(result(proto("319x700,319x700"), "screenFits")).toBe("warning");
  expect(result(proto("1023x700,1023x700", "desktop"), "screenFits")).toBe("warning");
  expect(result(proto("1024x700,1024x700", "desktop"), "screenFits")).toBe("pass");
  expect(socialChecks(made("prototype", { link: "https://design.example/share/1" })).map((c) => `${c.id} ${c.weight} ${c.result}`)).toEqual(["shareLink 0 warning"]);
});

test("empty and hostile subjects give checks and don't throw", () => {
  for (const type of ["socialAd", "socialPost", "banner", "profile", "prototype"] as const) {
    expect(socialChecks(made(type, { title: "" })).length, type).toBeGreaterThan(0);
    expect(socialChecks(made(type, { text: "<script>alert(1)</script>".repeat(200) })).length, type).toBeGreaterThan(0);
    expect(KINDS[type]!.checks(made(type))).toEqual(socialChecks(made(type)));
    for (const c of socialChecks(post("WOW AAAA BBBB CCCC DDDD EEEE FFFF".repeat(5), {}, pics(9), type))) expect(c.examples.length).toBeLessThanOrEqual(5);
  }
});

/** Ordinary work from small businesses. Warnings are fine; nothing here may fail. */
const ordinary: [string, Subject][] = [
  ["a bakery", post("Fresh sourdough every morning 🥖 Open Tue–Sat, 07.30 - 14.00. #leeds #bakery", {})],
  ["a shoe shop ad", post("New women's shoes are in. Sizes 3 to 9, half price this week.", { headline: "Women's shoes", button: "Shop now", ...link }, pics(3), "socialAd")],
  ["a clinic", post("Flu jabs are available from Monday. Call 0113 496 0000 or book online.", { feed: "work" })],
  ["an app launch", post("Version 2.0 is out today: offline lists, dark mode and faster search. What should we build next?", { feed: "short" })],
  ["an event", post("🎉 Summer fair, Saturday 14 June, 10am to 4pm at Hill Park. Free entry, dogs welcome! 🐶🌭🎪🎈", {})],
  ["French", post("Nouvelle carte de printemps : venez goûter nos tartes aux fraises ! #Lyon #pâtisserie", {})],
  ["Arabic", post("افتتحنا فرعنا الجديد اليوم. نراكم قريباً ☕", {})],
  ["Japanese", post("本日より春の新メニューが始まります。ぜひお越しください。", { feed: "short" })],
  ["brand in capitals", post("The new LEGO and IKEA storage boxes are in at our shop.", {})],
  ["shouty brand", post("ACME are now stocked here.", { brand: "shop.example" })],
  ["a long work post", post(`We turned ten this month. ${"Thank you to every customer who stayed with us. ".repeat(20)}`, { feed: "work" }, [])],
  ["a software ad", post("Close your books in a day, not a week.", { feed: "work", headline: "Month end, without the late nights", button: "Sign up", ...link }, pics(1), "socialAd")],
  ["a video", post("How we unblock a drain", { feed: "video", seconds: "22", videoSize: "1080x1920", captions: "First, lift the cover." }, [film])],
  ["a landscape video", post("A tour of the studio", { seconds: "45", videoSize: "1920x1080" }, [film])],
  ["a picture-only ad", post("", { ...link }, pics(1), "socialAd")],
  ["a 4:5 ad with a plain link", post("Book your boiler service before winter.", { sizes: "1080x1350", headline: "Boiler service from £79", button: "Book now", finalUrl: "http://larkfield.example", landing: "ok" }, pics(1), "socialAd")],
  ["a 640 picture", post("Lost cat near Elm Road. Please share if you see her.", { sizes: "640x640" })],
  ["a phone photo", post("Our new oven has arrived.", { sizes: "3024x4032" })],
  ["a small logo", post("We have a new logo.", { sizes: "500x500" })],
  ["a banner set", made("banner", { files: pics(4), fields: { sizes: "300x250,600x500,728x90,468x60", ...link } })],
  ["a café profile", made("profile", { title: "Marlow's Café", text: "Coffee, cake and kind people ☕ Mon–Fri 8 to 4", files: pics(2), fields: { handle: "marlows.cafe", link: "https://marlows.example" } })],
  ["a consultant's profile", made("profile", { title: "Dr Amara Okafor-Whitfield, Physiotherapy", text: "I help runners get back on the road. ".repeat(12), fields: { style: "work", handle: "amara-okafor" } })],
  ["one screen", made("prototype", { files: pics(1), fields: { sizes: "1170x2532", device: "phone" } })],
];
test.each(ordinary)("%s fails nothing", (_, s) => {
  expect(socialChecks(s).filter((c) => c.result === "fail").map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
});

test("clearly bad work is caught", () => {
  const failed = (s: Subject) => socialChecks(s).filter((c) => c.result === "fail").map((c) => c.id);
  expect(failed(post("", {}, [], "socialAd"))).toEqual(["creativeThere", "finalUrl"]);
  expect(failed(post("#a #b ".repeat(20), { sizes: "150x150" }))).toEqual(["pictureSize", "hashtags"]);
  expect(failed(post("x".repeat(2500), { landing: "failed", finalUrl: "larkfield" }, pics(1), "socialAd"))).toEqual(["textLength", "finalUrl", "landingOpens"]);
  expect(failed(made("banner", { files: [file("big.png", "image/png", 900_000)], fields: { sizes: "500x400" } }))).toEqual(["bannerSize", "bannerWeight", "finalUrl"]);
});

test("no detail claims to know what a network decides", () => {
  for (const [, s] of ordinary) for (const c of socialChecks(s)) expect(c.detail).not.toMatch(/\b(networks|algorithms?|the feed) (show|shows|push|hide|refuse)\b|\bwill be\b/i);
});
