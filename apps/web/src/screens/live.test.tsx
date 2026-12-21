// The live test screen says what is happening in the words of the thing under test. A website's words are the ones it always had.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn, type Run, type SubjectType, type Visit } from "@climbos/engine";
import { did, LiveDetail, liveWords } from "./live";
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
];

describe("the live test screen", () => {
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
    for (const [type, where] of [["website", "Arriving at the website."], ["page", "Opening the page."], ["newsletter", "Opening the inbox."], ["searchAd", "Opening the results page."]] as const)
      expect(screen(type, [{ ...waiting, status: { browsing: {} } } as Visit])).toContain(where);
  });

  test("leaving is said of the thing under test", () => {
    const leave = { action: "leave" } as Parameters<typeof did>[0];
    expect(did(leave)).toBe("Left the website");
    expect((["searchAd", "newsletter", "page"] as const).map((t) => did(leave, liveWords(run(t).setup).left))).toEqual(["Left the results page", "Left the inbox", "Left the page"]);
  });
});
