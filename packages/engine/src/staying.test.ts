// The line of who is still there, for works read, watched or heard part by part.
import { describe, expect, test } from "vitest";
import { ads, article, film, novel, sized } from "../test/reading-reports.ts";
import * as E from "./index.ts";

const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
const { run } = novel();

describe("who is still there", () => {
  test("each part counts who reached it and names who stopped at it, and nobody comes back", () => {
    const line = E.staying(run);
    expect(line.map((s) => s.here)).toEqual([10, 10, 9, 8, 6, 5, 5, 5, 5, 4, 4, 4]);
    expect(line.flatMap((s) => s.left.map((id) => `${s.part}:${id}`))).toEqual(["2:V02", "3:V04", "4:V01", "4:V10", "5:V08", "9:V07"].sort((a, b) => Number(a.split(":")[0]) - Number(b.split(":")[0])));
    expect(line[3]).toMatchObject({ part: 4, title: "Chapter 3: What the Salt Is For" });
    // The reasons are the visits' own.
    expect(line[3]!.left.map((id) => E.endTitle(run, run.visits.find((v) => v.id === id)!))).toEqual(["Bored", "Bored"]);
  });
  test("how much they wanted to go on and how they felt are averages of those who were there, from 1 to 5", () => {
    const [first, , , salt] = E.staying(run);
    expect(first!.want).toBeCloseTo((4 + 3 + 4 + 4 + 4 + 4 + 4 + 3 + 4 + 4) / 10);
    expect(salt!.want).toBeCloseTo((1 + 3 + 4 + 4 + 3 + 2 + 4 + 2) / 8);
    // V01, V03, V05 to V10: bored, neutral, interested, interested, neutral, bored, interested, bored.
    expect(salt!.mood).toBeCloseTo((2 + 3 + 5 + 4 + 3 + 2 + 4 + 2) / 8);
  });
  test("a first look among others is no part", () => {
    expect(E.staying(run)[0]!.part).toBe(1);
    expect(E.staying(run).some((s) => s.title === "First look")).toBe(false);
  });
  test("whoever got to the end didn’t leave, and says so instead of “had seen enough”", () => {
    expect(E.toTheEnd(run).map((v) => v.id)).toEqual(["V03", "V05", "V06", "V09"]);
    expect(E.endTitle(run, run.visits[2]!)).toBe("Got to the end");
    expect(E.endTone(run, run.visits[2]!)).toBe("good");
    // Patience that ends quietly halfway is leaving all the same.
    const visits = run.visits.map((v) => (v.id === "V08" ? { ...v, leaveReason: "seen_enough" as const, patienceLeft: 0 } : v));
    expect(E.staying({ ...run, visits })[4]!.left).toEqual(["V08"]);
    expect(E.endTitle({ ...run, visits }, visits[7]!)).toBe("Had seen enough");
  });
  test("a test that the owner finished early, or that met its own limit, has nobody leaving there", () => {
    for (const reason of ["cut_short", "time_up"] as const) {
      const visits = run.visits.map((v) => (v.id === "V07" ? { ...v, leaveReason: reason } : v)), line = E.staying({ ...run, visits });
      expect(line[8]!.left).toEqual([]);
      expect(line[8]!.here).toBe(5);
      expect(text(E.stayingFigure({ ...run, visits }))).toContain(reason === "cut_short" ? "1 reader was still reading when the test was finished early." : "1 reader was still reading at the study’s limit.");
    }
  });
  test("a part that nobody reached is on the line with nobody, and one that asks something else has no wish", () => {
    const four = { ...run, visits: run.visits.filter((v) => ["V01", "V02", "V04", "V10"].includes(v.id)) }, line = E.staying(four);
    expect(line.length).toBe(12);
    expect(line[4]).toEqual({ part: 5, title: "Chapter 4: Marta Drives", here: 0, left: [], want: 0, mood: 0 });
    const visits = run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => (s.part === 2 ? { ...s, act: { ...s.act, want: undefined } } : s)) }));
    expect(E.staying({ ...run, visits })[1]!.want).toBe(0);
  });
  test("without the list of parts it goes by what people reached, and still knows who got to the end", () => {
    const { work: _, ...bare } = run;
    expect(E.staying(bare).map((s) => s.here)).toEqual([10, 10, 9, 8, 6, 5, 5, 5, 5, 4, 4, 4]);
    expect(E.toTheEnd(bare).length).toBe(4);
  });
  test("a website has no such line, and neither has its picture", () => {
    const site = { ...run, setup: { ...run.setup, subject: undefined } };
    expect(E.staying(site)).toEqual([]);
    expect(E.stayingFigure(site)).toBe("");
  });
  test("two parts, 45 parts, three readers and 50 all add up", () => {
    for (const [parts, readers] of [[2, 3], [2, 50], [45, 3], [45, 50]] as const) {
      const { run: r } = sized(parts, readers), line = E.staying(r), out = line.flatMap((s) => s.left);
      expect(line.length).toBe(parts);
      expect(line[0]!.here).toBe(readers);
      expect(out.length + E.toTheEnd(r).length).toBe(readers);
      expect(new Set(out).size).toBe(out.length);
      line.slice(1).forEach((s, i) => expect(s.here).toBe(line[i]!.here - line[i]!.left.length));
      const html = E.stayingFigure(r);
      expect(html).not.toMatch(/NaN|undefined|Infinity/);
      // A row for every part, for whoever can't see the line.
      expect(html.match(/<tr><th scope=row>/g)!.length).toBe(parts);
    }
  });
});

