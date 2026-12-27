// Which pictures stay once a work's files are deleted: the ones its report shows, in any of its forms.
import { describe, expect, test } from "vitest";
import { film, novel } from "../test/reading-reports.ts";
import { short, song } from "../test/media-reports.ts";
import * as E from "./index.ts";

/** Every picture that any form of the report asks for. */
function asked(run: E.Run): Set<string> {
  const names = new Set<string>(), picture = (name: string) => { names.add(name); return "#"; };
  for (const pdf of [false, true]) E.reportHtml(run, { picture, pdf });
  E.overview(run, undefined, picture);
  E.slidesHtml(run, { picture });
  names.delete("");
  return names;
}

describe("the pictures a report shows", () => {
  const { run } = short(), withFirst: E.Run = { ...run, visits: run.visits.map((v, n) => ({ ...v, steps: [{ ...v.steps[0]!, part: 0, url: "part:0", screenshot: `first-${(n % 2) + 1}.jpg` }, ...v.steps] })) };
  test("are all there in every form of it", () => {
    for (const r of [run, withFirst, film().run]) {
      const kept = E.shownPictures(r);
      expect(asked(r).size).toBeGreaterThan(0);
      for (const name of asked(r)) expect(kept).toContain(name);
      expect(new Set(kept).size).toBe(kept.length);
    }
    expect(E.shownPictures(withFirst)).toEqual(expect.arrayContaining(["first-1.jpg", "first-2.jpg"]));
  });
  test("are not the others: a still between those of two parts, or a first look nobody got", () => {
    const kept = E.shownPictures(withFirst);
    for (const name of ["still-4.jpg", "still-7.jpg", "first-3.jpg", "cover.jpg", ""]) expect(kept).not.toContain(name);
  });
  test("are those people saw, also where somebody didn’t finish or there is no report", () => {
    const [v, ...others] = run.visits, stopped = { ...run, analysis: undefined, visits: [{ ...v!, interview: undefined, steps: v!.steps.map((s) => ({ ...s, screenshot: "still-7.jpg" })) }, ...others] };
    expect(E.shownPictures(stopped)).toContain("still-7.jpg");
    expect(E.shownPictures({ ...stopped, visits: [] , work: undefined })).toEqual([]);
  });
  test("are only the first looks people got, for a song or a book", () => { for (const r of [novel().run, song().run]) expect(E.shownPictures(r)).toEqual(["first-1.jpg"]); });
});
