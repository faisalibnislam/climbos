// Fix and test again: from a finding about an email's subject line to a comparison of the original and two options, read by the same people.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Finding, Run, Visit } from "@climbos/engine";

const app = vi.hoisted(() => ({ role: "member" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: () => ({ data: undefined }), call: vi.fn(), refresh: vi.fn() }));

const { FixAgainButton, FixAgainFooter, FixAgainView, optionTrouble, startComparison, startable, STUCK_AFTER, written } = await import("./fix-again"), { askOrWait } = await import("./fix-again-sheet"), { Problem } = await import("@/lib/call");
const { call } = await import("@/lib/call");
const { pairHtml, pairName, SideProgress, sideName } = await import("./pair");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };

/** What a person reads, without tags. */
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const newsletter = (title = "Newsletter #12"): Run => ({ ...example.run, status: "finished", setup: { ...example.run.setup, subject: { type: "newsletter", title, files: [], fields: {} } } });
const finding = (part?: Finding["part"]): Finding => ({ ...example.run.analysis!.findings[0]!, ...(part ? { part } : {}) });
const button = (run: Run, f: Finding) => renderToStaticMarkup(<FixAgainButton run={run} uuid="r1" finding={f} />);

describe("the button on a finding", () => {
  test("shows on a subject-line finding of a finished newsletter for a member", () => {
    app.role = "member";
    expect(button(newsletter(), finding("subject"))).toContain("Fix and test again");
    expect(button(newsletter(), finding("preview"))).toContain("Fix and test again");
  });
  test("not for a viewer, a body finding or a website", () => {
    app.role = "viewer";
    expect(button(newsletter(), finding("subject"))).toBe("");
    app.role = "member";
    expect(button(newsletter(), finding("body"))).toBe("");
    expect(button(newsletter(), finding())).toBe("");
    expect(button({ ...example.run, status: "finished" }, finding("subject"))).toBe("");
  });
});

const got = { original: { subject: "Newsletter #12", preview: "Hello again" }, options: [{ subject: "Spring jackets are in", preview: "Three new jackets", why: "Says what is inside." }, { subject: "Boots you asked for", preview: "And two new jackets", why: "Answers what readers asked." }], people: 5, estimate: 1.2, limit: { each: 1.7, total: 5.1, low: false }, set: "s1", kept: false, more: 0.12 };
const drafts = got.options.map(({ subject, preview }) => ({ subject, preview }));
type View = Parameters<typeof FixAgainView>[0];
/** The dialog's body and its footer, as the dialog shows them. */
const view = (over: Partial<View> = {}) => {
  const p: View = { part: "subject", got, drafts, edit: () => {}, busy: false, writeMore: () => {}, ...over };
  return renderToStaticMarkup(<><FixAgainView {...p} /><FixAgainFooter ready={startable(p.got, p.drafts, p.part)} busy={false} failed={false} onCancel={() => {}} onRetry={() => {}} /></>);
};
test("options written before can be replaced, and the price is said", () => {
  expect(view()).not.toContain("Write two more");
  const html = view({ got: { ...got, kept: true } }).replace(/<!-- -->/g, "");
  expect(html).toContain("Write two more");
  expect(html).toContain("Takes up to 12 credits and replaces these two.");
});