describe("its picture", () => {
  const html = E.stayingFigure(run), said = text(html);
  test("says in words how many stayed, where most stopped, and what each of them said there", () => {
    expect(said).toContain("4 of 10 readers got to the end.");
    expect(said).toContain("2 stopped at “Chapter 3: What the Salt Is For”, more than anywhere else.");
    expect(said).toContain("Four pages about salt pans and nobody has said a word.");
    expect(said).toContain("Still driving. I’m off.");
  });
  test("escapes what people and works say", () => {
    const evil = { ...run, work: { ...run.work!, parts: run.work!.parts.map((p) => ({ ...p, title: `<img src=x onerror=a>${p.title}` })) }, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, pageTitle: "<script>x", act: { ...s.act, comment: "<b onclick=x>" } })) })) };
    expect(E.stayingFigure(evil)).not.toMatch(/<img|<script|<b onclick/);
  });
  test("on paper nothing can be opened or pointed at", () => {
    const still = E.stayingFigure(run, undefined, true);
    expect(still.replace(/<style>.*?<\/style>/gs, "")).not.toMatch(/<a |<details|rf-tip/);
    expect(text(still)).toContain("4 of 10 readers got to the end.");
  });
  test("one part is told in words, without a line", () => {
    const { run: one } = sized(1, 3);
    expect(E.stayingFigure(one)).not.toContain("<svg");
  });
});

describe("whom it is for", () => {
  test("names who liked it most and least, with their words, and says that taste is no fault", () => {
    const said = text(E.whoFor(run));
    expect(said).toMatch(/Liked it most.*Ingrid Solberg.*Liked it least.*Robert Hayes/);
    expect(said).toContain("7 of 10 would have picked it among others");
    expect(said).toContain("1 reader stopped because it isn’t for them. That is no fault of the novel.");
  });
  test("a group of one or two is never the answer, and groups that differ little are not told apart", () => {
    const few = text(E.whoFor(film().run));
    expect(few).not.toMatch(/Age:|Patience:/);
    const same = { ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, act: { ...s.act, want: 3 } })), interview: { ...v.interview!, would_return: 3 } })) };
    expect(text(E.whoFor(same))).toContain("No group liked it clearly more than another.");
  });
  test("without a first look nothing is said of picking", () => expect(text(E.whoFor(article().run))).not.toContain("picked"));
});

describe("versions", () => {
  const runs = ads().map((a) => a.run), names = ["Version A", "Version B", "Version C"], html = E.stayingVersus(runs, names);
  test("draws each version’s line on one axis and counts the same people", () => {
    expect(text(html)).toContain("Version A 2 of 5");
    expect(text(html)).toContain("Version B 4 of 5");
    expect(text(html)).toContain("Version C 3 of 5");
    expect(html.match(/<polyline/g)!.length).toBe(3);
  });
  test("only people who finished every version count", () => {
    const less = [runs[0]!, { ...runs[1]!, visits: runs[1]!.visits.slice(1) }, runs[2]!];
    expect(text(E.stayingVersus(less, names))).toContain("Version A 2 of 4");
  });
  test("a website’s comparison has none", () => expect(E.stayingVersus(runs.map((r) => ({ ...r, setup: { ...r.setup, subject: undefined } })), names)).toBe(""));
});
