// What a screen-reader person hears, and that they act on it alone: no picture, no positions and nothing only a sighted person gets.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";
import { KINDS } from "./kinds/index.ts";
import recorded from "./kinds/website-request.json" with { type: "json" };
import examples from "../shared/examples.json" with { type: "json" };

const SNAPSHOT = `- banner [ref=e1]:
  - link "Skip to content" [ref=e2]:
    - /url: "#main"
  - img [ref=e3]
- main [ref=e4]:
  - heading "Pots: \\"small\\" ones" [level=1] [ref=e5]
  - generic [aria-hidden] [ref=e6]:
    - text: SECRET
    - button "Hidden" [ref=e7]
  - list [ref=e8]:
    - listitem [ref=e9]:
      - link "Pricing" [level=3] [current=page] [cursor=pointer] [ref=e10]:
        - /url: /pricing
  - paragraph [ref=e11]: "Plain: text"
  - button [ref=e12]
  - button "Menu" [expanded=false] [ref=e13]
  - checkbox "Agree" [checked=false] [required] [ref=e14]
  - textbox "Email" [ref=e15]: sam@example.com
  - combobox "Size" [ref=e16]: Small
    - option "Small" [selected]
    - option "Large"`;

describe("what is read out", () => {
  const items = E.heardOf(SNAPSHOT);
  it("numbers the items in reading order, with their refs", () => {
    expect(items.map((i) => [i.n, i.role, i.name, i.ref])).toEqual([
      [1, "banner", "", "e1"], [2, "link", "Skip to content", "e2"], [3, "img", "", "e3"], [4, "main", "", "e4"], [5, "heading", 'Pots: "small" ones', "e5"], [6, "link", "Pricing", "e10"],
      [7, "text", "Plain: text", "e11"], [8, "button", "", "e12"], [9, "button", "Menu", "e13"], [10, "checkbox", "Agree", "e14"], [11, "textbox", "Email", "e15"], [12, "combobox", "Size", "e16"],
    ]);
    expect(items.filter((i) => i.acts).map((i) => i.n)).toEqual([2, 6, 8, 9, 10, 11, 12]);
    expect(items[11]!.options).toEqual(["Small", "Large"]);
  });
  it("says roles, states and what is missing, and nothing hidden or only for a mouse", () => {
    const said = E.heardText("Home", items, 0);
    expect(said).toBe(`Page: “Home”. 12 items; you are hearing 1 to 12.
Headings: 5 “Pots: "small" ones”, 6 “Pricing”
1 banner
2 link “Skip to content”
3 picture, no description
4 main
5 heading level 1 “Pots: "small" ones”
6 link, heading level 3 “Pricing”, current page
7 “Plain: text”
8 button, no name
9 button “Menu”, collapsed
10 checkbox “Agree”, not checked, required
11 text field “Email”, holds “sam@example.com”
12 drop-down list “Size”, set to “Small”`);
  });
  it("reads 40 at a time and lists the headings", () => {
    const many = E.heardOf(Array.from({ length: 132 }, (_, n) => ([0, 13, 36].includes(n) ? `- heading "H${n + 1}" [level=2]` : `- text: Line ${n + 1}`)).join("\n"));
    const first = E.heardText("T", many, 0);
    expect(first).toContain("132 items; you are hearing 1 to 40.\nHeadings: 1 “H1”, 14 “H14”, 37 “H37”\n");
    expect(first.split("\n")).toHaveLength(42);
    expect(E.heardText("T", many, 120)).toContain("you are hearing 121 to 132.");
  });
  it("is bounded: 400 items, long text in parts, long names cut, 12 headings", () => {
    const lots = E.heardOf(Array.from({ length: 5000 }, (_, n) => `- link "L${n}"`).join("\n"));
    expect(lots).toHaveLength(400);
    expect(E.heardText("T", lots, 0)).toContain("400 items or more;");
    const long = "A sentence of several words here. ".repeat(20).trim(), parts = E.heardOf(`- text: ${JSON.stringify(long)}`);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.map((i) => i.name).join(" ")).toBe(long);
    expect(Math.max(...parts.map((i) => i.name.length))).toBeLessThanOrEqual(200);
    expect(E.heardOf(`- link ${JSON.stringify("x".repeat(900))}`)[0]!.name.length).toBeLessThanOrEqual(200);
    expect(E.heardText("T", E.heardOf(Array.from({ length: 30 }, (_, n) => `- heading "Hd${n}" [level=2]`).join("\n")), 0).split("\n")[1]!.match(/Hd/g)).toHaveLength(12);
  });
  it("never throws, and says when there is nothing", () => {
    for (const s of ["", "garbage", "- ", '- link "never closed', "- 'a", "-\n--\n: :", "- text:"]) expect(E.heardOf(s)).toEqual(s === '- link "never closed' ? expect.any(Array) : []);
    expect(E.heardText("Home", [], 0)).toBe("Page: “Home”. The screen reader finds nothing to read on this page.");
  });
});

