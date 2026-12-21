import { describe, expect, it } from "vitest";
import { KINDS, kindOf } from "./index.ts";
import { opening, promptsMark } from "../prompts.ts";
import { Analyst } from "../analyst.ts";
import type { Brain, Request } from "../claude.ts";
import { ids, newRun, text, title, type Setup, type Subject } from "../types.ts";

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
    expect(k.study).toBe(text.study);
    for (const mode of ["blind", "motivation", "task"] as const) {
      const s = { ...site, mode };
      expect(k.opening(s, "a reason")).toBe(opening(s, "a reason"));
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

  it("website prompts are unchanged", () => {
    expect(promptsMark()).toBe("1b556a5b8b6d6533");
  });
  it("page prompts are unchanged", () => {
    expect(promptsMark({ ...site, subject: pageSubject })).toBe("7136afd0365bde2c");
  });
  it("email prompts are unchanged", () => {
    const mail = (type: "newsletter" | "coldEmail") => promptsMark({ ...site, subject: { type, title: "Hi", files: [], fields: {} } });
    expect(mail("newsletter")).toBe("97b5ef5a602ee94a");
    expect(mail("coldEmail")).toBe("ac038b97024b3893");
  });
  it("a website setup has the website mark, and a page setup a mark of its own words", () => {
    const paged = { ...site, subject: pageSubject }, page = KINDS.page!, mark = promptsMark(paged);
    expect(promptsMark(site)).toBe("1b556a5b8b6d6533");
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(mark).not.toBe("1b556a5b8b6d6533");
    const study = page.study, act = page.act;
    try {
      page.study = `${study} `;
      expect(promptsMark(paged)).not.toBe(mark);
      page.study = study;
      page.act = { ...act, description: `${act.description} ` };
      expect(promptsMark(paged)).not.toBe(mark);
    } finally { page.study = study; page.act = act; }
    expect(promptsMark(paged)).toBe(mark);
    expect(promptsMark(site)).toBe("1b556a5b8b6d6533");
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
    expect(KINDS.newsletter!.opening({ ...s, mode: "motivation" }, "You signed up last spring")).toBe("Your situation: You signed up last spring\n\nThis is your email inbox as you find it today. Go through it the way you normally would: open what you'd open and skip the rest.");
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
    expect(new Set([...marks, "1b556a5b8b6d6533", "7136afd0365bde2c"]).size).toBe(4);
    expect(promptsMark()).toBe("1b556a5b8b6d6533");
    expect(promptsMark({ ...site, subject: pageSubject })).toBe("7136afd0365bde2c");
  });

  it("email checks have their own areas, after the website's", () => {
    expect(title("check", "sending")).toBe("Sending and authentication");
    expect(title("check", "content")).toBe("Subject and content");
    expect(title("check", "rules")).toBe("Unsubscribe and sender");
    expect(ids("check").slice(0, 8)).toEqual(["speed", "accessibility", "forms", "links", "mobile", "search", "privacy", "security"]);
    expect(ids("check").slice(8, 11)).toEqual(["sending", "content", "rules"]);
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
    for (const other of [KINDS.website!, KINDS.page!, KINDS.newsletter!, KINDS.coldEmail!]) expect([other.serp, other.rotates, other.arrives]).toEqual([undefined, undefined, undefined]);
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
    for (const other of [KINDS.website!, KINDS.page!, KINDS.newsletter!, KINDS.coldEmail!]) expect([other.closing, other.place]).toEqual([undefined, undefined]);
  });

  it("whoever writes the reasons knows the search, and isn't to mention an ad", () => {
    expect(KINDS.searchAd!.arrives!(ad)).toBe("Every one of them has just typed this into a search engine: “emergency plumber”. Give each a reason in their own life to search for it today. Don't mention an ad or an advertiser.");
  });

  it("a search ad marks its own words, and the others keep theirs", () => {
    const mark = promptsMark({ ...site, subject: ad });
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(["1b556a5b8b6d6533", "7136afd0365bde2c", "97b5ef5a602ee94a", "ac038b97024b3893"]).not.toContain(mark);
  });

  it("ad checks have their own areas, after the email's", () => {
    expect(ids("check").slice(0, 11)).toEqual(["speed", "accessibility", "forms", "links", "mobile", "search", "privacy", "security", "sending", "content", "rules"]);
    expect(ids("check").slice(11)).toEqual(["copy", "policy", "landing"]);
    expect(title("check", "copy")).toBe("Headlines and descriptions");
    expect(title("check", "policy")).toBe("Policy and style");
    expect(title("check", "landing")).toBe("Landing page");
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
