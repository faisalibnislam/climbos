// Fix and test again for a social ad or a post: from a finding about its words to a comparison of the original and two versions, seen by the same viewers.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { preferredSide } from "@climbos/cloud/agreement";
import { KINDS, scorecard, signals, versionsVerdict, versusFigures, versusManyFigures, type Finding, type Run, type Visit } from "@climbos/engine";

const app = vi.hoisted(() => ({ role: "member", data: {} as Record<string, unknown> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: (fn: string, args: unknown) => ({ data: args === null ? undefined : app.data[fn] }), call: vi.fn(), refresh: vi.fn() }));

const { FixAgainButton } = await import("./fix-again"), { FixAgainFooter } = await import("./fix-again-sheet");
const { SocialOptionsView, startableSocial, startSocial, writtenTexts } = await import("./fix-again-social");
const { call } = await import("@/lib/call");
const { Pair, pairName, sideName } = await import("./pair");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");

const DID: Record<string, string> = { socialAd: "/ad/own", socialPost: "/own/like", banner: "/ad/own/1" };
const done = example.run.visits.filter((v) => "finished" in v.status && v.interview);
const who = Array.from({ length: 10 }, (_, i) => ({ ...done[i % done.length]!, id: `V${String(i + 1).padStart(2, "0")}`, persona: { ...done[i % done.length]!.persona, id: `p${i}`, name: `Person ${i}` } }));
const run = (type: string, people: number, did: number, noticed = people): Run => ({
  ...example.run, status: "finished",
  setup: { ...example.run.setup, personas: who.slice(0, people).map((v) => v.persona), subject: { type: type as "socialPost", title: "Winter", text: "Boots are here", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "a" }], fields: { feed: "photo", seed: "one", sizes: "300x250" } } },
  visits: who.slice(0, people).map((v, i): Visit => ({ ...v, interview: { ...v.interview!, noticed: i < noticed }, steps: (i < did ? ["/", DID[type]!] : ["/"]).map((p, n) => ({ ...v.steps[0]!, index: n, url: `https://scene.climbos.invalid${p}`, stoppedAt: undefined })) })),
});
const finding = (part?: Finding["part"]): Finding => ({ ...example.run.analysis!.findings[0]!, ...(part ? { part } : {}) });
const button = (r: Run, f: Finding) => renderToStaticMarkup(<FixAgainButton run={r} uuid="r1" finding={f} />);
beforeEach(() => { app.role = "member"; app.data = {}; vi.mocked(call).mockReset(); });

test("the button is on a finding about the words of a finished post or social ad, for members", () => {
  for (const type of ["socialPost", "socialAd"]) for (const part of ["text", "headline"] as const) expect(button(run(type, 5, 2), finding(part))).toContain("Fix and test again");
  expect(button(run("socialAd", 5, 2), finding("creative"))).toBe("");
  expect(button(run("banner", 5, 2), finding("text"))).toBe("");
  expect(button({ ...run("socialPost", 5, 2), status: "running" }, finding("text"))).toBe("");
  app.role = "viewer";
  expect(button(run("socialPost", 5, 2), finding("text"))).toBe("");
});

const got = {
  original: { text: "Our new range is here.", headline: "Winter boots" }, options: [{ text: "Boots for wet days.", headline: "Dry feet", why: "Says what it is." }, { text: "Made in our workshop.", headline: "Our own boots", why: "Says who makes them." }],
  set: "s1", kept: false, more: 0.126, people: 5, feed: "short" as const, ad: true, shows: "picture" as const, estimate: 1.2, limit: { each: 1.7, total: 5.1, low: false },
};
const drafts = got.options.map(({ text, headline }) => ({ text, headline }));
type View = Parameters<typeof SocialOptionsView>[0];
const view = (over: Partial<View> = {}) => {
  const p: View = { finding: finding("text"), got, drafts, edit: () => {}, busy: false, writeMore: () => {}, ...over };
  return renderToStaticMarkup(<><SocialOptionsView {...p} /><FixAgainFooter ready={startableSocial(p.got, p.drafts, p.finding)} busy={false} failed={false} onCancel={() => {}} onRetry={() => {}} /></>);
};
const start = (html: string) => (/<button[^>]*\sdisabled=""[^>]*>Start<\/button>/.test(html) ? "disabled" : html.includes(">Start</button>") ? "enabled" : "");

