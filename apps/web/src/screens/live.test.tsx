// The live test screen says what is happening in the words of the thing under test. A website's words are the ones it always had.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn, reportWords, type Run, type SubjectType, type Visit } from "@climbos/engine";
import { did, LiveDetail, liveWords, stageOf, unfinishedText } from "./live";
import type { Stored } from "./test";

const run = (type: SubjectType, visits: Visit[] = []) => ({ setup: type === "website" ? {} : { subject: { type, title: "x", files: [], fields: {} } }, visits }) as unknown as Run;
const screen = (type: SubjectType, visits?: Visit[]) => renderToStaticMarkup(<LiveDetail run={run(type, visits)} info={{ uuid: "u", date: 0 } as Stored} />);
const waiting = { id: "v1", persona: builtIn[0]!.people[0]!, device: "phone", situation: "", status: { waiting: {} }, steps: [], leaveReason: "satisfied", patienceLeft: 1 } as unknown as Visit;

const WORDS: [SubjectType, string[]][] = [
  ["website", ["Reading the website", "Reasons to visit", "Visiting", "Pages seen", "Browsing now"]],
  ["page", ["Reading the page", "Reasons to read", "Reading", "Screens seen", "Reading now"]],
  ["newsletter", ["Reading the email", "Reasons to read", "In the inbox", "Screens seen", "In the inbox now"]],
  ["coldEmail", ["Reading the email", "Reasons to read", "In the inbox", "Screens seen", "In the inbox now"]],
  ["searchAd", ["Checking the ad", "Reasons to search", "Searching", "Pages seen", "Searching now"]],
  ["socialAd", ["Checking the ad", "Reasons to scroll", "In the feed", "Screens seen", "In the feed now"]],
  ["socialPost", ["Checking the post", "Reasons to scroll", "In the feed", "Screens seen", "In the feed now"]],
  ["banner", ["Checking the banners", "Reasons to read", "On the article", "Pages seen", "Reading now"]],
  ["profile", ["Checking the profile", "Reasons to look", "On the profile", "Pages seen", "On the profile now"]],
  ["prototype", ["Checking the prototype", "Reasons to try it", "Trying it", "Screens seen", "Trying it now"]],
];

describe("the live test screen", () => {
  test("shows the second group on its own while it visits, and counts only the first", () => {
    const ended = { ...waiting, status: { finished: {} }, interview: {} } as unknown as Visit, now = { ...waiting, id: "C01", persona: builtIn[0]!.people[1]!, status: { browsing: {} } } as unknown as Visit;
    const at = (second: Visit[]) => renderToStaticMarkup(<LiveDetail run={{ ...run("website", [ended]), site: { name: "Shop" }, confirm: { visits: second, findings: [] } } as unknown as Run} info={{ uuid: "u", date: 0 } as Stored} />);
    const out = at([now]), step = (html: string) => /aria-current="step".*?<span>([^<]+)<\/span>/.exec(html)?.[1];
    expect(out).toContain("Second group"); expect(out).toContain("0 of 1 done"); expect(out).toContain("1 of 1 done");
    expect(step(out)).toBe("Visiting"); expect(out).not.toContain("minutes left");
    expect(step(at([{ ...now, status: { finished: {} }, interview: {} } as unknown as Visit]))).toBe("Writing the report");
    expect(at([])).not.toContain("Second group");
  });

  test.each(WORDS)("%s: its steps and counters", (type, words) => {
    const out = screen(type);
    for (const w of [...words, "Answering questions", "Writing the report", "Clicks and typing", "Left over a problem", "Done"]) expect(out).toContain(`>${w}<`);
  });

  test("labels wrap instead of being cut off", () => {
    const out = screen("searchAd");
    for (const label of ["Clicks and typing", "Left over a problem"]) expect(out.match(new RegExp(`<dt class="([^"]*)">${label}<`))![1]).not.toContain("truncate");
    expect(out.match(/<span class="([^"]*)"><span>Reasons to search</)![1]).not.toContain("truncate");
  });

  test("someone not there yet arrives at the right place", () => {
    for (const [type, where] of [["website", "Arriving at the website."], ["page", "Opening the page."], ["newsletter", "Opening the inbox."], ["searchAd", "Opening the results page."], ["socialPost", "Opening the feed."], ["banner", "Opening the article."], ["profile", "Opening the profile."], ["prototype", "Opening the prototype."]] as const)
      expect(screen(type, [{ ...waiting, status: { browsing: {} } } as Visit])).toContain(where);
  });

  test("the header puts the runner's website words into the type's own, and leaves other texts alone", () => {
    const said = (type: SubjectType) => ["Reading the site", "Visitors are browsing", "Writing the report", "Opening the inbox"].map((s) => stageOf(run(type).setup, s));
    expect(said("searchAd")).toEqual(["Checking the ad", "Searchers are searching", "Writing the report", "Opening the inbox"]);
    expect(said("newsletter")).toEqual(["Reading the email", "Readers are reading", "Writing the report", "Opening the inbox"]);
    expect((["socialAd", "banner", "profile", "prototype"] as const).map((t) => said(t)[1])).toEqual(["Viewers are scrolling", "Readers are reading", "Visitors are looking around", "Visitors are trying it"]);
    expect(said("website")).toEqual(["Reading the site", "Visitors are browsing", "Writing the report", "Opening the inbox"]);
  });

  test("a test that didn't finish counts its own people", () => {
    expect(unfinishedText(run("searchAd", [waiting]), 0)).toBe("It was stopped before any searcher finished.");
    expect(unfinishedText(run("coldEmail", [waiting, waiting]), 1)).toBe("It was stopped before the report was written. 1 of 2 readers finished.");
    expect(unfinishedText(run("website", [waiting, waiting]), 1)).toBe("It was stopped before the report was written. 1 of 2 visitors finished.");
  });

  test("leaving is said of the thing under test", () => {
    for (const t of ["socialAd", "socialPost", "banner", "profile", "prototype"] as const) expect(liveWords(run(t).setup).left).toBe(reportWords(run(t)).left);
    const leave = { action: "leave" } as Parameters<typeof did>[0];
    expect(did(leave)).toBe("Left the website");
    expect((["searchAd", "newsletter", "page"] as const).map((t) => did(leave, liveWords(run(t).setup).left))).toEqual(["Left the results page", "Left the inbox", "Left the page"]);
  });
});
