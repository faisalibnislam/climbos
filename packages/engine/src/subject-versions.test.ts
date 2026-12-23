// Fix and test again: an email's original subject line beside one or two new ones, read by the same people.
// A website comparison keeps every word it had.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, sideNames, versus, versusFigures, versusHtml, versusMany, versusManyFigures, type Run, type Step, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const done = completed(base);
const host = "https://scene.climbos.invalid";
const step = (path: string, stopped?: string): Step => ({ ...done[0]!.steps[0]!, url: host + path, ...(stopped ? { stoppedAt: stopped } : {}) });
/** Each finished person opens it or not; a reply ends at its Send. */
const side = (title: string, opens: (boolean | "reply")[], failed = -1): Run => ({
  ...base, setup: { ...base.setup, subject: { type: "newsletter", title, files: [], fields: {} } },
  visits: done.slice(0, opens.length).map((v, i): Visit => {
    const o = opens[i], steps = o === "reply" ? [step("/"), step("/email"), step("/email/reply", "Send")] : o ? [step("/"), step("/email")] : [step("/")];
    return i === failed ? { ...v, steps, status: { failed: { _0: "x" } }, interview: undefined } : { ...v, steps };
  }),
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("names", () => {
  test("three newsletter versions are the original and two options; a website's versions keep their names", () => {
    const [a, b, c] = [side("Newsletter #12", [true]), side("Spring jackets are in", [true]), side("Boots you asked for", [true])];
    expect(sideNames(a, b, "versions", [c])).toEqual(["Original", "Option A", "Option B"]);
    expect(sideNames(a, b, "versions")).toEqual(["Original", "Option A"]);
    const other = { ...base, setup: { ...base.setup, url: "https://other.example.com" } };
    expect(sideNames(base, other, "versions")).toEqual(["Version A", "Version B"]);
    expect(sideNames(base, other, "competitor")).toEqual(["tidypots.example", "other.example.com"]);
  });
});

describe("counts", () => {
  test("an email's last count is replies sent, not final buttons", () => {
    const a = side("Newsletter #12", ["reply", true, false]), b = side("Spring jackets are in", [true, true, true]);
    expect(versus(a, b)!.counts.at(-1)).toEqual({ title: "Pressed Send on a reply", a: 1, b: 0 });
    expect(versusMany([a, b, b])!.counts.at(-1)).toEqual({ title: "Pressed Send on a reply", values: [1, 0, 0] });
    expect(versus(a, b)!.counts[2]!.title).toBe("Would open the next one");
  });
  test("a website keeps its words", () => {
    expect(versus(base, base)!.counts.map((c) => c.title)).toEqual(["Understood what it is for", "Left because something was hard", "Would come back", "Pressed a final button"]);
  });
});

describe("the comparison of three subject lines", () => {
  const runs = [side("Newsletter #12", [true, false, "reply"]), side("Spring jackets are in", [true, true, true], 1), side("Boots you asked for", [false, false, true])];
  const html = versusManyFigures(runs, undefined, "versions"), said = text(html);
  test("puts what readers did in the inbox first, with a mark under each side a person opened", () => {
    expect(html.indexOf("What readers did in the inbox")).toBeGreaterThan(html.indexOf("</header>"));
    expect(html.indexOf("What readers did in the inbox")).toBeLessThan(html.indexOf("Grades side by side"));
    expect(said).toMatch(/Opened 2 of 2 2 of 2 1 of 2/);
    expect(said).toMatch(/Replied 1 of 2 0 of 2 0 of 2/);
    expect(said).toMatch(/Reported spam 0 of 2/);
    const inbox = html.slice(html.indexOf("What readers did in the inbox"), html.indexOf("Grades side by side"));
    // Robert didn't finish Option A, so he is left out. Maya opened the original and Option A; Priya opened every side.
    expect(inbox.match(/rf-mark/g)?.length).toBe(5);
    expect(text(inbox)).toContain("Only people who finished every side are compared.");
    expect(text(inbox)).toContain("They don’t predict open, click or reply rates.");
  });
  test("names the sides Original, Option A and Option B, each with its subject line", () => {
    expect(said).toMatch(/Original Newsletter #12/);
    expect(said).toMatch(/Option A Spring jackets are in/);
    expect(said).toMatch(/Option B Boots you asked for/);
    expect(said).not.toMatch(/website|yours|sell/i);
    expect(said).toContain("Pressed Send on a reply");
    expect(said).toContain("What readers did ");
    expect(said).not.toContain("visitor");
  });
  test("two sides say the same, and say nobody was left out when everyone finished", () => {
    const two = versusFigures(runs[0]!, runs[2]!, "versions"), t = text(two);
    expect(t).toMatch(/Original Newsletter #12/);
    expect(t).toMatch(/Option A Boots you asked for/);
    expect(t).toContain("What readers did in the inbox");
    expect(t).not.toContain("Only people who finished every side are compared.");
    expect(t).not.toMatch(/website|buy from/i);
  });
  test("the file of its own names the sides too", () => {
    expect(versusHtml(runs[0]!, runs[1]!, "versions", { more: [runs[2]!] })).toContain("Option B");
  });
});

describe("a website comparison is unchanged", () => {
  const other = { ...base, setup: { ...base.setup, url: "https://other.example.com" } };
  test("byte for byte", () => {
    expect(sha(versusFigures(base, other, "versions"))).toBe("605a4548c890a9524dcf2d36b1ddd73b2b9080ec523cb377fcac7eb31fb0f853");
    expect(sha(versusFigures(base, other, "competitor"))).toBe("84572c39d58aab03168a9d7ac0b46101f3911e8daf7e41f800dc4c55d71ef8d3");
    expect(sha(versusManyFigures([base, other, base]))).toBe("ac49e069e4ace1a607677dbf6022e63085fe058e8f57c845208b580f8b680cf1");
    expect(sha(versusHtml(base, other, "versions").replace(/© \d+/, ""))).toBe("00579b1a22c5cc063d46f969213678fe0ac0f73d877e906972b65a95f0a73c3d");
    expect(sha(versusHtml(base, other, "competitor", { more: [base] }).replace(/© \d+/, ""))).toBe("85315215c6bbf81b35c82dc6baba66565a8bdf19dc9858e9ee47c78498a7101b");
  });
});

describe("a page comparison is unchanged, and an email's changes only in its verdict", () => {
  const page = (title: string): Run => ({ ...base, setup: { ...base.setup, subject: { type: "page", title, files: [], fields: {} } } });
  test("a page, byte for byte", () => {
    expect(sha(versusFigures(page("A"), page("B"), "versions"))).toBe("46f860f3c5d5ac3406a2dd75e87e81082004ab82c90a011ec5d29ae4b92f6f32");
    expect(sha(versusManyFigures([page("A"), page("B"), page("C")], undefined, "versions"))).toBe("335e56b3e8db9e4103e45ea604ed20dc2633535d213d5c4ba22b2b43ab946bd5");
  });
  /** Everything but the headline and the sentence under it. */
  const rest = (html: string) => { const cut = html.replace(/<h1>.*?<\/h1><p class=rf-lead>.*?<\/p>/, ""); expect(cut).not.toBe(html); return cut; };
  test("an email, but for its headline and the sentence under it", () => {
    const [a, b, c] = [side("Newsletter #12", [true, false, "reply"]), side("Spring jackets are in", [true, true, true]), side("Boots you asked for", [false, false, true])];
    expect(sha(rest(versusFigures(a, b, "versions")))).toBe("466ee1cb29fb91f2e12ea8c0c9e230e3cdad6c82308e2ba49c9b82c7a5b611c0");
    expect(sha(rest(versusManyFigures([a, b, c], undefined, "versions")))).toBe("83b8243400b60960e533c49a2e2ea5dd2f477f49b630a048ab717a3a632fb2ab");
  });
});

describe("other comparisons", () => {
  const other = { ...base, setup: { ...base.setup, url: "https://other.example.com" } };
  test("a website's versions past two go on with letters", () => {
    expect(sideNames(base, other, "versions", [base, other])).toEqual(["Version A", "Version B", "Version C", "Version D"]);
  });
  test("a page comparison speaks of readers, never visitors", () => {
    const page = (title: string): Run => ({ ...base, setup: { ...base.setup, subject: { type: "page", title, files: [], fields: {} } } });
    const two = text(versusFigures(page("Spring flyer"), page("Summer flyer"), "versions")), many = text(versusManyFigures([page("A"), page("B"), page("C")], undefined, "versions"));
    expect(two).toContain("Reader by reader");
    expect(two).toContain("The same readers tried both versions.");
    expect(many).toContain("The same readers tried every version.");
    expect(two).not.toMatch(/visitor/i);
    expect(many).not.toMatch(/visitor/i);
  });
});