describe("the dialog", () => {
  test("a progress bar until the versions come", () => {
    const html = view({ got: null, drafts: [] });
    expect(html).toContain('role="status"');
    expect(text(html)).toContain("Writing two versions of the words");
    expect(start(html)).toBe("disabled");
  });
  test("then the original, read-only, and two versions to edit, called suggestions, with why, the cost and the limits", () => {
    const html = view(), said = text(html);
    expect(said).toMatch(/Original.*Our new range is here\..*Version B.*Version C/);
    expect(html.match(/<textarea/g)).toHaveLength(2);
    for (const label of ["Version B text", "Version C text", "Version B headline"]) expect(html).toContain(`aria-label="${label}"`);
    for (const t of ["climbOS suggests these words.", "Says what it is.", "19/280", "The same 5 viewers see all three, with the same picture, among the same posts. About 120 credits.", "Each can use up to 170 credits, 510 credits in all."]) expect(said).toContain(t);
    expect(said).not.toMatch(/predict|more clicks|will click/i);
    expect(html).not.toContain("title=");
    expect(start(html)).toBe("enabled");
  });
  test("a post has no headline, one option says both, and a test without files names none", () => {
    const said = text(view({ got: { ...got, ad: false, shows: null as never }, drafts: drafts.slice(0, 1) }));
    expect(said).not.toContain("Headline");
    expect(said).toContain("The same 5 viewers see both, among the same posts.");
  });
  test("Start waits while a version is over the feed's most, unchanged, or the limit is too low, and says why", () => {
    const with_ = (t: string) => view({ drafts: [{ ...drafts[0]!, text: t }, drafts[1]!] });
    for (const [bad, why] of [["x".repeat(281), "Keep the text to 280 characters."], [got.original.text, "Change the text in each option."], ["", "Type the text."], ["One\u202e", "Take out the hidden character"]] as const) {
      expect(start(with_(bad))).toBe("disabled");
      expect(text(with_(bad))).toContain(why);
    }
    expect(start(with_("x".repeat(280)))).toBe("enabled");
    expect(start(view({ drafts: [drafts[0]!, drafts[0]!] }))).toBe("disabled");
    const low = view({ got: { ...got, limit: { each: 0.05, total: 0.15, low: true } } });
    expect(text(low)).toContain("Each version needs at least 10 credits");
    expect(start(low)).toBe("disabled");
  });
  test("two more are offered, with their cost, only once these were written before", () => {
    expect(text(view())).not.toContain("Write two more");
    expect(text(view({ got: { ...got, kept: true } }))).toContain("Takes up to 13 credits and replaces these two.");
  });
  test("starting forgets the kept options and goes to the comparison; a failed start keeps them", async () => {
    const w = { team: "t", uuid: "r1", finding: "F1", drafts: [{ text: "One\r\nTwo ", headline: " New  one " }], chat: null }, went: string[] = [];
    writtenTexts.set("t", "r1", "F1", { got, drafts });
    vi.mocked(call).mockRejectedValueOnce(new Error("no"));
    await expect(startSocial(w, (to) => went.push(to))).rejects.toThrow();
    expect(writtenTexts.get("t", "r1", "F1")).toEqual({ got, drafts });
    vi.mocked(call).mockResolvedValueOnce({ uuid: "n1", pair: "p1" } as never);
    await startSocial(w, (to) => went.push(to));
    expect(vi.mocked(call)).toHaveBeenLastCalledWith("tests.compareSocial", { team: "t", uuid: "r1", finding: "F1", credit: false, options: [{ text: "One\nTwo", headline: "New one" }] });
    expect(writtenTexts.get("t", "r1", "F1")).toBeUndefined();
    expect(went).toEqual(["/app/compare/p1"]);
  });
});

