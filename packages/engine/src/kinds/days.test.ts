// A sequence is met over several days: closing the inbox leads to the next one, and what someone did decides whether there is a next one.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";
import website from "./website-request.json" with { type: "json" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;
const run = (raw as Any).run as E.Run, signal = new AbortController().signal, one = run.visits.find((v) => v.interview)!, host = "https://scene.climbos.invalid";
const mail = (n: number): E.SubjectFile => ({ name: `${n}.eml`, mime: "message/rfc822", size: 1, asset: `e${n}` });
const sequence = (gaps: number[]): E.Subject => ({ type: "sequence", title: "Welcome", files: gaps.map((_, i) => mail(i + 1)), fields: { gaps: gaps.join(","), seed: "one", fromName: "Larkfield" } });
const base = { comment: "Hm", count: 1, issue: "", leave_reason: "not_leaving", mood: "neutral", target: "", text: "", x: 0, y: 0 };
const leave = { ...base, action: "leave", leave_reason: "satisfied" }, down = { ...base, action: "scroll_down" }, to = (path: string, o: Any = {}) => ({ ...base, action: "click", target: path, ...o });
/** Someone who bears a lot, and someone who bears little. */
const patient: E.Persona = { ...one.persona, need: "none", patience: 100, attention: 100, curiosity: 100, frustrationTolerance: 100 }, hasty: E.Persona = { ...patient, patience: 0, attention: 0, curiosity: 0, frustrationTolerance: 0 };

/** Plays one reader. A click opens the page it names. `acts` gives the act for each turn, the last of them again and again. */
async function played(gaps: number[], persona: E.Persona, acts: object[], o: { heard?: boolean; setup?: Partial<E.Setup> } = {}) {
  const sent: E.Request[] = [], opened: string[] = [], saved: E.Visit[] = [];
  let at = `${host}/`, going = "", n = 0;
  const brain: E.Brain = { send: async (r) => {
    sent.push(structuredClone(r));
    const over = JSON.stringify(r.messages.at(-1)).includes("The visit is over."), act = acts[Math.min(n++, acts.length - 1)] as Any;
    if (act.action === "click") going = act.target as string;
    return { content: [{ type: "tool_use", id: `t${n}`, name: over ? "interview" : "act", input: over ? one.interview : act }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const go = async () => { if (going) at = host + going; going = ""; };
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async (url: string) => { opened.push(url); at = url; return 1; }, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }),
    state: async () => ({ url: at, title: at, y: 0, height: 900, view: 900, textLength: 1 }), scroll: async () => {}, options: async () => [], click: go, settle: async () => 0,
    takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {},
    ...(o.heard ? { heard: async () => `- heading "Inbox at ${at}" [level=1] [ref=e1]\n- link "One" [ref=e2]`, focusOn: async () => true, pressOn: go, reveal: async () => {} } : {}),
  }) as unknown as E.Browser;
  const setup: E.Setup = { ...run.setup, url: `${host}/`, ownLanguage: false, condition: undefined, goal: undefined, subject: sequence(gaps), ...o.setup };
  const visit = await E.playVisit({ ...one, persona, steps: [] }, { setup, brain, browsers, signal, save: async () => {}, update: (v) => saved.push(v) });
  const words = (r: E.Request) => { const last = r.messages.at(-1)!.content as string | Any[]; const c = typeof last === "string" ? last : last[0]!.content ?? last; return (typeof c === "string" ? [{ type: "text", text: c }] : c) as Any[]; };
  return { visit, setup, sent, opened, saved, said: sent.map((r) => words(r).find((b) => b.type === "text")?.text as string), blocks: sent.map((r) => words(r).map((b) => b.type)) };
}
const paths = (v: E.Visit) => v.steps.map((s) => s.url.slice(host.length));

describe("a sequence's days", () => {
  it("closing the inbox leads to the next email's day, and leaving the list ends it", async () => {
    const { visit, opened, said, blocks, setup } = await played([0, 2, 5], patient, [leave, to("/d/2/email"), to("/d/2/email/unsubscribe/2"), leave]);
    expect(paths(visit)).toEqual(["/", "/d/2/", "/d/2/email", "/d/2/email/unsubscribe/2"]);
    expect(opened).toEqual([`${host}/`, `${host}/d/2/`]);
    expect(said[1]).toContain("It is 2 days later. This is your inbox again.");
    // The new day comes with its picture, as every page does.
    expect(blocks[1]).toEqual(["text", "image"]);
    expect([visit.leaveReason, "finished" in visit.status]).toEqual(["satisfied", true]);
    expect(E.seriesActs(visit, 3)).toMatchObject({ stopped: { day: 2, how: "unsubscribed" }, lastOpened: 2 });
    expect(E.seriesNext(setup, visit)).toBeNull();
  });
  it("someone who closes it every day sees every day once, and the last one ends the visit", async () => {
    const { visit, said } = await played([0, 0, 1], patient, [leave]);
    expect(paths(visit)).toEqual(["/", "/d/2/", "/d/3/"]);
    expect([said[1], said[2]].map((s) => s!.split(".")[0])).toEqual(["It is later the same day", "It is the next day"]);
    expect([visit.leaveReason, visit.steps.map((s) => s.index)]).toEqual(["satisfied", [0, 1, 2]]);
  });
  it("someone who never closes it is moved on after 8 steps, and the study's limit ends the last day", async () => {
    const { visit, said } = await played([0, 2, 4, 6, 8, 10, 12], patient, [{ ...down, mood: "delighted" }]);
    expect(visit.steps).toHaveLength(7 * E.DAY_STEPS);
    for (let day = 1; day <= 7; day++) expect([day, visit.steps.filter((s) => E.dayOf(s.url.slice(host.length)) === day).length]).toEqual([day, E.DAY_STEPS]);
    expect(visit.leaveReason).toBe("time_up");
    expect(said[8]).toMatch(/It is 2 days later/);
    // A shorter sequence ends after its own days, not after the longest one's.
    const short = await played([0, 2, 4], patient, [{ ...down, mood: "delighted" }]);
    expect([short.visit.steps.length, short.visit.leaveReason, short.opened.length]).toEqual([24, "time_up", 3]);
  });
  it("every day starts with fresh patience, and running out of it ends the visit with no later day", async () => {
    // Four quiet steps are nearly all this reader has.
    const quiet = await played([0, 2, 4], hasty, [down, down, down, down, leave, down, down, down, down, leave]);
    expect(paths(quiet.visit).slice(0, 10)).toEqual([..."/////"].concat(Array(5).fill("/d/2/")));
    expect(quiet.said[5]).toContain("You have plenty of patience left.");
    const cross = await played([0, 2, 4], hasty, [leave, { ...down, mood: "frustrated" }]);
    expect(paths(cross.visit)).toContain("/d/2/");
    expect(paths(cross.visit).some((p) => p.startsWith("/d/3"))).toBe(false);
    expect([cross.visit.leaveReason, cross.opened.length, E.outOfPatience(cross.visit, 3)]).toEqual(["ran_out_of_patience", 2, true]);
  });
  it("someone who leaves the list with the day's last step stays off it, and the page that says so is on record", async () => {
    const down7 = Array.from({ length: 7 }, () => ({ ...down, mood: "delighted" }));
    for (const gaps of [[0, 2, 4], [0]]) {
      const { visit, opened } = await played(gaps, patient, [...down7, to("/email/spam"), down]);
      expect([gaps.length, opened]).toEqual([gaps.length, [`${host}/`]]);
      expect(paths(visit)).toEqual([...Array(8).fill("/"), "/email/spam"]);
      expect(E.seriesActs(visit, gaps.length).stopped).toEqual({ day: 1, how: "spam" });
    }
  });
  it("what someone opens with a day's last step is seen and counted before the next day", async () => {
    const quiet = Array.from({ length: 7 }, () => ({ ...down, mood: "delighted" })), last = (path: string) => [...quiet, to(path, { mood: "delighted" }), { ...down, mood: "delighted" }], first = async (path: string) => { const r = await played([0, 2], patient, [...last(path), leave]); return { ...r, day: E.seriesActs(r.visit, 2).days[0]! }; };
    const opened = await first("/email");
    expect(opened.day).toMatchObject({ opened: true, openedAt: 7 });
    expect(paths(opened.visit)).toEqual([...Array(8).fill("/"), "/email", "/d/2/"]);
    // The email comes with its picture, and the next day only after that look.
    expect([opened.blocks[8], opened.said[8]!.includes("days later"), opened.said[9]!.includes("It is 2 days later")]).toEqual([["text", "image"], false, true]);
    expect((await first("/email/link/1")).day.clicked).toBe(1);
    expect((await first("/email/sent")).day.replied).toBe(true);
    // Someone who leaves the list with that extra step has left it too.
    const off = await played([0, 2, 4], patient, [...quiet, to("/email", { mood: "delighted" }), to("/email/unsubscribe/2", { mood: "delighted" }), down]);
    expect([E.seriesActs(off.visit, 3).stopped, off.opened.length]).toEqual([{ day: 1, how: "unsubscribed" }, 1]);
  });
  it("seven days that each end on an opened email all get their look, and the last email is counted", async () => {
    const day = (n: number) => [...Array.from({ length: 7 }, () => ({ ...down, mood: "delighted" })), to(`${E.dayPath(n)}/email`, { mood: "delighted" }), { ...down, mood: "delighted" }];
    const { visit } = await played([0, 2, 4, 6, 8, 10, 12], patient, [1, 2, 3, 4, 5, 6, 7].flatMap(day));
    expect([visit.steps.length, visit.leaveReason]).toEqual([E.SERIES_STEPS, "time_up"]);
    expect(E.seriesActs(visit, 7).days.map((d) => d.opened)).toEqual(Array(7).fill(true));
  });
  it("a reader who hears the page is read the next day's inbox", async () => {
    const { visit, said, blocks } = await played([0, 2], { ...patient, need: "screenReader" }, [leave], { heard: true });
    expect(paths(visit)).toEqual(["/", "/d/2/"]);
    expect(said[1]).toMatch(/It is 2 days later[\s\S]*Inbox at https:\/\/scene\.climbos\.invalid\/d\/2\//);
    expect(blocks[1]).toEqual(["text"]);
  });
  it("the live view never says a visit has ended between two days", async () => {
    const { saved } = await played([0, 2], patient, [leave]);
    expect(saved.filter((v) => "browsing" in v.status).every((v) => v.leaveReason === "not_leaving")).toBe(true);
  });
  it("a website's first request is what it was, and no other kind has days", () => {
    expect(JSON.stringify(website)).not.toContain("days later");
    for (const k of Object.values(E.KINDS)) expect([k!.type, k!.next !== undefined, k!.daySteps !== undefined]).toEqual([k!.type, k!.type === "sequence", k!.type === "sequence"]);
  });
});
