import { describe, expect, it } from "vitest";
import { byLimit, COMING, isMore, MORE, docScene, DOCUMENTS, KINDS, kindOf, socialScene, hiddenAs, leaveTitle, startable } from "./index.ts";
import { opening, promptsMark } from "../prompts.ts";
import { Analyst } from "../analyst.ts";
import type { Brain, Request } from "../claude.ts";
import { usualReason } from "../run.ts";
import { DOCX, PDF, PPTX } from "../doc.ts";
import { ids, isFriction, newRun, slimVisit, text, title, type Setup, type Subject, type Visit } from "../types.ts";

const site = { url: "https://example.com", mode: "blind", task: "buy a mug", devices: "mixed", personas: [], signedIn: false, spendLimit: 5, visitorModel: "m", reportModel: "m", parallelVisitors: 2 } as Setup;
const pageSubject: Subject = { type: "page", title: "Hello", text: "Some words", files: [], fields: {} };
const ad: Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: {} };

describe("kinds", () => {
  it("a setup without a subject is a website test", () => {
    expect(kindOf(site).type).toBe("website");
    expect(kindOf({ ...site, subject: pageSubject }).type).toBe("page");
  });

  it("the website kind is the existing wording", () => {
    const k = kindOf(site);
    // Since engine 10 with one line more, about pressing the button before leaving.
    expect(k.study.replace(/- When they make up their mind to get, .*\n/, "")).toBe(text.study);
    for (const mode of ["blind", "motivation", "task"] as const) {
      const s = { ...site, mode };
      expect(k.opening(s, "a reason")).toBe(`${opening(s, "a reason")}\n\n${text.site.first}`);
    }
    expect(k.noun).toBe("website");
    expect(k.readers).toBe("visitors");
  });

  it("only the page kind shows files, and only PDFs and pictures", () => {
    expect(KINDS.website!.shows("application/pdf")).toBe(false);
    for (const m of ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"]) expect(KINDS.page!.shows(m)).toBe(true);
    for (const m of ["video/mp4", "text/plain", "text/html", "message/rfc822", "image/svg+xml"]) expect(KINDS.page!.shows(m)).toBe(false);
  });

  it("a page reader with no reason written is still told what the page is", () => {
    const paged = { ...site, mode: "motivation" as const, subject: pageSubject };
    expect(KINDS.page!.opening(paged, "Your manager asked you to check it")).toBe("Your situation: Your manager asked you to check it\n\nSomeone has sent you this page. Decide for yourself whether it's worth your time.");
    for (const none of ["", "   "]) expect(KINDS.page!.opening(paged, none)).toBe("Someone has sent you this page. Decide for yourself whether it's worth your time.");
  });

  it("website prompts are as engine 9 made them", () => {
    expect(promptsMark()).toBe("bfa472b64cb844fa");
  });
  it("page prompts are unchanged", () => {
    expect(promptsMark({ ...site, subject: pageSubject })).toBe("b48ff97d34013529");
  });
  it("email prompts are unchanged", () => {
    const mail = (type: "newsletter" | "coldEmail") => promptsMark({ ...site, subject: { type, title: "Hi", files: [], fields: {} } });
    expect(mail("newsletter")).toBe("b1ba01842ec1fdfc");
    expect(mail("coldEmail")).toBe("7053e3b683490416");
  });
  it("search ad prompts are unchanged", () => {
    expect(promptsMark({ ...site, subject: ad })).toBe("45769c41ff138ce1");
  });
  it("a website setup has the website mark, and a page setup a mark of its own words", () => {
    const paged = { ...site, subject: pageSubject }, page = KINDS.page!, mark = promptsMark(paged);
    expect(promptsMark(site)).toBe("bfa472b64cb844fa");
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(mark).not.toBe("bfa472b64cb844fa");
    const study = page.study, act = page.act;
    try {
      page.study = `${study} `;
      expect(promptsMark(paged)).not.toBe(mark);
      page.study = study;
      page.act = { ...act, description: `${act.description} ` };
      expect(promptsMark(paged)).not.toBe(mark);
    } finally { page.study = study; page.act = act; }
    expect(promptsMark(paged)).toBe(mark);
    expect(promptsMark(site)).toBe("bfa472b64cb844fa");
  });

  it("the page kind reads a page", () => {
    const k = KINDS.page!;
    expect(k.noun).toBe("page");
    expect(k.readers).toBe("readers");
    expect(k.study).not.toMatch(/website/i);
    expect(k.study).toContain("a page someone sent you");
    expect(k.study).toContain("How real people read");
    expect(k.checks(pageSubject)).toEqual([]);
  });

  it("the email kinds read an inbox", () => {
    const n = KINDS.newsletter!, c = KINDS.coldEmail!;
    expect(n.type).toBe("newsletter");
    expect(c.type).toBe("coldEmail");
    expect(n.readers).toBe("readers");
    expect(n.reader).toBe("reader");
    expect(n.noun).toBe("newsletter");
    expect(n.plural).toBe("newsletters");
    expect(n.inbox).toBe("personal");
    expect(n.wants).toEqual(["media"]);
    expect(c.noun).toBe("email");
    expect(c.plural).toBe("emails");
    expect(c.wants).toEqual(["work", "media"]);
    expect(c.inbox).toBe("work");
    for (const k of [n, c]) {
      expect(k.readers).toBe("readers");
      expect(k.studyName).toBe("inbox study");
      expect(k.parts).toEqual(["subject", "preview", "sender", "body"]);
      expect(k.dark).toBe(true);
      expect(k.caveat).toBe("Simulated readers are good at finding problems. They don’t predict open, click or reply rates.");
      expect(k.checks(pageSubject)).toEqual([]);
      expect(k.says?.it).toBe("this email");
    }
  });

  it("the email kinds never speak of a website", () => {
    for (const k of [KINDS.newsletter!, KINDS.coldEmail!]) {
      for (const words of [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), JSON.stringify(k.says), k.describe]) expect(words).not.toMatch(/website|\bsite\b/i);
      expect(k.study).toContain("How real people go through email");
      expect(k.study).toContain("going through their email, for an inbox study");
      expect(k.study).toContain("- They reply only when they really would. Replying, clicking and doing nothing are all normal results.");
      expect(k.study).not.toContain("How real people use websites");
      expect(k.study).not.toMatch(/\ba email/);
      expect(k.study).toContain("The email's sender wants to learn");
      expect(k.study).not.toMatch(/owner/);
      const asks = k.interview.input_schema.properties;
      expect(asks.would_return.description).toBe("How likely they are to open this sender's next email. 1 is never, 3 is maybe, 5 is certainly");
      expect(asks.intent.description).toBe("Whether they would do what the email asks, such as reply, click or buy");
      // Only the words change: names and choices stay the engine's.
      expect(Object.keys(asks)).toEqual(Object.keys(text.interview.input_schema.properties));
      expect(k.act.input_schema.properties.action.enum).toEqual(text.act.input_schema.properties.action.enum);
    }
    // The website's own words are untouched.
    expect(text.study).toContain("How real people use websites");
    expect(text.interview.input_schema.properties.would_return.description).toBe("How likely they are to come back. 1 is never, 3 is maybe, 5 is certainly");
  });

  it("an email reader is told their situation, except in a blind test", () => {
    const sub: Subject = { type: "newsletter", title: "Spring news", files: [], fields: {} };
    const s = { ...site, subject: sub };
    expect(KINDS.newsletter!.opening({ ...s, mode: "motivation" }, "You signed up last spring")).toBe("Your situation: You signed up last spring\n\nThis is your email inbox as you find it today. Go through it the way you normally would: open what you'd open and skip the rest. You signed up for some of these newsletters at some point, and others found their way to you.");
    expect(KINDS.coldEmail!.opening({ ...s, mode: "motivation" }, "You signed up last spring")).toBe("Your situation: You signed up last spring\n\nThis is your work inbox as you find it today. Some senders you know and some you don't. Go through it the way you normally would.");
    for (const k of [KINDS.newsletter!, KINDS.coldEmail!]) {
      expect(k.opening({ ...s, mode: "motivation" }, "You signed up last spring")).toMatch(/^Your situation: You signed up last spring\n\n/);
      expect(k.opening({ ...s, mode: "blind" }, "You signed up last spring")).not.toContain("Your situation");
      expect(k.opening({ ...s, mode: "motivation" }, "  ")).not.toContain("Your situation");
    }
  });

  it("the email kinds show emails, plain text and fetched pictures only", () => {
    for (const k of [KINDS.newsletter!, KINDS.coldEmail!]) {
      for (const m of ["message/rfc822", "text/html", "text/plain", "image/png", "image/jpeg", "image/gif", "image/webp"]) expect(k.shows(m)).toBe(true);
      for (const m of ["application/pdf", "image/svg+xml", "video/mp4", "text/csv", "image/pngx", "xtext/html"]) expect(k.shows(m)).toBe(false);
    }
  });

  it("each email kind marks its own words, and the others keep theirs", () => {
    const marks = (["newsletter", "coldEmail"] as const).map((type) => promptsMark({ ...site, subject: { type, title: "Hi", files: [], fields: {} } }));
    for (const m of marks) expect(m).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set([...marks, "bfa472b64cb844fa", "b48ff97d34013529"]).size).toBe(4);
    expect(promptsMark()).toBe("bfa472b64cb844fa");
    expect(promptsMark({ ...site, subject: pageSubject })).toBe("b48ff97d34013529");
  });

  it("email checks have their own areas, after the website's", () => {
    expect(title("check", "sending")).toBe("Sending and authentication");
    expect(title("check", "content")).toBe("Subject and content");
    expect(title("check", "rules")).toBe("Unsubscribe and sender");
    expect(ids("check").slice(0, 10)).toEqual(["speed", "design", "text", "accessibility", "forms", "links", "mobile", "search", "privacy", "security"]);
    expect(ids("check").slice(10, 13)).toEqual(["sending", "content", "rules"]);
  });

  it("the search ad kind reads a results page", () => {
    const k = KINDS.searchAd!;
    expect(k).toMatchObject({ type: "searchAd", noun: "search ad", plural: "search ads", reader: "searcher", readers: "searchers", studyName: "search study", describe: "You describe search ads for a search study.", wants: ["media"], serp: true, rotates: true, parts: ["headline", "description", "address", "sitelink"] });
    expect(k.caveat).toBe("Simulated searchers are good at finding problems. They don’t predict click-through rate, cost per click or conversions.");
    expect(k.inbox).toBeUndefined();
    expect(k.dark).toBeUndefined();
    expect(k.says?.it).toBe("this results page");
    expect(k.checks(ad)).toHaveLength(19);
    for (const m of ["image/png", "text/html", "application/pdf"]) expect(k.shows(m)).toBe(false);
    // Nobody else is drawn on a results page.
    for (const other of [KINDS.website!, KINDS.page!, KINDS.newsletter!, KINDS.coldEmail!]) expect([other.serp, other.rotates]).toEqual([undefined, undefined]);
  });

  it("the search ad kind never speaks of a website", () => {
    const k = KINDS.searchAd!, asks = k.interview.input_schema.properties;
    for (const words of [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), JSON.stringify(k.says), k.describe]) expect(words).not.toMatch(/website|\bsites?\b/i);
    expect(k.study).toContain("using a search engine, for a search study");
    expect(k.study).toContain(`How real people use a results page
- They typed the search for a reason and want an answer fast. Most look at the first few results and little else.
- Many skip anything marked as an ad without reading it. Others click the first thing that matches their words.
- They judge a result by its headline, its address and a few words under it. They don't read every result.
- Clicking an ad, clicking another result, searching again with other words and leaving are all normal.
- They don't click a result to be polite, and they don't try to help the study.

Being honest`);
    expect(k.study).not.toContain("They glance.");
    // The reader isn't told that an advertiser is behind the study.
    expect(k.study).not.toMatch(/advertiser/i);
    // Both tools are sent from the first screen on, so neither may give the ad away.
    for (const tool of [k.act, k.interview]) expect(JSON.stringify(tool)).not.toMatch(/\bads?\b|advert|sponsor/i);
    expect(k.opening({ ...site, mode: "motivation", subject: ad }, "You need a plumber today")).not.toMatch(/\bads?\b|advert|sponsor/i);
    expect(k.interview.description).toContain("That message says what “it” is.");
    expect(JSON.stringify(k.interview)).not.toContain("results page");
    expect(asks.purpose.description).toBe("What it is for, as this person understood it. Say if they aren't sure");
    expect(asks.clarity.description).toBe("How clear it was what it offers. 1 is not at all, 3 is so-so, 5 is completely");
    expect(Object.keys(asks)).toEqual(["noticed", ...Object.keys(text.interview.input_schema.properties)]);
    expect(k.interview.input_schema.required).toEqual(["noticed", ...text.interview.input_schema.required]);
    expect(asks).toMatchObject({ noticed: { type: "boolean", description: "Whether this person noticed it during the visit, before this message." } });
    for (const other of [KINDS.website!, KINDS.page!, KINDS.newsletter!, KINDS.coldEmail!]) expect(other.interview.input_schema.properties).not.toHaveProperty("noticed");
    expect(k.act.input_schema.properties.action.enum).toEqual(text.act.input_schema.properties.action.enum);
    // The website's own words are untouched.
    expect(text.interview.input_schema.properties.intent.description).toBe("Whether they would do what the site wants, such as buy, sign up or get in touch");
  });

  it("a searcher is told what they typed, and their situation except in a blind test", () => {
    const k = KINDS.searchAd!, s = { ...site, subject: ad }, need = "You need a plumber today";
    const typed = "You typed “emergency plumber” into a search engine. This is the results page. Do what you normally would: click what you'd click, search again or leave.";
    expect(k.opening({ ...s, mode: "motivation" }, need)).toBe(`Your situation: ${need}\n\n${typed}`);
    expect(k.opening({ ...s, mode: "blind" }, need)).toBe(typed);
    expect(k.opening({ ...s, mode: "motivation" }, "  ")).toBe(typed);
    const none = "You typed a search into a search engine. This is the results page. Do what you normally would: click what you'd click, search again or leave.";
    expect(k.opening({ ...site, mode: "blind" }, "")).toBe(none);
    expect(k.opening({ ...s, subject: { ...ad, title: "  " } }, "")).toBe(none);
  });

  it("only the closing message asks about the ad, and is fair to someone who never noticed it", () => {
    const k = KINDS.searchAd!, about = (fields: Record<string, string>) => k.closing!({ ...ad, fields });
    const asked = about({ business: "Larkfield Plumbing", finalUrl: "https://www.larkfield.example/repairs", headlines: "Fast repairs" });
    expect(asked).toContain("the ad from “Larkfield Plumbing”");
    expect(asked).toContain("not about the results page or the search engine");
    expect(asked).toContain("Not noticing it, skipping it and not clicking it are all normal.");
    expect(asked).toContain("take the middle of any scale they saw too little to judge");
    expect(asked.slice(asked.indexOf("\n- "))).toMatch(/^\n- noticed: /);
    for (const name of ["noticed", "purpose", "clarity", "trust", "would_return", "intent"]) expect(asked).toMatch(new RegExp(`^- ${name}: `, "m"));
    // Everyone sees the address, but not everyone sees the same headline.
    expect(about({ finalUrl: "www.larkfield.example/repairs", headlines: "Fast repairs" })).toContain("the ad from “larkfield.example”");
    expect(about({ headlines: "1. Fast repairs\nOpen now" })).toContain("the ad “Fast repairs”");
    expect(about({})).toContain("one ad on the results page");
    for (const other of [KINDS.website!, KINDS.page!]) expect([other.closing, other.place]).toEqual([undefined, undefined]);
  });

  it("whoever writes the reasons knows the search, and isn't to mention an ad", () => {
    expect(KINDS.searchAd!.arrives!(ad)).toBe("Every one of them has just typed this into a search engine: “emergency plumber”. Give each a reason in their own life to search for it today. Don't mention an ad or an advertiser.");
  });

  it("a search ad marks its own words, and the others keep theirs", () => {
    const mark = promptsMark({ ...site, subject: ad });
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(["bfa472b64cb844fa", "b48ff97d34013529", "b1ba01842ec1fdfc", "7053e3b683490416"]).not.toContain(mark);
  });

  it("ad checks have their own areas, after the email's", () => {
    expect(ids("check").slice(0, 13)).toEqual(["speed", "design", "text", "accessibility", "forms", "links", "mobile", "search", "privacy", "security", "sending", "content", "rules"]);
    expect(ids("check").slice(13, 16)).toEqual(["copy", "policy", "landing"]);
    expect(title("check", "copy")).toBe("Headlines and descriptions");
    expect(title("check", "policy")).toBe("Policy and style");
    expect(title("check", "landing")).toBe("Landing page");
  });

  // Five kinds that are met in a scene: a feed, an article, a profile or a set of screens.
  const FIVE = ["socialAd", "socialPost", "banner", "profile", "prototype"] as const;
  const subjectOf = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
  const asked = (type: Subject["type"], mode: Setup["mode"], over: Partial<Subject> = {}, situation = "Your train is late") => KINDS[type]!.opening({ ...site, mode, subject: subjectOf(type, over) }, situation);

  it("the five social kinds have their own names, people and scene", () => {
    const media = ["image/png", "image/jpeg", "image/webp", "image/gif"], film = ["video/mp4", "video/quicktime"];
    const shape = {
      socialAd: { noun: "social ad", plural: "social ads", reader: "viewer", readers: "viewers", place: "feed", studyName: "feed study", describe: "You describe social ads for a feed study.", wants: ["media"], scene: "feed", parts: ["creative", "text", "headline", "button"], reason: "to be scrolling right now", caveat: "Simulated viewers are good at finding problems. They don’t predict reach, view rate, click-through rate or sales." },
      socialPost: { noun: "social post", plural: "social posts", reader: "viewer", readers: "viewers", place: "feed", studyName: "feed study", describe: "You describe social posts for a feed study.", wants: ["media"], scene: "feed", parts: ["creative", "text"], reason: "to be scrolling right now", caveat: "Simulated viewers are good at finding problems. They don’t predict reach, likes, comments or shares." },
      banner: { noun: "banner ad", plural: "banner ads", reader: "reader", readers: "readers", place: "article", studyName: "reading study", describe: "You describe banner ads for a reading study.", wants: [], scene: "article", reason: "to be reading the news right now", caveat: "Simulated readers are good at finding problems. They don’t predict viewability, click-through rate or sales." },
      profile: { noun: "profile", plural: "profiles", reader: "visitor", readers: "visitors", studyName: "profile study", describe: "You describe social profiles for a profile study.", wants: ["media"], scene: "profile", parts: ["bio", "posts", "address"], caveat: "Simulated visitors are good at finding problems. They don’t predict follower growth." },
      prototype: { noun: "prototype", plural: "prototypes", reader: "visitor", readers: "visitors", studyName: "usability study", describe: "You describe design prototypes for a usability study.", wants: [], scene: "screens", caveat: "Simulated visitors are good at finding problems in a design. They don’t predict how the finished product will do." },
    } as const;
    const shows = { socialAd: [...media, ...film], socialPost: [...media, ...film], banner: media, profile: media, prototype: [...media, "application/pdf"] };
    for (const type of FIVE) {
      const k = KINDS[type]!;
      expect(k).toMatchObject({ type, ...shape[type] });
      for (const m of [...media, ...film, "application/pdf", "image/svg+xml", "text/html", "text/plain", "image/pngx"]) expect([type, m, k.shows(m)]).toEqual([type, m, shows[type].includes(m)]);
    }
    for (const other of ["website", "page", "newsletter", "coldEmail", "searchAd"] as const) expect([KINDS[other]!.scene, KINDS[other]!.live]).toEqual([undefined, undefined]);
  });

  it("only a prototype that is a link and nothing else plays on the open web", () => {
    const live = KINDS.prototype!.live!, file = { name: "1.png", mime: "image/png", size: 1, asset: "a" };
    expect(live(subjectOf("prototype", { link: "https://x.example/p" }))).toBe(true);
    expect(live(subjectOf("prototype", { link: "https://x.example/p", files: [file] }))).toBe(false);
    expect(live(subjectOf("prototype"))).toBe(false);
    for (const type of ["socialAd", "socialPost", "banner", "profile"] as const) expect(KINDS[type]!.live).toBeUndefined();
  });

  it("the five never speak of a website, nor of a network by name", () => {
    for (const type of FIVE) {
      const k = KINDS[type]!, words = [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), JSON.stringify(k.says)];
      for (const w of [...words, k.describe]) expect(w).not.toMatch(/website|\bsites?\b/i);
      const told = [...words, k.closing?.(subjectOf(type)) ?? "", ...(["blind", "motivation", "task"] as const).flatMap((mode) => ["photo", "work", "short", "video"].map((feed) => asked(type, mode, { fields: { feed, style: feed } }))), k.arrives?.(subjectOf(type)) ?? ""];
      for (const w of told) { expect(w).not.toMatch(/instagram|facebook|tiktok|linkedin|twitter|threads/i); expect(w).not.toMatch(/\bX\b/); }
      expect(k.act.input_schema.properties.action.enum).toEqual(text.act.input_schema.properties.action.enum);
      expect(Object.keys(k.interview.input_schema.properties)).toEqual(expect.arrayContaining(Object.keys(text.interview.input_schema.properties)));
      expect(k.study).toContain("\n\nBeing honest");
      expect(k.study).not.toContain("They glance.");
      expect(k.study).not.toMatch(/\ba article/);
    }
    // The website's own words are untouched.
    expect(text.study).toContain("How real people use websites");
    expect(text.interview.input_schema.properties.purpose.description).toBe("What this website is for, as this person understood it. Say if they aren't sure");
  });

  it("each study says how real people do it", () => {
    const says = (type: Subject["type"], doing: string, habits: string) => { for (const w of [doing, `${habits}\n\nBeing honest`]) expect(KINDS[type]!.study).toContain(w); };
    for (const type of ["socialAd", "socialPost"] as const) says(type, "scrolling a social feed, for a feed study.", `How real people use a feed
- They are passing time, not looking for anything. Most posts get less than two seconds.
- They scroll past almost every ad without reading it. A picture or a first line has to earn the stop.
- Video starts silent. Most never turn the sound on, and most leave within three seconds.
- Liking is cheap, commenting is rare and sharing is rarer. Tapping through to a page outside the feed is rarest.
- They don't stop on a post to be polite, and they don't try to help the study.`);
    says("banner", "reading an article, for a reading study.", `How real people read an article
- They came for the article. They read the headline and the first lines, then skim, and many leave before the end.
- Their eyes skip the places where ads usually sit, unless something there catches them.
- Reading on, opening something else on the page and leaving are all normal.
- They don't read or click anything to be polite, and they don't try to help the study.`);
    expect(KINDS.banner!.study).not.toMatch(/banner/i);
    says("profile", "looking at a social profile, for a profile study.", `How real people look at a profile
- They decide within a few seconds whether this is who they were looking for.
- They read the name, the picture and the first line of the description, then glance at the latest posts.
- They follow when it is clear what they would get. They leave when they can't tell what the account is for.
- They don't follow to be polite, and they don't try to help the study.`);
    says("prototype", "trying an early design, for a usability study.", `How real people use an early design
- They use it like the real product and get confused when something doesn't respond.
- They click what looks clickable. When nothing happens they try once more, then something else.
- They judge it by whether they can tell what to do next.`);
  });

  it("nobody in a feed or an article is told what is being tested before the visit ends", () => {
    const secret = { title: "Spring push", text: "Fresh words", fields: { name: "Larkfield Plumbing", brand: "larkfield.example", finalUrl: "https://larkfield.example/repairs", headline: "Fast repairs" } };
    for (const type of ["socialAd", "socialPost", "banner"] as const) {
      const k = KINDS[type]!;
      // Both tools are sent from the first screen on.
      for (const w of [JSON.stringify(k.act), JSON.stringify(k.interview)]) expect(w).not.toMatch(/\b(ads?|posts?|banners?)\b|advert|sponsor/i);
      for (const mode of ["blind", "motivation", "task"] as const) expect(asked(type, mode, secret)).not.toMatch(/\b(ads?|posts?|banners?)\b|advert|sponsor|larkfield|spring|fresh|repairs/i);
      expect(k.study).not.toMatch(/advertiser|under test|being tested/i);
      expect(k.interview.description).toContain("That message says what “it” is.");
      expect(Object.keys(k.interview.input_schema.properties)[0]).toBe("noticed");
      expect(k.interview.input_schema.required).toEqual(["noticed", ...text.interview.input_schema.required]);
    }
    for (const type of ["profile", "prototype"] as const) {
      expect(KINDS[type]!.interview.input_schema.properties).not.toHaveProperty("noticed");
      expect(KINDS[type]!.closing).toBeUndefined();
    }
  });

  it("only the closing message names it, and is fair to someone who never noticed it", () => {
    const about = (type: Subject["type"], fields: Record<string, string>, over: Partial<Subject> = {}) => KINDS[type]!.closing!(subjectOf(type, { fields, ...over }));
    const cases = [
      [about("socialAd", { name: "Larkfield Plumbing" }), "the ad from “Larkfield Plumbing”"],
      [about("socialAd", { brand: "larkfield.example" }), "the ad from “larkfield.example”"],
      [about("socialPost", { name: "Larkfield Plumbing" }), "the post from “Larkfield Plumbing”"],
      [about("socialAd", {}), "one ad in the feed"], [about("socialPost", {}), "one post in the feed"],
      [about("banner", { finalUrl: "https://www.larkfield.example/repairs", brand: "other.example" }), "the ad from “larkfield.example”"],
      [about("banner", { brand: "larkfield.example" }), "the ad from “larkfield.example”"], [about("banner", {}), "one ad in the article"],
    ] as const;
    for (const [said, name] of cases) {
      expect(said).toContain(name);
      expect(said).toMatch(/not noticing it/i);
      expect(said).toContain("are all normal.");
      expect(said).toContain("take the middle of any scale they saw too little to judge");
      for (const q of ["noticed", "purpose", "clarity", "trust", "would_return", "intent"]) expect(said).toMatch(new RegExp(`^- ${q}: `, "m"));
    }
    const banner = { name: "b.png", mime: "image/png", size: 1, asset: "a" };
    expect(about("banner", {}, { files: [banner, banner] })).toContain("may have been in more than one place");
    expect(about("banner", {}, { files: [banner] })).not.toContain("more than one place");
  });

  it("people are told where they are, and their situation except in a blind test", () => {
    const need = "Your train is late", feed = (place: string) => `You have a few minutes and you're scrolling ${place}. This is your feed. Do what you normally would: keep scrolling, stop on what interests you, or close it.`;
    for (const type of ["socialAd", "socialPost"] as const) {
      expect(asked(type, "motivation", { fields: { feed: "work" } })).toBe(`Your situation: ${need}\n\n${feed("a professional network")}`);
      expect(asked(type, "blind", { fields: { feed: "video" } })).toBe(feed("a short-video app"));
      expect(asked(type, "motivation", {}, "  ")).toBe(feed("a photo and video app"));
      expect(KINDS[type]!.opening(site, "")).toBe(feed("a social app"));
    }
    expect(asked("banner", "motivation")).toBe(`Your situation: ${need}\n\nYou opened this article to read it. Do what you normally would.`);
    expect(asked("banner", "blind")).toBe("You opened this article to read it. Do what you normally would.");
    const looked = "You heard of “Larkfield” and looked them up on a professional network. This is their profile. Decide for yourself whether they are worth following or contacting.";
    expect(asked("profile", "motivation", { fields: { style: "work" } })).toBe(`Your situation: ${need}\n\n${looked}`);
    expect(asked("profile", "blind", { fields: { style: "work" } })).toBe(looked);
    expect(KINDS.profile!.opening(site, "")).toBe("You heard of someone and looked them up on a social app. This is their profile. Decide for yourself whether they are worth following or contacting.");
  });

  it("a prototype opens as a website does, in its own words, and leaves what the owner typed alone", () => {
    const early = "\n\nThis is an early design, not the finished product. Some things don't respond yet. Click where you would expect to.";
    expect(asked("prototype", "motivation", {}, "Your website costs $& too much")).toBe(`Your situation: Your website costs $& too much\n\nYou've just opened this prototype. Decide for yourself whether it's worth your time.${early}`);
    // From a share link, people are also told to leave the tool around it alone.
    expect(asked("prototype", "blind", { files: [], link: "https://x.example/p" })).toMatch(new RegExp(`${early.trim()} A design tool shows it\\. The tool's own bar.* is stopped by the study, on the design's own screens too\\. That isn't a fault in the design\\.$`));
    expect(asked("prototype", "blind")).toBe(`You've just landed on a prototype. Nobody told you what it is or what it does. Look at it the way you normally would, for as long as you'd care to.${early}`);
    expect(KINDS.prototype!.opening({ ...site, mode: "task", task: "Find the site map" }, "")).toBe(`You've just opened this prototype because you want to do this: Find the site map\n\nGo about it your own way. Give up if you normally would. When you've done it, leave with the reason task_done.${early}`);
  });

  it("whoever writes the reasons isn't to mention an ad, a post or a brand", () => {
    for (const type of ["socialAd", "socialPost"] as const) expect(KINDS[type]!.arrives!(subjectOf(type, { fields: { feed: "short" } }))).toBe("None of them went looking for this. Each is scrolling a short-post app with a few minutes to spare. Give each a moment in their own day for it, such as a break at work or the sofa in the evening. Don't mention an ad, a post or a brand.");
    expect(KINDS.banner!.arrives!(subjectOf("banner"))).toBe("Each of them is reading a news article online. Give each a reason in their own day to be reading the news now. Don't mention an ad.");
    for (const type of ["profile", "prototype"] as const) { expect(KINDS[type]!.arrives).toBeUndefined(); expect(KINDS[type]!.reason).toMatch(/^to /); expect(KINDS[type]!.reason).not.toMatch(/\bads?\b|\bposts?\b/); }
  });

  it("the five mark their own words, and the others keep theirs", () => {
    const marks = FIVE.map((type) => promptsMark({ ...site, subject: subjectOf(type) })), pinned = ["bfa472b64cb844fa", "b48ff97d34013529", "b1ba01842ec1fdfc", "7053e3b683490416", "45769c41ff138ce1"];
    expect(marks).toEqual(["4e68c7940c23a7d0", "c5a328994b280289", "071beea38f08dbe3", "1e66d5c99df4784d", "be2a271b46adee43"]);
    expect(new Set([...marks, ...pinned]).size).toBe(10);
    // The mark covers the closing message as it reads when the name is known.
    for (const type of ["socialAd", "socialPost", "banner"] as const) {
      const k = KINDS[type]!, closing = k.closing!, mark = promptsMark({ ...site, subject: subjectOf(type) });
      try {
        k.closing = (s) => closing(s).replace(/ from “[^”]+”/, " by them");
        expect(promptsMark({ ...site, subject: subjectOf(type) })).not.toBe(mark);
      } finally { k.closing = closing; }
    }
  });

  it("social checks have their own areas, after the ad's", () => {
    expect(ids("check").slice(16, 18)).toEqual(["creative", "words"]);
    expect(title("check", "creative")).toBe("Picture and video");
    expect(title("check", "words")).toBe("Words");
  });

  /** The kinds of phase 6. */
  const SEVEN = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"] as const, SAID = ["aiAnswer", "brandVoice", "support"] as const;
  // Four documents and a press release.
  const DOCS = ["deck", "proposal", "onePager", "pressRelease", "jobPost"] as const, PAPERS = ["deck", "proposal", "onePager"] as const;
  const doc = (mime: string) => ({ name: "a", mime, size: 1, asset: "a" });

  it("the five document kinds have their own names, people and scene", () => {
    const shape = {
      deck: { noun: "deck", plural: "decks", reader: "reader", readers: "readers", studyName: "reading study", describe: "You describe slide decks for a reading study.", wants: ["work"], scene: "slides", steps: 45, pace: 0.35, parts: ["opening", "slides", "proof", "price", "ask"], caveat: "Simulated readers are good at finding problems. They don’t predict whether a deal closes or money is raised." },
      proposal: { noun: "proposal", plural: "proposals", reader: "reader", readers: "readers", studyName: "reading study", describe: "You describe proposals and quotes for a reading study.", wants: ["work"], scene: "paper", steps: 45, pace: 0.35, parts: ["summary", "scope", "price", "terms", "ask"], caveat: "Simulated readers are good at finding problems. They don’t predict whether a proposal is accepted." },
      onePager: { noun: "one-pager", plural: "one-pagers", reader: "reader", readers: "readers", studyName: "reading study", describe: "You describe short documents for a reading study.", wants: ["work"], scene: "paper", steps: 6, timeUp: "Your half-minute is up, and you put it away.", parts: ["headline", "body", "proof", "ask"], caveat: "Simulated readers are good at finding problems. They don’t predict downloads, leads or sales." },
      pressRelease: { noun: "press release", plural: "press releases", reader: "journalist", readers: "journalists", studyName: "inbox study", describe: "You describe press releases for an inbox study.", wants: ["work", "media"], inbox: "press", place: "inbox", dark: true, parts: ["subject", "preview", "sender", "body"], caveat: "Simulated journalists are good at finding problems. They don’t predict coverage." },
      jobPost: { noun: "job post", plural: "job posts", place: "job site", reader: "job seeker", readers: "job seekers", studyName: "job search study", describe: "You describe job posts for a job search study.", wants: ["work"], scene: "board", rotates: true, reason: "to be looking at jobs right now", parts: ["title", "pay", "duties", "requirements", "company"], caveat: "Simulated job seekers are good at finding problems. They don’t predict how many people apply or who is hired." },
    } as const;
    for (const type of DOCS) expect(KINDS[type]).toMatchObject({ type, ...shape[type] });
    for (const type of ["pressRelease", "jobPost"] as const) expect([KINDS[type]!.steps, KINDS[type]!.timeUp, KINDS[type]!.pace]).toEqual([undefined, undefined, undefined]);
    expect([KINDS.proposal!.timeUp, KINDS.onePager!.pace]).toEqual([undefined, undefined]);
    expect(KINDS.pressRelease!.scene).toBeUndefined();
  });

  it("a document's scene is never taken for a social one", () => {
    expect(DOCS.map((type) => docScene(type))).toEqual(["slides", "paper", "paper", undefined, "board"]);
    expect(FIVE.map((type) => socialScene(type))).toEqual(["feed", "feed", "article", "profile", "screens"]);
    for (const type of DOCS) expect(socialScene(type)).toBeUndefined();
    for (const type of [...FIVE, "website", undefined] as const) expect(docScene(type)).toBeUndefined();
  });

  it("each document kind shows its own files, and never an old, macro or active one", () => {
    const pics = ["image/png", "image/jpeg", "image/gif", "image/webp"], shows = { deck: [PDF, PPTX], proposal: [PDF, DOCX], onePager: [PDF, DOCX, ...pics], jobPost: [] as string[] };
    const never = ["image/svg+xml", "text/html", "application/vnd.ms-powerpoint", "application/vnd.ms-powerpoint.presentation.macroEnabled.12", "application/msword", "video/mp4"];
    for (const type of ["deck", "proposal", "onePager", "jobPost"] as const) for (const m of [PDF, PPTX, DOCX, ...pics, ...never]) expect([type, m, KINDS[type]!.shows(m)]).toEqual([type, m, shows[type].includes(m)]);
    for (const m of ["message/rfc822", "text/html", "text/plain", ...pics, PDF, "image/svg+xml", "application/vnd.ms-powerpoint"]) expect(KINDS.pressRelease!.shows(m)).toBe(KINDS.coldEmail!.shows(m));
  });

  it("the document kinds never speak of a website", () => {
    for (const type of DOCS) {
      const k = KINDS[type]!, texts = [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), JSON.stringify(k.says), k.describe, k.opening({ ...site, mode: "motivation", subject: subjectOf(type) }, "")];
      for (const w of texts) {
        expect(w.replace(/\bjob sites?\b/gi, "")).not.toMatch(/website|\bsites?\b/i);
        expect(w).not.toMatch(/job job|\ba (?:email|article)\b/);
      }
      expect(k.act.input_schema.properties.action.enum).toEqual(text.act.input_schema.properties.action.enum);
      expect(k.act.input_schema.properties.leave_reason.enum).toEqual(text.act.input_schema.properties.leave_reason.enum);
      expect(k.study).toContain("\n\nBeing honest");
      expect(k.study).not.toContain("They glance.");
    }
  });

  it("each document study says how real people do it", () => {
    const says = (type: Subject["type"], doing: string, habits: string) => { for (const w of [doing, `${habits}\n\nBeing honest`]) expect(KINDS[type]!.study).toContain(w); };
    says("deck", "for a reading study.", `How real people read a deck they were sent
- They flip. Most slides get a few seconds, and they skip what doesn't concern them.
- They look for what matters to them, and often jump ahead to find it.
- They stop when they have their answer or lose interest. Few reach the last slide.
- They don't read every slide to be polite, and they don't try to help the study.`);
    says("proposal", "for a reading study.", `How real people read a proposal
- They go to the part that matters most to them first, and seldom read from front to back.
- They read the parts that touch their own job and skim the rest. Many stop before the last page.
- They rarely decide alone. They think about who else must agree and what those people will ask.
- They don't read every page to be polite, and they don't try to help the study.`);
    says("onePager", "for a reading study.", `How real people skim a short document
- They give it half a minute at most.
- They read the headline, the biggest numbers and whatever is in bold, and look at the pictures.
- They believe a claim more when a name, a number or a customer stands behind it.
- They don't study it to be polite, and they don't try to help the study.`);
    says("jobPost", "for a job search study.", `How real people look through job posts
- They scan titles, companies, places and pay. Most posts are never opened.
- Once inside they skim for what matters to them, and go back to the list as soon as they know enough.
- They save far more posts than they apply to. Applying takes effort, so they do it only when the job fits.
- They don't open every post to be thorough, and they don't try to help the study.`);
    expect(KINDS.pressRelease!.study).toBe(KINDS.coldEmail!.study);
  });

  it("people are told what a real reader would know", () => {
    const need = "Your train is late", sent = { fields: { sender: "Ada at Larkfield" } };
    const told = { deck: "sent you this deck. You have a few minutes between other things. Go through it the way you normally would: read what holds you, skip what doesn't, and close it when you have seen enough.", proposal: "sent your company this proposal. Your company is the client: whatever name the proposal gives its client, and wherever it says “you”, it means the company you work for. It is on your desk because your company has to decide on it. Read it the way you would before that decision.", onePager: "sent you this. You have about half a minute before your next thing. Skim it the way you normally would." };
    const larger = " You can’t pinch to zoom here. On a small screen, “Larger” opens a page bigger.";
    for (const type of PAPERS) {
      expect(asked(type, "motivation", sent)).toBe(`Your situation: ${need}\n\nAda at Larkfield ${told[type]}`);
      expect(asked(type, "blind")).toBe(`Someone ${told[type]}`);
      // Without a subject it is every sentence there is, so the mark covers them all.
      expect(KINDS[type]!.opening(site, "")).toBe(`Someone ${told[type]}${larger}`);
    }
    // Only a file shown as it was drawn has a larger view, and only where it is drawn small.
    for (const type of PAPERS) for (const [mime, more] of [[PDF, larger], [DOCX, ""], [PPTX, ""]] as const) if (KINDS[type]!.shows(mime)) expect(asked(type, "blind", { files: [{ name: "a", mime, size: 1, asset: "a" }] })).toBe(`Someone ${told[type]}${more}`);
    expect(asked("onePager", "blind", { files: [{ name: "a", mime: "image/png", size: 1, asset: "a" }] })).toContain(larger);
    expect(asked("pressRelease", "blind")).toBe("This is your work inbox as you find it today. Much of it is news that people hope you will cover. Go through it the way you normally would.");
    const rest = "These are the results. Look through them the way you normally would.";
    expect(asked("jobPost", "blind", { fields: { term: "plumber jobs" } })).toBe(`You searched a job site for “plumber jobs”. ${rest}`);
    expect(KINDS.jobPost!.opening(site, "")).toBe(`You searched a job site for jobs like yours. ${rest}`);
    expect(asked("onePager", "motivation", { fields: { points: "Saves a day a week\nCosts nothing" } })).not.toMatch(/saves a day|costs nothing/i);
  });

  it("a one-pager asks what stuck only once it is put away", () => {
    const k = KINDS.onePager!, closing = k.closing!(subjectOf("onePager", { fields: { points: "Saves a day a week" } }));
    for (const w of [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), k.reason!, k.timeUp!, asked("onePager", "motivation")]) expect(w).not.toMatch(/remember|stuck|recall|from memory|repeat/i);
    expect(k.interview.input_schema.properties.purpose.description).toBe("What this one-pager is for, as this person understood it. Say if they aren't sure");
    expect(closing).toMatch(/^- purpose: what they remember it said, in their own words. Only what stuck$/m);
    expect(closing).toMatch(/^- could_do: the claims, names or numbers they remember\. Only what they could repeat to a colleague/m);
    expect(closing).not.toContain("Saves a day");
    expect(KINDS.deck!.closing).toBeUndefined();
  });

  it("a document offers things, and a journalist is asked whether they would cover it", () => {
    const press = KINDS.pressRelease!.interview.input_schema.properties;
    for (const type of PAPERS) expect(KINDS[type]!.interview.input_schema.properties.could_do.description).toBe("Things it offers that this person noticed, in their own words. Only what they saw");
    expect(press.intent.description).toBe("Whether they would cover it, ask for more or pass it to a colleague");
    expect(KINDS.coldEmail!.interview.input_schema.properties.intent.description).toBe("Whether they would do what the email asks, such as reply, click or buy");
  });

  it("a job seeker isn't told which post is under test before the visit ends", () => {
    const k = KINDS.jobPost!, job = { title: "Boiler wizard", text: "Mend boilers", fields: { company: "Larkfield", wanted: "Gas certified", term: "heating engineer" } }, s = subjectOf("jobPost", job);
    for (const w of [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), k.arrives!(s), k.reason!, ...(["blind", "motivation", "task"] as const).map((mode) => asked("jobPost", mode, job))]) expect(w).not.toMatch(/boiler wizard|larkfield|gas certified|mend boilers/i);
    expect(k.arrives!(s)).toBe("Each of them is looking at jobs like “heating engineer” today. Give each a reason in their own working life to be looking now. Don't mention a company or a particular post.");
    const closing = k.closing!(s);
    expect(closing).toMatch(/^These questions are about one of the posts on that job site: “Boiler wizard” at Larkfield\./);
    expect(closing).toMatch(/not noticing it/i);
    expect(closing).not.toContain("Gas certified");
    for (const q of ["noticed", "purpose", "clarity", "trust", "would_return", "intent"]) expect(closing).toMatch(new RegExp(`^- ${q}: `, "m"));
    for (const part of [{ title: "" }, { fields: {} }]) expect(k.closing!(subjectOf("jobPost", { ...job, ...part }))).toMatch(/^These questions are about one of the posts on that job site\. /);
    expect(() => k.closing!({ type: "searchAd", title: "", files: [], fields: {} })).not.toThrow();
    expect(Object.keys(k.interview.input_schema.properties)).toEqual(["noticed", ...Object.keys(text.interview.input_schema.properties)]);
    expect(k.interview.input_schema.properties.intent.description).toBe("Whether they would apply: now, maybe later, unlikely or no");
    for (const type of ["deck", "proposal", "onePager", "pressRelease"] as const) expect("noticed" in KINDS[type]!.interview.input_schema.properties).toBe(false);
  });

  it("only what readers may miss is hidden, whatever its closing message", () => {
    const hidden = (type: keyof typeof KINDS) => hiddenAs(KINDS[type]!);
    expect((["searchAd", "socialAd", "banner", "socialPost", "jobPost"] as const).map(hidden)).toEqual(["ad", "ad", "ad", "post", "post"]);
    for (const type of ["website", "page", "newsletter", "coldEmail", "profile", "prototype", "deck", "proposal", "onePager", "pressRelease"] as const) expect(hidden(type)).toBeNull();
  });

  it("a journalist is asked about one email, named by its subject line and sender", () => {
    const k = KINDS.pressRelease!, about = (over: Partial<Subject>) => k.closing!(subjectOf("pressRelease", over));
    const full = about({ title: "Larkfield opens a bakery", fields: { fromName: "Ada Lark", fromAddress: "ada@larkfield.example" } });
    expect(full).toMatch(/^These questions are about one email in that inbox: “Larkfield opens a bakery” from Ada Lark\. /);
    expect(full).toContain("Not opening it is normal.");
    for (const q of ["purpose", "clarity", "trust", "would_return", "intent"]) expect(full).toMatch(new RegExp(`^- ${q}: `, "m"));
    expect(full).not.toMatch(/noticed:|press release/);
    expect(about({ title: "News", fields: { fromAddress: "ada@larkfield.example" } })).toContain("“News” from ada@larkfield.example.");
    expect(about({ title: " " })).toMatch(/^These questions are about one email in that inbox\. /);
  });

  it("nobody is told a press release is why they opened their inbox", () => {
    const k = KINDS.pressRelease!;
    expect(k.reason).toBe("to be going through their work inbox right now");
    expect(k.arrives!(subjectOf("pressRelease"))).toBe("Give each a beat and a working day. Don't mention a release, an email, a sender, a company or a story.");
    expect(usualReason(k)).toMatch(/inbox|email/);
    expect(usualReason(k)).not.toMatch(/link|release|story/);
    expect((["newsletter", "coldEmail"] as const).map((t) => usualReason(KINDS[t]!))).toEqual(["You have a few minutes for your email.", "You have a few minutes for your email."]);
  });

  it("the report's writer is told what the study made", () => {
    const made = (type: Subject["type"], over: Partial<Subject> = {}) => KINDS[type]!.made!(subjectOf(type, over)), plain = " The file was shown as words and pictures only. Its fonts, colours, spacing and layout are the study's, not the author's. Report nothing about how it looks.";
    const deck = "The study made the viewer around the slides: the bar, the buttons and the slide list. Don't report problems with them.", pages = "The study made the viewer around the pages: the bar, the buttons and the contents list. Don't report problems with them.";
    expect(made("deck", { files: [doc(PPTX)] })).toBe(deck + plain);
    const small = " On a phone or a zoomed-in screen it was drawn small. Don't report small text that only readers on those met, unless the check of the smallest text flags it too.";
    expect(made("deck", { files: [doc(PDF)] })).toBe(deck + small);
    expect(made("proposal", { files: [doc(DOCX)] })).toBe(pages + plain);
    expect(made("onePager", { text: "Pasted" })).toBe(pages + plain);
    expect(made("onePager", { files: [doc("image/png")] })).toBe(pages + small);
    expect(made("pressRelease")).toMatch(/^The study made the inbox and the other emails\. Don't report problems with them\. The study's inbox also leaves out background pictures /);
    const board = "The study made the job site, the other posts and their order. Each person saw the post under test at a different place in the list. Don't report problems with the site or the other posts.";
    expect(made("jobPost", { fields: { boardBy: "written" } })).toBe(board);
    expect(made("jobPost", { fields: { boardBy: "bank" } })).toBe(`${board} The other posts were the study's plain built-in ones, so don't compare their writing with the post's.`);
    for (const type of ["newsletter", "coldEmail"] as const) expect(made(type)).toContain("The study made the inbox and the other emails.");
    for (const type of ["website", "page", "searchAd", ...FIVE.filter((x) => x !== "prototype")] as const) expect(KINDS[type]!.made).toBeUndefined();
  });

  it("the five document kinds mark their own words, and the others keep theirs", () => {
    const marks = DOCS.map((type) => promptsMark({ ...site, subject: subjectOf(type) }));
    expect(marks).toEqual(["b86ceb362a5f777e", "814d6516543c3af6", "1505d812f73592d2", "243e9e1c598f49c8", "47829602ae4b4a36"]);
    for (const m of marks) expect(m).toMatch(/^[0-9a-f]{16}$/);
    const pinned = ["bfa472b64cb844fa", "b48ff97d34013529", "b1ba01842ec1fdfc", "7053e3b683490416", "45769c41ff138ce1", "4e68c7940c23a7d0", "c5a328994b280289", "071beea38f08dbe3", "1e66d5c99df4784d", "be2a271b46adee43"];
    expect(new Set([...marks, ...pinned]).size).toBe(15);
    // The mark covers a job post's closing message as it reads when the post's name is known.
    const k = KINDS.jobPost!, closing = k.closing!;
    try {
      k.closing = (s) => closing(s).replace(/: “[^”]+” at /, ": the one at ");
      expect(promptsMark({ ...site, subject: subjectOf("jobPost") })).not.toBe(marks[4]);
    } finally { k.closing = closing; }
  });

  it("someone without a written reason isn't told of a link to it", () => {
    for (const type of ["deck", "proposal", "onePager", "jobPost"] as const) expect(usualReason(KINDS[type]!)).toMatch(/^(You|It) (?!.*(link|post|undefined))/);
  });

  it("every kind with its words can be started, the documents too", () => {
    expect(COMING).toEqual([]);
    for (const type of Object.keys(KINDS)) expect([type, startable(type)]).toEqual([type, true]);
    expect([DOCUMENTS, MORE]).toEqual([[...DOCS], [...SEVEN]]);
    expect(["website", "deck", "toString", undefined, ...SEVEN].map(isMore)).toEqual([false, false, false, false, ...SEVEN.map(() => true)]);
    for (const type of ["website", "page", "newsletter", "coldEmail", "searchAd", ...FIVE, ...DOCS, ...SEVEN] as const) expect(startable(type)).toBe(true);
    for (const type of ["campaign", "toString", ""]) expect(startable(type)).toBe(false);
  });

  it("documents have their own check areas, a screen reader and an end by the clock", () => {
    expect(ids("check").slice(18)).toEqual(["layout", "substance", "voice", "language"]);
    expect([title("check", "voice"), title("check", "language")]).toEqual(["Voice and rules", "Language"]);
    expect([title("check", "layout"), title("check", "substance")]).toEqual(["Length and layout", "What it says"]);
    expect([title("need", "screenReader"), title("simulation", "screenReader")]).toEqual(["Screen reader", "They get no picture. They hear the page as a screen reader reads it and move by headings, links and controls."]);
    expect(title("leave", "time_up")).toBe("Time was up");
    expect(isFriction("time_up")).toBe(false);
    expect(text.act.input_schema.properties.leave_reason.enum).not.toContain("time_up");
  });

  it("the seven kinds have their own names, people and place", () => {
    const shape = {
      sequence: { noun: "email sequence", plural: "email sequences", reader: "reader", readers: "readers", place: "inbox", inbox: "personal", wants: ["work", "media"], steps: 63, daySteps: 8, parts: ["subject", "body", "ask", "sequence"], caveat: "Simulated readers are good at finding problems. They don’t predict open rates, replies or sales, and a few minutes stand in for days." },
      productEmail: { noun: "product email", plural: "product emails", reader: "reader", readers: "readers", place: "inbox", inbox: "personal", wants: ["media"], caveat: "Simulated readers are good at finding problems. They don’t predict open rates or what customers do next." },
      appListing: { noun: "app listing", place: "app store", plural: "app listings", reader: "shopper", readers: "shoppers", studyName: "app search study", describe: "You describe app listings for an app search study.", wants: ["media"], scene: "shelf", rotates: true, parts: ["title", "icon", "screenshots", "description"], caveat: "Simulated shoppers are good at finding problems. They don’t predict installs or ratings. The icon under test is the only real one among drawings, so it catches the eye more than it would in a real app store, and the share who opened it is likely too high." },
      youtube: { noun: "video", place: "video app", plural: "videos", reader: "viewer", readers: "viewers", studyName: "viewing study", describe: "You describe a video's title, thumbnail and opening for a viewing study.", wants: ["media"], scene: "shelf", rotates: true, parts: ["title", "thumbnail", "opening", "description"], caveat: "Simulated viewers are good at finding problems. They don’t predict views, click-through rate or watch time. The thumbnail under test is the only real one among drawings, so it catches the eye more than it would in a real video app, and the share who opened it is likely too high." },
      aiAnswer: { noun: "AI answer", place: "assistant", plural: "AI answers", reader: "buyer", readers: "buyers", studyName: "buying study", describe: "You describe what an AI assistant answered for a buying study.", wants: ["work", "media"], scene: "paper", rotates: true, asks: true, steps: 12, parts: ["answer"], caveat: "This is what one AI assistant answered on one day. Other assistants, and this one on another day, may answer differently. Simulated buyers don’t predict sales." },
      brandVoice: { noun: "set of pieces", place: "page", plural: "sets of pieces", reader: "customer", readers: "customers", studyName: "reading study", describe: "You describe pieces of a company's writing for a reading study.", wants: ["media"], scene: "paper", parts: ["tone"], caveat: "Simulated customers are good at noticing a change of voice. They don’t predict what customers think of the brand." },
      support: { noun: "support reply", plural: "support replies", reader: "customer", readers: "customers", studyName: "support study", describe: "You describe customer support replies for a support study.", wants: [], scene: "paper", rotates: true, steps: 10, parts: ["solution", "tone"], caveat: "Simulated customers are good at finding unclear or cold replies. They don’t predict satisfaction scores." },
    } as const;
    for (const type of SEVEN) expect(KINDS[type]).toMatchObject({ type, ...shape[type] });
    expect([KINDS.sequence!.studyName, KINDS.sequence!.describe]).toEqual(["inbox study", "You describe email sequences for an inbox study."]);
    expect(SEVEN.filter((type) => KINDS[type]!.scene === undefined)).toEqual(["sequence", "productEmail"]);
    expect(KINDS.brandVoice!.rotates).toBeUndefined();
  });

  it("each of the seven shows its own files", () => {
    const pics = ["image/png", "image/jpeg", "image/webp", "image/gif"], film = ["video/mp4", "video/quicktime"];
    const shows: Partial<Record<string, string[]>> = { appListing: pics, youtube: [...pics, ...film] };
    for (const type of [...SAID, "appListing", "youtube"] as const) for (const m of [...pics, ...film, "image/svg+xml", "text/html", "text/plain", "application/pdf"]) expect([type, m, KINDS[type]!.shows(m)]).toEqual([type, m, (shows[type] ?? []).includes(m)]);
    for (const type of ["sequence", "productEmail"] as const) for (const m of ["message/rfc822", "text/html", "image/png", "image/svg+xml", "video/mp4"]) expect(KINDS[type]!.shows(m)).toBe(KINDS.newsletter!.shows(m));
  });

  it("neither a shelf nor words on paper is taken for a social or a document test", () => {
    for (const type of SEVEN) expect([docScene(type), socialScene(type)]).toEqual([undefined, undefined]);
  });

  it("the limit on steps ends a shelf, a sequence and a sheet as time up", () => {
    for (const type of [...SEVEN].filter((x) => x !== "productEmail")) expect([type, byLimit(KINDS[type]!), leaveTitle({ ...site, subject: subjectOf(type) }, "time_up")]).toEqual([type, true, "The study’s step limit ended the visit"]);
    for (const type of ["website", "page", "newsletter", "coldEmail", "pressRelease", "productEmail", "searchAd", "onePager", ...FIVE] as const) expect(byLimit(KINDS[type]!)).toBe(false);
  });

  /** Everything a person is sent before the visit is over, in every way of testing. */
  const before = (type: (typeof SEVEN)[number], over: Partial<Subject> = {}) => {
    const k = KINDS[type]!, s = subjectOf(type, over);
    return [k.study, JSON.stringify(k.act), JSON.stringify(k.interview), JSON.stringify(k.says), k.arrives?.(s) ?? "", k.reason ?? "", k.usual!(s), k.opening(site, ""), ...(["blind", "motivation", "task"] as const).map((mode) => asked(type, mode, over))];
  };

  it("the seven name no real store, app or assistant, and never speak of a website", () => {
    for (const type of SEVEN) for (const w of [...before(type), KINDS[type]!.closing?.(subjectOf(type)) ?? "", KINDS[type]!.made!(subjectOf(type)), KINDS[type]!.describe]) {
      expect(w).not.toMatch(/App Store|Google Play|YouTube|ChatGPT|Gemini|Copilot|Perplexity|Siri|Alexa|Claude|undefined|\ba (?:app|AI|email)\b/);
      if (KINDS[type]!.scene) expect(w).not.toMatch(/website|\bsites?\b/i);
      expect(KINDS[type]!.study).toContain("\n\nBeing honest");
      expect(KINDS[type]!.study).not.toContain("They glance.");
      expect(KINDS[type]!.act.input_schema.properties.action.enum).toEqual(text.act.input_schema.properties.action.enum);
    }
  });

  it("nobody on a shelf, reading an answer or opening their inbox is told what is tested before the visit ends", () => {
    const secret = { title: "Tidewell", text: "Fresh words", fields: { maker: "Harbourline", channel: "Harbourline", subtitle: "Plans every dinner", company: "Harbourline", brand: "Harbourline", rivals: "Bolting\nCraneway", category: "meal planners", term: "dinner ideas", topic: "Stewing", icon: "x.png", captions: "Sizzle", fromName: "Harbourline" } };
    for (const type of ["appListing", "youtube", "aiAnswer", "sequence"] as const) {
      for (const w of before(type, secret)) expect(w).not.toMatch(/Tidewell|Harbourline|Fresh words|Plans every|Bolting|Craneway|Stewing|Sizzle/);
    }
    for (const type of ["appListing", "youtube", "aiAnswer"] as const) {
      const closing = KINDS[type]!.closing!(subjectOf(type, secret));
      expect(closing).toContain("“Tidewell”");
      expect(closing).not.toMatch(/Harbourline|Bolting/);
      for (const q of ["noticed", "purpose", "clarity", "trust", "would_return", "intent"]) expect(closing).toMatch(new RegExp(`^- ${q}: `, "m"));
      expect(Object.keys(KINDS[type]!.interview.input_schema.properties)).toEqual(["noticed", ...Object.keys(text.interview.input_schema.properties)]);
      expect(KINDS[type]!.interview.description).toContain("That message says what “it” is.");
      expect(KINDS[type]!.closing!(subjectOf(type, { title: " " }))).not.toContain("“”");
    }
    // Only a product email's sender is known beforehand: the reader has just done something there. Its subject line isn't.
    for (const w of before("productEmail", { ...secret, fields: { ...secret.fields, moment: "welcome" } })) expect(w).not.toMatch(/Tidewell|Fresh words/);
  });

  it("brand voice and support readers are told no rules, nor who or what answered", () => {
    const over = { title: "Tidewell", text: "Fresh words", fields: { company: "Larkfield", rules: "Never shout", never: "cheap", from: "bot" } };
    for (const type of ["brandVoice", "support"] as const) for (const w of before(type, over)) expect(w).not.toMatch(/shout|cheap|Tidewell|Fresh words|\bbot\b|chatbot/i);
    // What the test is about, and its rules, are nobody's to know before the end.
    for (const w of before("brandVoice", over)) expect(w).not.toMatch(/\btone|\bvoice|someone else|\bpieces?\b|\bparts\b|stiff|jokey|salesy|sounds?\b|consisten|the rest\b/i);
    const closing = KINDS.brandVoice!.closing!(subjectOf("brandVoice", over));
    expect(closing).toMatch(/^- could_do: the pieces, by title exactly as written, that sounded as if someone else wrote them/m);
    expect(closing).toMatch(/^- worst: the one sentence that sounded least like the rest, quoted/m);
    expect(closing).not.toMatch(/shout|cheap|Tidewell/);
    expect(KINDS.support!.closing).toBeUndefined();
  });

  it("the seven are told what a real person would know", () => {
    const need = "Your train is late", personal = "This is your email inbox as you find it today. Go through it the way you normally would: open what you'd open and skip the rest.";
    const work = "This is your work inbox as you find it today. Some senders you know and some you don't. Go through it the way you normally would.";
    expect(asked("sequence", "blind")).toBe(personal);
    expect(asked("sequence", "motivation", { fields: { inbox: "work" } })).toBe(`Your situation: ${need}\n\n${work}`);
    expect(asked("productEmail", "blind", { fields: { moment: "reset", brand: "Larkfield" } })).toBe(`You asked Larkfield to reset your password a minute ago. ${personal}`);
    expect(asked("productEmail", "blind", { fields: { moment: "other" } })).toBe(personal);
    expect(asked("appListing", "motivation", { fields: { term: "meal planner" } })).toBe(`Your situation: ${need}\n\nYou searched an app store for “meal planner”. These are the results. Look through them the way you normally would.`);
    expect(KINDS.appListing!.opening(site, "")).toBe("You searched an app store for apps like this. These are the results. Look through them the way you normally would.");
    expect(asked("youtube", "blind")).toBe("You opened a video app with a few minutes to spare. This is what it suggests. Do what you normally would.");
    for (const mode of ["blind", "motivation"] as const) expect(asked("aiAnswer", mode, {}, "Which payroll tool suits a cafe?")).toBe("You asked an AI assistant this: “Which payroll tool suits a cafe?” This is its answer. Read it the way you normally would and decide what you would do next.");
    expect(asked("brandVoice", "blind", { fields: { company: "Larkfield" } })).toBe("These are a few things Larkfield has written: pages, emails or posts. Read them the way you normally would.");
    expect(asked("brandVoice", "blind")).toContain("These are a few things one company has written");
    // What a customer wrote is their situation, so another one is never told.
    expect(asked("support", "motivation", { fields: { company: "Larkfield" } })).toBe("You wrote to Larkfield’s support, and this is what you wrote and what came back. Read the reply the way you would if the problem were yours.");
  });

  it("whoever writes their reasons knows what they came for", () => {
    expect(KINDS.appListing!.arrives!(subjectOf("appListing", { fields: { category: "Food" } }))).toBe("Each of them is looking for an app for “Food” today. Give each a reason in their own day to be looking now. Don't mention an app or a company.");
    expect(KINDS.aiAnswer!.arrives!(subjectOf("aiAnswer", { fields: { category: "payroll software" } }))).toBe("Each of them is about to ask an AI assistant for help choosing payroll software. Write the exact question each would type, in their own words, in one or two sentences. Don't name any company or product.");
    expect(usualReason(KINDS.aiAnswer!, subjectOf("aiAnswer", { fields: { category: "payroll software" } }))).toBe("Which payroll software would you recommend for someone like me?");
    for (const type of SEVEN) expect(usualReason(KINDS[type]!)).not.toMatch(/link|undefined/);
  });

  it("the closing questions fit what was read", () => {
    const asks = (type: (typeof SEVEN)[number]) => KINDS[type]!.interview.input_schema.properties;
    expect(asks("aiAnswer")).toMatchObject({ noticed: { type: "boolean", description: "Whether this person noticed it during the visit, before this message." } });
    expect([asks("brandVoice").could_do.description, asks("brandVoice").worst.description]).toEqual(["What the message at the end asks for", "What the message at the end asks for"]);
    expect([asks("brandVoice").purpose.description, asks("brandVoice").intent.description]).toEqual(["What this company does, as this person understood it. Say if they aren't sure", "Whether they would buy from this company or get in touch"]);
    expect(asks("support").intent.description).toBe("Whether they would do what the reply says: now, maybe later, unlikely or no. No when they would write again or give up");
    const leave = (type: (typeof SEVEN)[number]) => KINDS[type]!.act.input_schema.properties.action.description.split("leave: ")[1];
    expect(SEVEN.map(leave)).toEqual(["close the inbox", "close the email", "close the app store", "close the video app", "close the AI answer", "close the page", "close the support reply"]);
    expect([asks("support").purpose.description, asks("support").task_outcome.description]).toEqual(["What the reply told them to do, as far as they could tell.", "Whether they think this reply would solve their problem"]);
    for (const type of ["sequence", "productEmail", "brandVoice", "support"] as const) expect("noticed" in asks(type)).toBe(false);
    expect(KINDS.searchAd!.interview.input_schema.properties).toMatchObject({ noticed: { description: "Whether this person noticed it during the visit, before this message." } });
    const from = { fields: { fromName: "Ada Lark" } };
    expect(KINDS.sequence!.closing!(subjectOf("sequence", from))).toMatch(/^These questions are about the emails that came from Ada Lark over those days\. /);
    expect(KINDS.productEmail!.closing!(subjectOf("productEmail", from))).toMatch(/^These questions are about one email in that inbox: “Larkfield” from Ada Lark\. /);
    expect(SEVEN.map((type) => hiddenAs(KINDS[type]!))).toEqual([null, null, "app", "video", "brand", null, null]);
  });

  it("the report's writer is told what the study made around the seven", () => {
    const made = (type: Subject["type"]) => KINDS[type]!.made!(subjectOf(type));
    const rest = " Each person saw the one under test at a different place. The others have drawn pictures where it has real ones, so don't compare how they look. Don't report problems with the ";
    expect(made("appListing")).toBe(`The study made the store, the other apps and their order.${rest}store or the others.`);
    expect(made("youtube")).toBe(`The study made the video app, the other videos and their order.${rest}video app or the others.`);
    expect(made("aiAnswer")).toBe("The study made the page around the answer. The answer itself was written by an AI assistant, not by the brand, so report what it says and never how it is written.");
    expect(made("support")).toMatch(/^The study made the page around the text\. Don't report problems with it\. Words in square brackets/);
    expect(made("brandVoice")).toBe("The study made the page around the text. Don't report problems with it.");
    for (const type of ["sequence", "productEmail"] as const) expect(made(type)).toBe(made("pressRelease"));
  });

  it("each of the five studies says how real people do it", () => {
    const first = { appListing: "How real people look for an app\n- They scan icons and names.", youtube: "How real people pick a video\n- They decide on the picture and the title together, in about a second each.", aiAnswer: "How real people read an AI assistant's answer\n- They read the first lines", brandVoice: "How real people read a company's writing\n- They skim, and stop at what concerns them.", support: "How real people read a support reply\n- They look for the answer to their own question first, and skim the rest." } as const;
    for (const [type, words] of Object.entries(first)) expect(KINDS[type as keyof typeof first]!.study).toContain(words);
    for (const type of ["sequence", "productEmail"] as const) expect(KINDS[type]!.study).toBe(KINDS.newsletter!.study);
    for (const [type, who] of [["aiAnswer", "The assistant's maker"], ["brandVoice", "The company behind them"], ["support", "Whoever wrote the reply"]] as const) expect(KINDS[type]!.study).toContain(`${who} wants to learn`);
  });

  it("the seven mark their own words", () => {
    const marks = SEVEN.map((type) => promptsMark({ ...site, subject: subjectOf(type) }));
    expect(marks).toEqual(["35e8ba631a6cbb3f", "094547cb3fb56a5b", "f58e31b363019743", "69f1689681b20952", "89a5eb1ab00a12c2", "653993a695bbd87a", "307ea98e71eb5cde"]);
    const pinned = ["bfa472b64cb844fa", "b48ff97d34013529", "b1ba01842ec1fdfc", "7053e3b683490416", "45769c41ff138ce1", "4e68c7940c23a7d0", "c5a328994b280289", "071beea38f08dbe3", "1e66d5c99df4784d", "be2a271b46adee43", "b86ceb362a5f777e", "1cbd6a27efc0860b", "1505d812f73592d2", "243e9e1c598f49c8", "47829602ae4b4a36"];
    expect(new Set([...marks, ...pinned]).size).toBe(22);
    for (const type of SEVEN) expect(() => KINDS[type]!.closing?.({ type: "searchAd", title: "", files: [], fields: {} })).not.toThrow();
  });

  it("a second-group visit is kept without what the screen reader read", () => {
    const step = { index: 0, url: "/", pageTitle: "", screenshot: "", nothingHappened: false, heard: "Page: “Home”.", act: { comment: "c", issue: "", target: "", text: "" } };
    expect(slimVisit({ steps: [step] } as unknown as Visit).steps[0]).not.toHaveProperty("heard");
  });

  it("the analyst writes an email report for its sender, and a website report for its owner", async () => {
    /** The analyst's request for a run of this setup. The answer doesn't matter. */
    const asked = async (setup: Setup) => {
      const seen: Request[] = [], brain: Brain = { send: async (r) => { seen.push(r); throw new Error("recorded"); } };
      await new Analyst(brain, "m", new AbortController().signal).analyse(newRun("r", setup), { name: "N", purpose: "p", audience: "a", features: [] }, { pages: [], checks: [] }).catch(() => {});
      return JSON.stringify(seen[0]);
    };
    const mail = await asked({ ...site, subject: { type: "newsletter", title: "Hi", files: [], fields: {} } });
    expect(mail).toContain("for the newsletter's sender");
    expect(mail).toContain("The person reading this report sent the newsletter");
    expect(mail).not.toMatch(/owner|owns/);
    const web = await asked(site);
    expect(web).toContain("for the site's owner");
    expect(web).toContain("The reader owns the site");
    const paged = await asked({ ...site, subject: pageSubject });
    expect(paged).toContain("for the page's owner");
    expect(paged).toContain("The person reading this report owns the page");
  });
});
