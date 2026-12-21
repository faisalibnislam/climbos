import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, INBOX, INBOX_OTHERS, inboxActs, inboxFigures, inboxSummary, inboxVersus, inboxVersusFigures, personas, prefersDark, type Run, type Step, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const done = completed(base);
const host = "https://scene.climbos.invalid";

const step = (path: string, stopped?: string): Step => ({ ...done[0]!.steps[0]!, url: host + path, ...(stopped ? { stoppedAt: stopped } : {}) });
const visit = (id: string, paths: (string | [string, string])[], from = done[0]!): Visit => ({ ...from, id, steps: paths.map((p) => (typeof p === "string" ? step(p) : step(p[0], p[1]))) });
const mail = (type: "newsletter" | "coldEmail", visits: Visit[]): Run => ({ ...base, setup: { ...base.setup, subject: { type, title: "Spring news", files: [], fields: {} } }, visits });

describe("inboxActs", () => {
  test("staying on the list opens nothing", () => {
    const a = inboxActs(visit("a", ["/", "/"]));
    expect(a).toMatchObject({ opened: false, openedAt: null, drafted: false, replied: false, spam: false, deleted: false, clicks: 0, others: 0 });
  });
  test("a reply that stopped at Send counts as drafted and replied", () => {
    const a = inboxActs(visit("a", ["/", "/email", ["/email/reply", "Send"]]));
    expect(a).toMatchObject({ opened: true, openedAt: 1, drafted: true, replied: true });
  });
  test("a reply page without Send is only drafted; the sent page counts as replied", () => {
    expect(inboxActs(visit("a", ["/email", "/email/reply"]))).toMatchObject({ drafted: true, replied: false });
    expect(inboxActs(visit("a", ["/email/sent"]))).toMatchObject({ opened: true, replied: true });
  });
  test("links count once each, other pages are counted apart", () => {
    expect(inboxActs(visit("a", ["/email/link/2", "/email/link/2", "/email/link/5"])).clicks).toBe(2);
    const o = inboxActs(visit("a", ["/", "/other/3", "/other/3"]));
    expect(o).toMatchObject({ others: 1, opened: false });
  });
  test("query and hash are ignored", () => {
    expect(inboxActs(visit("a", ["/", "/email?x=1#top"]))).toMatchObject({ opened: true, openedAt: 1 });
  });
  test("spam and deleted pages", () => {
    expect(inboxActs(visit("a", ["/email", "/email/spam"]))).toMatchObject({ spam: true, deleted: false });
    expect(inboxActs(visit("a", ["/email/deleted"]))).toMatchObject({ deleted: true, opened: true });
  });
  test("paths are fixed", () => {
    expect(INBOX.reply).toBe("/email/reply");
    expect(INBOX.link).toBe("/email/link/");
    expect(INBOX.unsubscribe).toBe("/email/unsubscribe/");
  });
  test("an unsubscribe link counts as unsubscribed, never as a clicked link", () => {
    const a = inboxActs(visit("a", ["/", "/email", "/email/unsubscribe/3", "/email/unsubscribe/3"]));
    expect(a).toMatchObject({ opened: true, unsubscribed: true, clicks: 0 });
    expect(inboxActs(visit("a", ["/email", "/email/link/1"]))).toMatchObject({ unsubscribed: false, clicks: 1 });
  });
});

describe("inboxSummary", () => {
  test("a website run has none", () => expect(inboxSummary(base)).toBeNull());
  test("counts readers who finished", () => {
    const vs = ["/", "/email", "/", "/email/link/1"].map((p, i) => visit(`V${i}`, ["/", p]));
    const s = inboxSummary(mail("newsletter", vs))!;
    expect(s).toMatchObject({ readers: 4, opened: 2, clicked: 1, replied: 0, spam: 0, deleted: 0, drafted: 0, unsubscribed: 0 });
  });
  test("counts unsubscribes on their own", () => {
    const vs = ["/email/unsubscribe/2", "/email/link/1", "/email"].map((p, i) => visit(`V${i}`, ["/", p]));
    const s = inboxSummary(mail("newsletter", vs))!;
    expect(s).toMatchObject({ readers: 3, opened: 3, clicked: 1, unsubscribed: 1 });
    expect(inboxFigures(mail("newsletter", vs))).toMatch(/<span>Unsubscribed<\/span>.*?<b>1<\/b>/);
    expect(inboxFigures(mail("newsletter", vs))).toMatch(/<span>Clicked a link<\/span>.*?<b>1<\/b>/);
  });
});

describe("prefersDark", () => {
  test("is stable and covers about a third of everyday people", () => {
    const n = personas.filter((p) => prefersDark(p)).length;
    expect(personas.map(prefersDark)).toEqual(personas.map(prefersDark));
    expect(personas.length).toBe(50);
    expect(n / personas.length).toBeGreaterThanOrEqual(0.25);
    expect(n / personas.length).toBeLessThanOrEqual(0.42);
  });
  test("depends on the id only", () => {
    const p = personas[0]!;
    expect(prefersDark({ ...p, age: 99, name: "Other" })).toBe(prefersDark(p));
  });
});

describe("inboxVersus", () => {
  const people = done.slice(0, 3);
  const side = (opens: boolean[], failed = -1) => mail("newsletter", people.map((v, i) => {
    const r = visit(`V${i}`, opens[i] ? ["/", "/email"] : ["/"], v);
    return i === failed ? { ...r, status: { failed: { _0: "x" } }, interview: undefined } : r;
  }));
  test("leaves out people who didn't finish every side", () => {
    const v = inboxVersus([side([true, false, true]), side([true, true, false], 1), side([false, false, true])])!;
    expect(v.dropped).toBe(1);
    expect(v.people.length).toBe(2);
    expect(v.sides.map((s) => s.opened)).toEqual([2, 1, 1]);
    expect(v.people[0]!.opened).toEqual([true, true, false]);
  });
  test("null for one run or a website run", () => {
    expect(inboxVersus([side([true, true, true])])).toBeNull();
    expect(inboxVersus([side([true, true, true]), base])).toBeNull();
  });
});

describe("figures", () => {
  test("a newsletter run says it doesn't predict", () => {
    const r = mail("newsletter", done.map((v, i) => visit(`V${i}`, i % 2 ? ["/", "/email"] : ["/"], v)));
    expect(inboxFigures(r)).toContain("don’t predict open");
    expect(inboxFigures(base)).toBe("");
  });
  test("says how many other emails the scene drew beside it", () => {
    const r = mail("newsletter", done.map((v) => visit(v.id, ["/"], v)));
    expect(INBOX_OTHERS).toBe(8);
    expect(inboxFigures(r)).toContain(`among ${INBOX_OTHERS} other emails`);
  });
  test("a versus says it too", () => {
    const r = mail("coldEmail", done.slice(0, 3).map((v) => visit(v.id, ["/", "/email"], v)));
    const h = inboxVersusFigures([r, r], ["A", "B"]);
    expect(h).toContain("don’t predict open");
    expect(h).toContain("A");
  });
});