describe("a press while the options are still being written", () => {
  const writing = () => new Problem("writing", "climbOS is still writing these. Try again in a moment.");
  test("waits, says so once it is known, and gets them without asking for a new writing", async () => {
    const asked: boolean[] = [], told = vi.fn();
    const got = await askOrWait(async (wait) => { asked.push(wait); if (asked.length < 3) throw writing(); return "options"; }, new AbortController().signal, told, 1);
    expect([got, asked]).toEqual(["options", [false, true, true]]);
    expect(told).toHaveBeenCalled();
  });
  test("any other problem is said, and closing the dialog ends the wait", async () => {
    await expect(askOrWait(async () => { throw new Problem("credit", "No credit."); }, new AbortController().signal, () => {}, 1)).rejects.toThrow("No credit.");
    const closed = new AbortController(), ask = vi.fn(async () => { throw writing(); });
    await expect(askOrWait(ask, closed.signal, () => closed.abort(), 1)).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

/** The Start button's markup. */
const start = (html: string) => (/<button[^>]*\sdisabled=""[^>]*>Start(ing…)?<\/button>/.test(html) ? "disabled" : html.includes(">Start</button>") ? "enabled" : "");

describe("the dialog", () => {
  test("shows a progress bar while the options are written, and no rows yet", () => {
    const html = view({ got: null, drafts: [] });
    expect(html).toContain('role="status"');
    expect(text(html)).toContain("Writing two subject lines");
    expect(text(html)).not.toContain("Option A");
    expect(start(html)).toBe("disabled");
  });
  test("then the original and two options to edit, with why, the cost, each side's limit and the same readers and inbox", () => {
    const html = view(), said = text(html);
    expect(said).not.toContain("Writing two subject lines");
    expect(said).toMatch(/Original Newsletter #12 Hello again/);
    expect(html).toContain('value="Spring jackets are in"');
    expect(html).toContain('value="Boots you asked for"');
    expect(html).toContain('value="Three new jackets"');
    expect(said).toContain("Says what is inside.");
    expect(said).toContain("Answers what readers asked.");
    expect(said).toContain("The same 5 people read all three, in the same inbox. About 120 credits.");
    expect(said).toContain("Each can use up to 170 credits, 510 credits in all.");
    expect(start(html)).toBe("enabled");
    // The original can't be edited.
    expect(html).not.toContain('value="Newsletter #12"');
  });
  test("Start waits while an option is empty or over 60 characters, and says why", () => {
    const empty = view({ drafts: [{ subject: " ", preview: "x" }, drafts[1]!] });
    expect(start(empty)).toBe("disabled");
    expect(text(empty)).toContain("Type a subject line.");
    const long = view({ drafts: [drafts[0]!, { subject: "x".repeat(61), preview: "" }] });
    expect(start(long)).toBe("disabled");
    expect(text(long)).toContain("Keep the subject line to 60 characters.");
    expect(start(view({ drafts: [drafts[0]!, { subject: "x".repeat(60), preview: "" }] }))).toBe("enabled");
  });
  test("one option makes two sides", () => {
    const one = { ...got, options: got.options.slice(0, 1), limit: { each: 2.5, total: 5, low: false } };
    const said = text(view({ got: one, drafts: drafts.slice(0, 1) }));
    expect(said).toContain("Each can use up to 250 credits, 500 credits in all.");
    expect(said).toContain("The same 5 people read both, in the same inbox.");
    expect(said).not.toContain("Option B");
  });
  test("a limit too small to split says so plainly and keeps Start off", () => {
    const html = view({ got: { ...got, limit: { each: 0.08, total: 0.25, low: true } } });
    expect(text(html)).toContain("This test’s limit of 25 credits is too low for three versions. Each needs at least 10 credits.");
    expect(start(html)).toBe("disabled");
  });
  test("once started, neither Start nor Cancel can be pressed while it goes to the comparison", () => {
    const html = renderToStaticMarkup(<FixAgainFooter ready busy={false} started failed={false} onCancel={() => {}} onRetry={() => {}} />);
    expect(start(html)).toBe("disabled");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Cancel<\/button>/);
  });
  test("if its page hasn't opened after a while, Cancel can be pressed again but Start still can't", () => {
    expect(STUCK_AFTER).toBe(10_000);
    const html = renderToStaticMarkup(<FixAgainFooter ready busy={false} started stuck failed={false} onCancel={() => {}} onRetry={() => {}} />);
    expect(start(html)).toBe("disabled");
    expect(html).toMatch(/<button[^>]*>Cancel<\/button>/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Cancel<\/button>/);
  });
  test("starting the comparison forgets the kept options, so opening the sheet again can't start the same one twice", async () => {
    written.set("t", "r1", "F1", { got, drafts });
    vi.mocked(call).mockResolvedValueOnce({ uuid: "n1", pair: "p1" } as never);
    const went: string[] = [];
    await startComparison({ team: "t", uuid: "r1", finding: "F1", drafts, chat: null }, (to) => went.push(to));
    expect(vi.mocked(call)).toHaveBeenCalledWith("tests.compareSubjects", expect.objectContaining({ uuid: "r1", finding: "F1", credit: false }));
    expect(written.get("t", "r1", "F1")).toBeUndefined();
    expect(went).toEqual(["/app/compare/p1"]);
  });
  test("a comparison that fails to start keeps the options to try again", async () => {
    written.set("t", "r1", "F1", { got, drafts });
    vi.mocked(call).mockRejectedValueOnce(new Error("no"));
    await expect(startComparison({ team: "t", uuid: "r1", finding: "F1", drafts, chat: null }, () => {})).rejects.toThrow();
    expect(written.get("t", "r1", "F1")).toEqual({ got, drafts });
  });
  test("written options are kept for the session, per test and finding, with the person's edits", () => {
    written.set("t", "r1", "F1", { got, drafts: [{ subject: "Edited", preview: "" }] });
    expect(written.get("t", "r1", "F1")).toEqual({ got, drafts: [{ subject: "Edited", preview: "" }] });
    expect(written.get("t", "r1", "F2")).toBeUndefined();
    expect(written.get("t", "r2", "F1")).toBeUndefined();
  });
  test("never says simulated people predict results", () => {
    expect(text(view())).not.toMatch(/predict|will open|more opens/i);
  });
});

describe("what an option needs", () => {
  const original = { subject: "Newsletter #12", preview: "Hello again" };
  test("a changed subject line, or a changed preview for a preview finding, and two different options", () => {
    expect(optionTrouble({ subject: "newsletter  #12", preview: "x" }, "subject", original)).toBe("Change the subject line.");
    expect(optionTrouble({ subject: "Newsletter #12", preview: "hello AGAIN" }, "preview", original)).toBe("Change the preview.");
    expect(optionTrouble({ subject: "Newsletter #12", preview: "" }, "preview", original)).toBe("Type a preview.");
    expect(optionTrouble({ subject: "A", preview: "B" }, "subject", original, { subject: "a", preview: "b" })).toBe("Make the two options different.");
    expect(optionTrouble({ subject: "Spring\u202e jackets", preview: "" }, "subject", original)).toMatch(/hidden character/);
    expect(optionTrouble({ subject: "Spring jackets", preview: "x".repeat(141) }, "subject", original)).toBe("Keep the preview to 140 characters.");
    expect(optionTrouble({ subject: "Spring jackets 🧥", preview: "" }, "subject", original)).toBeNull();
  });
  test("joiners pass; direction marks and a byte order mark don't", () => {
    expect(optionTrouble({ subject: "Team 👩‍💻 update", preview: "می\u200cخواهم" }, "subject", original)).toBeNull();
    expect(optionTrouble({ subject: "👩‍💻".repeat(60), preview: "" }, "subject", original)).toBeNull();
    for (const hidden of ["\u200e", "\u200f", "\ufeff"]) expect(optionTrouble({ subject: `Spring${hidden} jackets`, preview: "" }, "subject", original)).toMatch(/hidden character/);
  });
});

describe("a side still being tested", () => {
  test("a long subject line shows whole in the kit's tooltip, not the browser's own", () => {
    const side = { uuid: "u1", host: "shop.example.com", relation: "versions", subject: "newsletter", title: "A subject line long enough to be cut off in the card", status: "running", done: 2, visitors: 5, charged: 0, cost: null, side: 1 } as unknown as Parameters<typeof SideProgress>[0]["s"];
    const html = renderToStaticMarkup(<SideProgress s={side} n={1} mail />);
    expect(html).not.toMatch(/\stitle="/);
    expect(text(html)).toContain("A subject line long enough to be cut off in the card");
    expect(text(html)).toContain("2 of 5 readers done");
  });
});

describe("the comparison page", () => {
  const host = "https://scene.climbos.invalid";
  /** Each finished person opens it or not. */
  const side = (title: string, opens: boolean[]): Run => {
    const done = example.run.visits.filter((v) => "finished" in v.status && v.interview);
    return { ...newsletter(title), visits: done.slice(0, opens.length).map((v, i): Visit => ({ ...v, steps: (opens[i] ? ["/", "/email"] : ["/"]).map((p, n) => ({ ...v.steps[0]!, index: n, url: host + p })) })) };
  };
  const runs = [side("Newsletter #12", [true, false, true]), side("Spring jackets are in", [true, true, true]), side("Boots you asked for", [false, false, true])];
  test("three newsletter versions show what readers did in the inbox, person by person, and the caveat", () => {
    const html = pairHtml(runs, "versions"), said = text(html);
    expect(said).toContain("What readers did in the inbox");
    expect(said).toMatch(/Opened 2 of 3 3 of 3 1 of 3/);
    expect(said).toContain("Maya Thompson");
    expect(said).toContain("They don’t predict open, click or reply rates.");
    expect(said).toMatch(/Original Newsletter #12/);
    expect(said).toMatch(/Option B Boots you asked for/);
  });
  test("names the sides and the comparison by their subject lines", () => {
    const sides = [{ host: "shop.example.com", relation: "versions" as const, subject: "newsletter", title: "Newsletter #12" }, { host: "shop.example.com", relation: "versions" as const, subject: "newsletter", title: "Spring jackets are in" }];
    expect(pairName(sides[0]!, sides[1], 3)).toBe("shop.example.com, subject lines");
    expect(sides.map((s, n) => sideName(s, n))).toEqual(["Original", "Option A"]);
    expect(sideName(sides[1]!, 2)).toBe("Option B");
    // A website's versions keep their names.
    const site = { host: "shop.example.com", relation: "versions" as const, subject: null, title: null };
    expect(pairName(site, site)).toBe("shop.example.com, two versions");
    expect([sideName(site, 0), sideName(site, 1)]).toEqual(["Version A", "Version B"]);
  });
});
