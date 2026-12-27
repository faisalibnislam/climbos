// The line of who is still there, for works read, watched or heard part by part.
import { describe, expect, test } from "vitest";
import { ads, article, film, finished, novel, sized } from "../test/reading-reports.ts";
import { short, song } from "../test/media-reports.ts";
import { mediaMaterial } from "./media.ts";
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
    expect(E.endTitle({ ...run, visits }, visits[7]!)).toBe("Had read enough");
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
  test("whoever was cut off when the test was finished early didn’t go on, and is said to have been at it still", () => {
    const at = (reason: E.Leave, only = ["V01", "V03", "V05", "V10"]) => text(E.stayingFigure({ ...run, visits: run.visits.filter((v) => only.includes(v.id)).map((v) => (v.id === "V01" ? v : { ...v, leaveReason: reason, steps: v.steps.slice(0, v.id === "V05" ? 6 : v.steps.findIndex((s) => s.part === 4) + 1) })) }));
    expect(at("cut_short")).toContain("1 reader stopped here, 1 went on, 2 were still reading");
    expect(at("time_up", ["V01", "V03"])).toContain("1 reader stopped here, 1 was still reading");
    expect(at("cut_short", ["V01", "V03"])).not.toContain("went on");
    // With nobody cut off it says what it always said.
    expect(said).toContain("2 readers stopped here, 6 went on");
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

describe("how much they wanted to go on", () => {
  const after = { purpose: "A book.", best: "The start", worst: "The middle", would_return: 3 }, PARTS = 40;
  const leaver = (who: number, wants = [1]) => ({ who, ends: "bored" as const, feels: "b".repeat(wants.length), wants, says: {}, after }), stayer = (who: number, want: number) => ({ who, ends: "seen_enough" as const, feels: "i".repeat(PARTS), wants: Array<number>(PARTS).fill(want), says: {}, after });
  const made = (id: string, ways: Parameters<typeof finished>[1]["ways"]) => finished(id, { title: "Salt Road", type: "story", fields: { form: "novel" }, parts: Array.from({ length: PARTS }, (_, i) => ({ title: `Chapter ${i + 1}`, text: `Text number ${i + 1} stands here.` })), site: { name: "Salt Road", purpose: "b", audience: "c", features: [] }, ways,
    analysis: { headline: "h", summary: "s", understood: [], features: [], findings: [], strengths: [], groupNotes: [], earlier: [], checkWithPeople: [] } }).run;
  // Nine of ten put the first down at once. Everyone finishes the second, and likes it well enough.
  const lost = made("lost", [...Array.from({ length: 9 }, (_, i) => leaver(i)), stayer(9, 5)]), kept = made("kept", Array.from({ length: 10 }, (_, i) => stayer(i, 3)));
  const holding = (r: E.Run) => Math.round(E.scorecard(r)!.scores.find((s) => s.id === "staying")!.value);
  test("everyone counts once, however far they got, so losing people early never looks better", () => {
    expect(E.wishToGoOn(lost.visits)).toBeCloseTo((9 * 1 + 5) / 10);
    expect(E.wishToGoOn(kept.visits)).toBe(3);
    // Someone who stopped halfway counts as much as someone who stopped at once.
    expect(E.wishToGoOn(made("both", [leaver(0), leaver(1, [4, 4, 4, 2])]).visits)).toBeCloseTo((1 + 3.5) / 2);
    expect(E.wishToGoOn([])).toBe(0);
  });
  test("the glance, the grade and the comparison of versions all use that", () => {
    expect(text(E.figures(lost))).toContain("wanted to go on, on average 1.4 of 5");
    expect(text(E.figures(kept))).toContain("wanted to go on, on average 3.0 of 5");
    expect([holding(lost), holding(kept)]).toEqual([23, 88]);
    const versus = text(E.stayingVersus([lost, kept], ["Version A", "Version B"]));
    expect(versus).toMatch(/Version A 1 of 10 got to the end, wanted to go on 1\.4 of 5/);
    expect(versus).toMatch(/Version B 10 of 10 got to the end, wanted to go on 3\.0 of 5/);
  });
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

describe("a film and a song", () => {
  const { run: film, material } = short(), { run: tune } = song(), picture = (name: string) => `/pictures/${name}`, drawn = E.stayingFigure(film, undefined, false, false, picture), heard = E.stayingFigure(tune, undefined, false, false, picture), bare = (html: string) => html.replace(/<style>.*?<\/style>/gs, "");
  test("a report keeps one still and the loudness of each part, never what was said in it", () => {
    expect(film.work!.unit).toBe("seconds");
    expect(film.work!.parts.map((p) => p.still)).toEqual(["still-1.jpg", "still-2.jpg", "still-3.jpg", "still-5.jpg", "still-6.jpg", "still-8.jpg"]);
    for (const p of film.work!.parts) expect(p.loud).toBeGreaterThan(0.3);
    expect(film.work!.parts[3]!.loud!).toBeLessThan(film.work!.parts[0]!.loud!);
    expect(JSON.stringify(film.work)).not.toContain("onions");
    // The stored work can be read again, with its loudness.
    expect(E.readMaterial(JSON.parse(JSON.stringify(material))).pieces.map((p) => p.loud)).toEqual(material.pieces.map((p) => p.loud));
    // A film without sound has none, and neither has a link, which nobody measured.
    expect(mediaMaterial([{ from: 0, to: 8, said: "", seen: "A cat.", heard: "", energy: 1, change: "" }], { seconds: 8, measured: { loudness: Array(8).fill(0), quiet: [], bpm: null }, stills: [] }).pieces.every((p) => p.loud === undefined)).toBe(true);
    expect(mediaMaterial([{ from: 0, to: 8, said: "", seen: "A cat.", heard: "", energy: 1, change: "" }], { seconds: 8, stills: [] }).pieces.every((p) => p.loud === undefined)).toBe(true);
  });
  test("the line runs along the time, with a still under each part", () => {
    expect(bare(drawn).match(/<img[^>]+src="[^"]+"/g)!.map((x) => /src="([^"]+)"/.exec(x)![1])).toEqual(film.work!.parts.map((p) => `/pictures/${p.still}`));
    // Times and not the numbers of parts, each where its part begins, and the end.
    const axis = [.../<div class="rf-under[^>]*>(.*?)<\/div>/s.exec(bare(drawn))![1]!.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(axis).toEqual(["0:00", "0:03", "0:08", "0:18", "0:28", "0:38", "0:42"]);
    expect(text(drawn)).toContain("The first seconds are drawn wider");
    // A song has nothing to show, and a page that can't show pictures leaves no hole.
    expect(bare(heard)).not.toContain("<img");
    expect(bare(E.stayingFigure(film))).not.toContain("rf-stills");
    expect(bare(E.stayingFigure(film, undefined, false, false, () => undefined))).not.toContain("rf-stills");
  });
  test("loudness is a quiet band beside how much they wanted to go on, and says that it was measured", () => {
    for (const html of [drawn, heard]) { expect(text(html)).toContain("Loudness, measured"); expect(/<polygon class=rf-loud points="([^"]+)"/.exec(html)![1]!.split(" ")).toHaveLength(2 * (html === drawn ? 6 : 10) + 2); }
    expect(text(heard)).toMatch(/Loudness, measured: \d of 5/);
    const { run: book } = novel();
    expect(E.stayingFigure(book)).not.toMatch(/<polygon class=rf-loud|Loudness/);
  });
  test("ten parts have no more times under them than fit", () => {
    const axis = [.../<div class="rf-under[^>]*>(.*?)<\/div>/s.exec(bare(heard))![1]!.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(axis[0]).toBe("0:00"); expect(axis.at(-1)).toBe("4:00"); expect(axis.length).toBeLessThanOrEqual(10);
  });
  test("the report says once that nobody heard it", () => {
    for (const r of [film, tune]) for (const html of [E.reportHtml(r, { picture }), E.overview(r, undefined, picture)]) expect(text(html).split("They didn’t hear it").length).toBe(2);
  });
  test("a report’s pictures are the stills its line shows, so a shared link may serve them", () => {
    const names = new Set<string>();
    E.reportHtml(film, { parts: ["overview"], picture: (name) => { names.add(name); return "#"; } });
    for (const p of film.work!.parts) expect(names).toContain(p.still);
  });
  test("a paper copy and slides draw it too, escaped", () => {
    const evil = { ...film, work: { ...film.work!, parts: film.work!.parts.map((p) => ({ ...p, title: "<script>x", still: "\"><script>.jpg" })) } };
    for (const html of [E.stayingFigure(evil, undefined, false, false, picture), E.stayingFigure(evil, undefined, true, false, picture), E.stayingFigure(evil, undefined, true, true, picture)]) expect(bare(html)).not.toMatch(/<script/);
  });
});

test("a report knows when the words of a song were refused, and says nothing of it otherwise", () => {
  const song = { v: 1 as const, unit: "seconds" as const, length: 3, pieces: [{ title: "0:00 to 0:03", from: 0, to: 3, text: "", heard: "A guitar" }] };
  expect(E.workOf({ ...song, wordless: true }).wordless).toBe(true); expect(E.workOf(song)).not.toHaveProperty("wordless");
});
test("whoever couldn't take part is counted and explained, once, without a company's name", () => {
  for (const made of [short().run, song().run]) {
    const all = made.visits.length, lose = (...why: string[]): E.Run => ({ ...made, visits: made.visits.map((v, i) => (why[i] ? { ...v, status: { failed: { _0: why[i]! } }, interview: undefined } : v)) as E.Run["visits"] }), plain = (html: string) => text(html).replaceAll("&#39;", "’");
    const who = E.kindOf(made.setup).readers, one = `1 of the ${all} ${who} chosen couldn’t take part and isn’t counted: the AI that plays them declined to answer, which can happen with some subjects.`, run = lose(E.declined().message);
    for (const html of [E.reportHtml(run), E.reportHtml(run, { pdf: true }), E.overview(run), E.slidesHtml(run)]) expect([who, plain(html).split(one).length - 1]).toEqual([who, 1]);
    // Under a team's own name nobody else is named, neither climbOS nor whose AI it is.
    expect(plain(E.reportHtml(run, { brand: { company: "Acme", color: "#224466", website: "", footer: "" } }))).not.toMatch(/climbOS|Claude|Anthropic/);
    expect(E.missingSaid(lose(E.declined().message, "Claude’s answer couldn’t be read.", E.declined().message))).toBe(`3 of the ${all} ${who} chosen couldn’t take part and aren’t counted: the AI that plays them declined to answer, which can happen with some subjects (2), or an answer of theirs never came or couldn’t be read (1).`);
    expect(E.missingSaid(lose("The page didn’t open."))).toContain("isn’t counted: something went wrong while they were at it.");
    expect(E.missingSaid(made)).toBeNull(); expect(plain(E.reportHtml(made))).not.toContain("couldn’t take part");
  }
});
test("a film without sound is said to have none, and nobody is said not to have heard it", () => {
  const { run } = short(), silent = { ...run, work: E.workOf({ v: 1, unit: "seconds", length: 3, soundless: true, pieces: [{ title: "0:00 to 0:03", from: 0, to: 3, text: "Waves" }] }) }, plain = (html: string) => text(html).replaceAll("&#39;", "’");
  expect(silent.work.soundless).toBe(true);
  for (const html of [E.reportHtml(silent), E.overview(silent), E.slidesHtml(silent)]) expect(plain(html)).not.toMatch(/didn’t hear it|description of the sound/);
  expect(plain(E.overview(silent))).toContain("has no sound. Viewers read what is on the screen. Of the picture they got stills.");
  expect(plain(E.overview(run))).toContain("They didn’t hear it.");
});
test("a film whose words were refused says so once in the report and in the overview", () => {
  const { run } = film(), refused = { ...run, work: { ...run.work!, wordless: true as const } }, LINE = "Not all that is said in it could be written out. There visitors read what it is about.", plain = (html: string) => text(html).replaceAll("&#39;", "’"), count = (html: string) => plain(html).split(LINE).length - 1;
  expect([count(E.reportHtml(refused)), count(E.overview(refused)), count(E.reportHtml(run)), count(E.overview(run))]).toEqual([1, 1, 0, 0]);
  expect(E.reportWords({ ...song().run, work: { ...song().run.work!, wordless: true } }).caveat).toContain("Not all of its lyrics could be written out.");
});