describe("the comparison page", () => {
  const row = (side: number, o: object = {}) => ({ uuid: `u${side}`, side, status: "finished", pause: null, headline: null, done: 5, visitors: 5, pair: "x", relation: "versions", subject: "socialPost", title: "Winter", host: "larkfield.example", date: 1, mine: false, charged: 0, cost: null, counted: true, ...o });
  const stored = (r: object, x: Run) => ({ ...r, body: JSON.stringify(x), visits: x.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
  const show = (runs: Run[], rows = runs.map((_, n) => row(n))) => { app.data = { "runs.list": rows, "runs.pair": runs.map((x, n) => stored(rows[n]!, x)) }; return renderToStaticMarkup(<Pair id="x" />); };
  test("three posts: who did something with which, the verdict and the caveat", () => {
    const said = text(show([run("socialPost", 10, 2), run("socialPost", 10, 7), run("socialPost", 10, 3)]));
    for (const t of ["larkfield.example, versions", "The same viewers on all 3", "Version B had the most viewers like, comment or share in this test", "What viewers did in the feed", "Person 9", KINDS.socialPost!.caveat!]) expect(said).toContain(t);
  });
  test("a version nobody noticed is still compared", () => {
    const said = text(show([run("socialPost", 10, 6), run("socialPost", 10, 0, 0)]));
    expect(said).toContain("Version B has no grade: too few viewers noticed the post.");
    expect(said).not.toMatch(/deleted|can’t be compared/);
  });
  test("with the original deleted the versions keep their names", () => expect(text(show([run("socialPost", 10, 9), run("socialPost", 10, 2)], [row(1), row(2)]))).toContain("Version B had more viewers like, comment or share"));
  test("names, and the kind's own people while it runs", () => {
    for (const [subject, people] of [["socialAd", "viewers"], ["banner", "readers"]] as const) {
      const s = { host: "larkfield.example", relation: "versions" as const, subject };
      expect(pairName(s, s, 3)).toBe("larkfield.example, versions");
      expect([0, 1, 2].map((n) => sideName(s, n))).toEqual(["Version A", "Version B", "Version C"]);
      app.data = { "runs.list": [row(0, { subject, status: "running", done: 2 }), row(1, { subject, status: "queued" })] };
      expect(text(renderToStaticMarkup(<Pair id="x" />))).toContain(`2 of 5 ${people} done`);
    }
    expect(pairName({ host: "a.example", relation: "versions", subject: null })).toBe("a.example, two versions");
  });
});

/** One person a letter: d did it, n didn't, g left before reaching it, f never finished. */
const lettered = (type: string, row: string): Run => {
  const r = run(type, row.length, 0), did = run(type, row.length, row.length);
  r.visits = r.visits.map((v, i) => ({ ...(row[i] === "d" ? did.visits[i]! : v), ...(row[i] === "f" ? { status: { failed: { _0: "x" } }, interview: undefined } : {}), ...(type === "banner" ? {} : { onScreen: row[i] !== "g" }) }));
  return r;
};
test("when some never reached or finished a side, the heading, the table and the score still name the same one", () => {
  const cases: [string[], string[], string][] = [
    [["socialAd", "socialPost"], ["ddddnnnnnn", "ggggddnnnn"], "0 of 6 2 of 6"],
    [["banner"], ["dddnnnnnnn", "fffddnnnnn"], "0 of 7 2 of 7"],
    [["socialAd", "socialPost", "banner"], ["dddddnnnnn", "fffffddddn", "ddnnnnnnnn"], "0 of 5 4 of 5 best 0 of 5"],
  ];
  for (const [types, rows, counts] of cases) for (const type of types) {
    const runs = rows.map((x) => lettered(type, x)), html = runs.length > 2 ? versusManyFigures(runs, undefined, "versions") : versusFigures(runs[0]!, runs[1]!, "versions");
    expect(versionsVerdict(runs).side, `${type} ${rows}`).toBe(1);
    expect(preferredSide(runs.map((r, side) => ({ side, subject: type, signals: signals(r) }))), `${type} ${rows}`).toBe(1);
    expect(text(html).split(/What (?:viewers|readers) did (?!in)/).at(-1)).toContain(counts);
  }
});

// The page and the score of real results each have the rule, so the same cases go through both.
test("the page names the side that the score of real results compares with", () => {
  for (const type of ["socialAd", "socialPost", "banner"]) for (const did of [[2, 7, 3], [8, 3], [5, 5, 1], [0, 0], [5, 6]]) {
    const runs = did.map((n) => run(type, 10, n)), sides = runs.map((r, side) => { const score = scorecard(r)?.overall; return { side, subject: type, ...(score === undefined ? {} : { score }), signals: signals(r) }; });
    expect(versionsVerdict(runs).side, `${type} ${did}`).toBe(preferredSide(sides));
  }
});

test("the page and the score agree on versions of a job post, also when they look the same in the list", () => {
  const jobPost = (did: number, title: string): Run => {
    const r = run("socialAd", 10, 0), one = r.visits[0]!.steps[0]!;
    return { ...r, setup: { ...r.setup, subject: { type: "jobPost", title, text: "Bake bread", files: [], fields: { company: "Larkfield", seed: "s" } } }, visits: r.visits.map((v, i) => ({ ...v, onScreen: true, steps: ["/", ...(i < did ? ["/job/own"] : [])].map((p, index) => ({ ...one, index, url: `https://scene.climbos.invalid${p}` })) })) };
  };
  const cases: [[number, string][], number | null][] = [[[[2, "Baker"], [7, "Night baker"]], 1], [[[2, "Baker"], [7, "Baker"]], null], [[[7, "Baker"], [2, "Baker"], [1, "Night baker"]], null], [[[3, "Baker"], [2, "Baker"], [8, "Night baker"]], 2], [[[0, "Baker"], [0, "Night baker"]], null]];
  for (const [did, want] of cases) {
    const runs = did.map(([n, title]) => jobPost(n, title)), sides = runs.map((r, side) => { const score = scorecard(r)?.overall; return { side, subject: "jobPost", ...(score === undefined ? {} : { score }), signals: signals(r) }; });
    expect([versionsVerdict(runs).side, preferredSide(sides)], JSON.stringify(did)).toEqual([want, want]);
  }
});