describe("what they are told to do", () => {
  it("keeps the act tool's name, fields and choices", () => {
    for (const kind of Object.values(KINDS)) {
      const a = kind!.act, h = E.heardAct(a), choices = (t: typeof a) => Object.entries(t.input_schema.properties).map(([k, v]) => [k, (v as { enum?: unknown }).enum]);
      expect([h.name, h.input_schema.required, choices(h)]).toEqual([a.name, a.input_schema.required, choices(a)]);
      expect(h.input_schema.properties.count.description).toBe("The number of the item to act on");
      expect(h.input_schema.properties.action.description).toContain("click presses the item whose number is in count");
    }
  });
  it("no kind's study tells them of a picture or of pixels", () => {
    for (const kind of Object.values(KINDS)) {
      expect(kind!.study).toMatch(/picture of/);
      const said = E.heardStudy(kind!.study);
      expect([kind!.type, said.match(/a picture of|next picture|pixel|on the screen now|on this screen|glance|\beyes\b|the pictures?\b/gi)]).toEqual([kind!.type, null]);
      expect(said).toContain("what the screen reader reads out");
    }
    for (const [was] of E.HEARD_STUDY) expect([was.source, Object.values(KINDS).some((k) => was.test(k!.study))]).toEqual([was.source, true]);
  });
});

const run = (examples as unknown as { run: E.Run }).run, someone = run.visits[0]!.persona, interview = run.visits.find((v) => v.interview)!.interview!;
const blind: E.Persona = { ...someone, need: "screenReader" };
const act = (action: string, o: object = {}) => ({ action, comment: "Hm", count: 1, issue: "", leave_reason: "not_leaving", mood: "neutral", target: "", text: "", x: 0, y: 0, ...o });
const leave = act("leave", { leave_reason: "not_for_me" });
type World = { snapshot: string | null; url?: string; title?: string; gone?: string[]; unreachable?: string[]; stopped?: string | null; after?: (did: string, w: World) => void };
/** Plays one visit against a pretend page and returns what the model was sent and what the browser was asked. */
async function play(world: World, acts: object[], o: { persona?: E.Persona; setup?: Partial<E.Setup>; deaf?: boolean } = {}) {
  const did: string[] = [], asked: E.Request[] = [], w = { url: "https://a.com/", title: "Pots", ...world };
  const doing = (what: string) => { did.push(what); w.after?.(what, w); };
  const b = {
    device: "desktop", crashed: false, open: async () => 1, settle: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }),
    state: async () => ({ url: w.url, title: w.title, y: 0, height: 2000, view: 800, textLength: 1 }), close: async () => {},
    takeEvents: () => { const stopped = w.stopped ?? null; w.stopped = null; return { stopped, dialog: null, loadError: null }; },
    options: async () => { did.push("options"); return []; }, click: async () => doing("mouse"), hover: async () => doing("mouse"), scroll: async () => doing("scroll"),
    type: async (t: string) => { doing(`type ${t}`); return true; }, choose: async (t: string) => { doing(`choose ${t}`); return true; }, press: async (k: string) => doing(k), back: async () => { doing("back"); return true; },
    ...(o.deaf ? {} : { heard: async () => w.snapshot, focusOn: async (ref: string) => { did.push(`focus ${ref}`); return w.gone?.includes(ref) ? false : w.unreachable?.includes(ref) ? null : true; } }),
  } as unknown as E.Browser;
  let n = 0;
  const brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); const a = acts[n++] ?? leave, over = JSON.stringify(r.messages.at(-1)).includes("The visit is over"); return { content: [{ type: "tool_use", id: `t${n}`, name: over ? "interview" : "act", input: over ? { ...interview, ...(JSON.stringify(r.tools[1]).includes('"noticed"') ? { noticed: true } : {}) } : a }] as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
  const visit = await E.playVisit({ ...run.visits[0]!, persona: o.persona ?? blind, steps: [] }, { setup: { ...run.setup, mode: "blind", ...o.setup }, brain, browsers: async () => b, signal: new AbortController().signal, save: async () => {}, update: () => {} });
  /** What they were told, message by message. */
  const told = asked.at(-1)!.messages.filter((m) => m.role === "user").map((m) => JSON.parse(JSON.stringify(m.content)) as unknown).map((c) => (Array.isArray(c) ? c : [c]).flatMap((x: { type?: string; text?: string; content?: unknown }) => (x.type === "tool_result" ? (Array.isArray(x.content) ? x.content : [{ text: x.content }]) : [x])).map((x: { text?: string }) => x.text ?? "").join(" "));
  return { visit, asked, did, told };
}

describe("a visit by ear", () => {
  it("gets no picture and nothing about the screen, in any request", async () => {
    const { asked, told, visit } = await play({ snapshot: SNAPSHOT }, [act("wait"), leave]);
    expect(JSON.stringify(asked)).not.toMatch(/"image"|image\/jpeg/);
    expect(told[0]).toContain("5 heading level 1 “Pots:");
    expect(told.join(" ")).not.toMatch(/of this page\.|fits on your screen|bottom of the page|SECRET/);
    expect(JSON.stringify(asked[0]!.system)).not.toMatch(/picture of the screen|pixel/);
    expect(visit.steps[0]!.heard).toBe(E.heardText("Pots", E.heardOf(SNAPSHOT), 0).slice(0, 1200));
    // A page's scroll map and its clicks are about people who saw it.
    for (const s of visit.steps) expect(s).toMatchObject({ screenshot: expect.stringMatching(/\.jpg$/) });
    for (const s of visit.steps) for (const k of ["scrolled", "windowHeight", "pageHeight", "point"]) expect(s).not.toHaveProperty(k);
    expect(E.pageMaps({ ...run, visits: [visit] })).toEqual([]);
  });
  it("presses by number, with the keyboard only", async () => {
    const { did } = await play({ snapshot: SNAPSHOT }, [act("click", { count: 2 }), act("click", { count: 10 }), act("type", { count: 11, text: "ann@example.com" }), act("choose", { count: 12, text: "Large" }), act("click", { count: 11 }), leave]);
    expect(did).toEqual(["focus e2", "enter", "focus e14", "space", "focus e15", "type ann@example.com", "focus e16", "choose Large", "focus e15"]);
  });
  it("a number that isn't there, or an item that is gone, presses nothing", async () => {
    const { did, told, visit } = await play({ snapshot: SNAPSHOT, gone: ["e2"] }, [act("click", { count: 99 }), act("click", { count: 2 }), leave]);
    expect(did).toEqual(["focus e2"]);
    for (const t of told.slice(1, 3)) expect(t).toContain("That item isn't there any more. Here is the page as it reads now.");
    expect(visit.steps.map((s) => s.nothingHappened)).toEqual([false, false, false]);
  });
  it("a control the keyboard can't reach says so, and a list says what it offers", async () => {
    const { did, told } = await play({ snapshot: SNAPSHOT, unreachable: ["e13"] }, [act("click", { count: 9 }), act("click", { count: 12 }), leave]);
    expect(told[1]).toContain("The keyboard can't reach that item, so nothing was pressed.");
    expect(told[2]).toContain("The list offers: Small; Large. Use choose to pick one.");
    expect(did).not.toContain("enter");
  });
  it("hover and tab do nothing, and are no fault of the page", async () => {
    const { did, told, visit } = await play({ snapshot: SNAPSHOT }, [act("hover"), act("tab"), leave]);
    expect(did).toEqual([]);
    for (const t of told.slice(1, 3)) expect(t).toContain("A screen reader doesn't do that. Use an item's number.");
    expect(visit.steps.some((s) => s.nothingHappened)).toBe(false);
  });
  const LONG = Array.from({ length: 100 }, (_, n) => (n === 60 ? '- heading "Plans" [level=2] [ref=e60]' : `- link "L${n + 1}" [ref=e${n + 1}]`)).join("\n");
  it("reads on, back and from an item, and starts at the top of a new page", async () => {
    const { told, visit } = await play({ snapshot: LONG, after: (did, w) => { if (did === "enter") w.url = "https://a.com/next"; } }, [act("scroll_down"), act("scroll_up"), act("scroll_up"), act("click", { count: 61 }), act("scroll_down"), act("click", { count: 62 }), leave]);
    const at = told.map((t) => /you are hearing (\d+) to/.exec(t)?.[1]);
    expect(at.slice(0, 7)).toEqual(["1", "41", "1", "1", "61", "61", "1"]);
    expect(told[3]).toContain("You are at the start of the page.");
    expect(told[5]).toContain("That was the end of the page.");
    expect(visit.steps.some((s) => s.nothingHappened)).toBe(false);
  });
  it("follows the focus into a dialog, a skip link to its place, and says what was announced", async () => {
    const dialog = '- dialog "Cookies" [ref=e200]:\n  - button "Accept" [active] [ref=e201]';
    const opened = await play({ snapshot: LONG, after: (did, w) => { if (did === "enter") w.snapshot = dialog; } }, [act("scroll_down"), act("click", { count: 50 }), leave]);
    expect(opened.told[2]).toContain("2 items; you are hearing 1 to 2.\n1 dialog “Cookies”\n2 button “Accept”");
    const skip = await play({ snapshot: LONG, after: (did, w) => { if (did === "enter") { w.url = "https://a.com/#plans"; w.snapshot = LONG.replace('"Plans" [level=2]', '"Plans" [level=2] [target]'); } } }, [act("click", { count: 1 }), leave]);
    expect(skip.told[1]).toContain("you are hearing 61 to 100.");
    const said = await play({ snapshot: SNAPSHOT, after: (did, w) => { if (did === "enter") w.snapshot = `${SNAPSHOT}\n- text [live]: Added to your basket`; } }, [act("click", { count: 8 }), act("wait"), leave]);
    expect(said.told[1]).toContain("The screen reader says: “Added to your basket”.");
    expect(said.told[2]).not.toContain("The screen reader says");
  });
  it("silence is told as silence, and a list that changed is not a dead press", async () => {
    const quiet = await play({ snapshot: SNAPSHOT }, [act("click", { count: 8 }), leave]);
    expect(quiet.told[1]).toContain("The screen reader said nothing new.");
    expect(quiet.visit.steps[0]!.nothingHappened).toBe(true);
    const changed = await play({ snapshot: SNAPSHOT, after: (did, w) => { if (did === "enter") w.snapshot = `${SNAPSHOT}\n- text: Sizes`; } }, [act("click", { count: 8 }), leave]);
    expect(changed.visit.steps[0]!.nothingHappened).toBe(false);
  });
  it("a stopped final button is told by the name they heard", async () => {
    const { told, visit } = await play({ snapshot: SNAPSHOT, after: (did, w) => { if (did === "enter") w.stopped = "A label only seen"; } }, [act("click", { count: 9 }), leave]);
    expect(told[1]).toContain("You pressed “Menu”. The study stops it here, so count it as done.");
    expect(told[1]).not.toContain("only seen");
    expect(visit.steps[0]!.stoppedAt).toBe("A label only seen");
  });
  it("a page with nothing to read ends the visit and says why", async () => {
    const { visit, told, asked } = await play({ snapshot: "" }, [act("wait"), act("scroll_down"), act("wait"), act("wait")]);
    expect(told[0]).toContain("The screen reader finds nothing to read on this page.");
    expect(visit.leaveReason).toBe("broken");
    expect(visit.steps).toHaveLength(2);
    expect(JSON.stringify(asked.at(-1)!.messages.at(-1))).toContain("The screen reader found nothing to read, so there was no way to go on.");
  });
  it("a page climbOS couldn't read is climbOS's fault, not the page's", async () => {
    await expect(play({ snapshot: null }, [leave])).rejects.toThrow("climbOS couldn’t read this page the way a screen reader does");
  });
  it("larger text means nothing to them, and the ad under test counts as met once it is read out", async () => {
    const big = await play({ snapshot: SNAPSHOT }, [leave], { setup: { condition: "largeText" } });
    expect(big.told[0]).not.toContain("larger text");
    const subject: E.Subject = { type: "socialPost", title: "P", text: "Hi", files: [], fields: { feed: "photo", name: "Lark", seed: "a" } };
    const mine = LONG.replace('"L70"', '"L70" [own]'), met = async (acts: object[]) => (await play({ snapshot: mine }, acts, { setup: { subject } })).visit.onScreen;
    expect(await met([leave])).toBe(false);
    expect(await met([act("scroll_down"), leave])).toBe(true);
    expect((await play({ snapshot: mine }, [act("scroll_down"), leave], { setup: { subject } })).told.join()).not.toContain("own]");
  });
});

describe("everyone else", () => {
  it("is asked exactly what they always were, by a browser that can also be heard", async () => {
    const { asked } = await play({ snapshot: SNAPSHOT }, [leave], { persona: someone, setup: { ...run.setup, mode: "blind", task: "buy a mug" } });
    const was = recorded.visitor.blind as unknown as E.Request[];
    expect(JSON.parse(JSON.stringify([asked[0]!.system, asked[0]!.tools]))).toEqual([was[0]!.system, was[0]!.tools]);
    expect(JSON.stringify(asked[0]!.messages)).toContain("image/jpeg");
  });
  it("a browser that can't be heard plays them as before", async () => {
    const { asked, visit } = await play({ snapshot: null }, [leave], { deaf: true });
    expect(JSON.stringify(asked[0])).toContain("image/jpeg");
    expect(visit.steps[0]).not.toHaveProperty("heard");
  });
  it("only they are told about their phone in a blind person's words", () => {
    expect(E.person(blind, "phone")).toContain("You are on your phone, with its screen reader on.");
    expect(E.person({ ...blind, english: "basic" }, "desktop")).not.toContain("pictures");
    expect(E.person(someone, "phone")).toContain("tapping with a thumb");
  });
});
