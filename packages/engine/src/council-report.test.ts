// The page of a council's review: for a screen, on paper and behind a link.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const about = { who: "People who buy a present", task: "Buy a candle" }, box = { x: 0.1, y: 0.4, w: 0.1, h: 0.05 };
const p = (x: Partial<E.CouncilPoint> = {}): E.CouncilPoint => ({ kind: "change", rank: "hinders", title: "The button is vague", seen: "It says “Start now”.", matters: "People may wonder.", do: "Write “See the candles”.", check: "Ask two people.", shot: "S1", spot: box, quote: "Start now", taste: false, ...x });
const review = (x: Partial<E.CouncilReview> = {}): E.CouncilReview => ({
  title: "Ember <b>", ask: { kind: "page", url: "https://ember.example/", about, freedom: "keep", background: "We lose money each month." }, material: { title: "Ember", url: "https://ember.example/", text: "Start now", shots: [{ id: "S1", device: "desktop", width: 1280, height: 800, at: "top" }, { id: "S2", device: "phone", width: 375, height: 812, at: "menu" }] },
  members: ["ui", "web", "art"], takes: [{ member: "ui", verdict: "Nearly.", points: [p({ kind: "keep", rank: "polish", title: "The first line works" }), p({ title: "Bad <script>alert(1)</script>" }), p({ title: "Two" }), p({ title: "Three" }), p({ title: "Four", shot: "S2", spot: null, also: [{ shot: "S1", spot: { ...box, y: 0.8 } }] })], unsure: "The keyboard." }, { member: "web", verdict: "Fine.", points: [p({ title: "Same thing" })] }],
  advice: { verdict: "revise", do_first: "Name the button", why: "People stop there.", ranked: ["ui 2", "ui 3", "ui 4", "ui 5"], same: { "ui 2": ["web 1"] }, disagreements: [{ topic: "One way on", first: { member: "ui", says: "One" }, second: { member: "web", says: "Two" }, decided: "One goes first." }], agree: [], open: ["Try the keyboard."], bolder: [] }, clash: { topic: "One way on", first: { member: "ui", says: "One" }, second: { member: "web", says: "Two" } }, replies: [{ member: "web", moved: true, says: "Right." }], date: Date.UTC(2026, 11, 30), ...x,
});
const picture = (id: string) => `data:image/jpeg;base64,${id}`, count = (h: string, x: string) => h.split(x).length - 1;

describe("the page of a review", () => {
  it("leads with the verdict and what to do first, then every point in one list, and what it is made of at the end", () => {
    const h = E.councilHtml(review(), { picture }), at = (x: string) => { const i = h.indexOf(x); expect([x, i >= 0]).toEqual([x, true]); return i; };
const order = ["Revise", "Name the button", "The council is simulated", "What to change", ">Two<", ">Three<", ">Four<", "On the pictures", "What works and should stay", "Where they disagree", "One goes first.", "What each of them makes of it", "About this review", "Still open", "What nobody checked", "How this was made"].map(at); expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(h).toContain("Raised by the Lead Web Designer too"); expect(h).toContain("Priya changed their mind"); expect(h).toContain("Camille Laurent (Art Director) didn’t answer");
  });
  it("has no part that says the rest once more, and none about a disagreement when there was none", () => { const h = E.councilHtml(review()); expect(h).not.toMatch(/hold in common|After that|Start with these/); expect(h).not.toContain("Do this first</h2><b></b>"); const calm = review({ clash: null, replies: [] }); calm.advice!.disagreements = []; expect(E.councilHtml(calm)).not.toMatch(/Where they disagree|None of them wanted/); });
  it("says near the verdict what nobody may miss, and quotes the design only where the point doesn’t", () => {
    const r = review(); r.takes[0]!.left = 1; r.material.missed = [{ url: "https://shut.example/a", why: "It asks for a sign-in", rival: true }]; r.material.walks = [{ device: "phone", ended: "stuck", why: "The form kept asking for a city." }, { device: "desktop", ended: "stopped", why: "It asked for a card." }];
    const h = E.councilHtml(r), near = h.slice(0, h.indexOf("What to change</h2>")); for (const x of ["didn’t answer this time", "shut.example/a couldn’t be read. It asks for a sign-in.", "On a phone the guide couldn’t get any further", "1 point was left out"]) expect(near).toContain(x); expect(near).not.toContain("asked for a card"); expect(h).toContain("asked for a card");
    expect(h).not.toContain("<blockquote"); r.takes[0]!.points[2] = p({ title: "Two", quote: "Other words" }); expect(E.councilHtml(r)).toContain("“Other words”</blockquote>");
  });
  it("keeps the words of a post beside its pictures, and a point about them says where it is", () => {
    const post = review({ ask: { kind: "pictures", of: "social", count: 1, about, freedom: "keep", post: { where: "instagram", text: "Four candles.\nWhich is yours? <b>"} } }); post.takes[0]!.points[2] = p({ title: "Two", shot: "", spot: null, quote: "Which is yours?" });
    const h = E.councilHtml(post, { picture }); expect(h).toContain("Instagram"); expect(h).toContain("Which is yours? &lt;b&gt;"); expect(h).toContain('id="words"'); expect(h).toContain('href="#words">In the caption'); expect(h).not.toContain("Headline");
    const ad = E.councilHtml(review({ ask: { kind: "pictures", of: "ad", count: 1, about, freedom: "keep", post: { where: "web", text: "Now.", headline: "Light", button: "Shop now" } } })); for (const x of ["Main text", "Headline", "Button", "Shop now"]) expect(ad).toContain(x); expect(E.councilHtml(review())).not.toContain('id="words"');
  });
  it("tells the fate of each earlier point in a line of its own, the worst first", () => {
    const c = E.fateLines({ uuid: "u", title: "t", date: 0, fresh: ["ui 3", "ui 99"], points: [{ ref: "a 1", title: "A", now: "fixed", seen: "Gone.", shot: "" }, { ref: "b 1", title: "B", as: "done", now: "worse", seen: "Smaller.", shot: "", same: "ui 2" }] }, review().takes);
    expect(c).toEqual([{ key: "b 1", fate: "worse", title: "B", says: "You marked it Done. Smaller.", ref: "ui 2" }, { key: "a 1", fate: "fixed", title: "A", says: "Gone." }, { key: "new ui 3", fate: "new", title: "Two", says: "", ref: "ui 3" }]);
  });
  it("names three who say the same, or who are missing, as a list", () => {
    const r = review({ members: ["ui", "web", "art", "brand", "systems"] }); r.takes.push(...(["product", "writing"] as const).map((member) => ({ member, verdict: "v", points: [p()] }))); r.advice!.same = { "ui 2": ["web 1", "product 1", "writing 1"] };
    const h = E.councilHtml(r); expect(h).toContain("Raised by the Lead Web Designer, the Principal Product Designer, and the UX Writer too"); expect(h).toContain("Camille Laurent (Art Director), Jonas Albrecht (Brand Designer), and Lars Henriksen (Design Systems Lead) didn’t answer");
  });
  it("numbers on the pictures lead to their points and back, and one about the whole picture stands under it", () => {
    const h = E.councilHtml(review(), { picture }); for (const n of [1, 2, 3, 4]) { expect(h).toContain(`href="#p-${n}"`); expect(h).toContain(`id="p-${n}"`); } expect(h).toContain('id="s-S1"'); expect(h).toContain('href="#s-S1"'); expect(h).toMatch(/Phone, menu open[^]{0,200}about the whole picture/); expect(h).toContain("About the whole picture: Phone, menu open");
    for (const [, to] of h.matchAll(/href="#([^"]+)"/g)) expect([to, h.includes(`id="${to}"`)]).toEqual([to, true]);
  });
  it("without pictures the points still stand, and no link leads nowhere", () => { const h = E.councilHtml(review()); expect(h).toContain("The button is vague".slice(0, 3)); expect(h).toContain("Computer, top of the page"); expect(h).not.toMatch(/url\("data:image|class="dc-frame/); for (const [, to] of h.matchAll(/href="#([^"]+)"/g)) expect(h).toContain(`id="${to}"`); });
  it("each picture is in it once, and nothing runs or is fetched", () => { const h = E.councilHtml(review(), { picture }); expect(count(h, "base64,S1")).toBe(1); expect(count(h, "base64,S2")).toBe(1); expect(h).not.toMatch(/<script|https?:\/\/[^"]*\.(?:js|css)/); expect(h).toContain("&lt;script&gt;"); expect(h).toContain("Ember &lt;b&gt;"); expect(E.councilHtml(review(), { picture: () => 'x");}</style><script>' })).not.toContain("</style><script>"); });
  it("says at each name that nobody real is speaking, and counts no votes", () => { const h = E.councilHtml(review(), { picture }); expect(count(h, "class=dc-who>")).toBeGreaterThan(6); expect(count(h, ", simulated</small>")).toBe(count(h, "class=dc-who>")); expect(h).toContain("The council is simulated"); expect(h).not.toMatch(/\d of \d|members agree/); });
  it("keeps what the team says about its business to itself, and says that it was read", () => { const h = E.councilHtml(review(), { picture }); expect(h).not.toMatch(/lose money|buy a present/); expect(h).toContain("isn’t shown here"); });
  it("in a team’s own look it names neither climbOS nor Claude", () => { for (const pdf of [false, true]) expect(E.councilHtml(review(), { picture, pdf, brand: { company: "Agency", color: "#123456", website: "agency.example", footer: "" } })).not.toMatch(/climbos|claude/i); expect(E.councilHtml(review())).toContain("climbOS"); });
  it("shows what works once, with who else said so", () => { const some = review(); some.takes[1]!.points.push(p({ kind: "keep", rank: "polish", title: "A strong opening" })); const h = E.councilHtml(some); expect(h).toContain("The first line works"); expect(h).not.toContain("A strong opening"); expect(h).toContain("Said by Mateo Ferrer and Priya Chandran, simulated"); });
  it("says how many points were left out, when there were any", () => { const some = review(); some.takes[0]!.left = 2; expect(E.councilHtml(some)).toContain("2 points were left out"); expect(E.councilHtml(review())).not.toContain("left out, since"); });
  it("a very tall picture is shown in parts, where something is marked", () => {
    const tall = review(); tall.material.shots = [{ id: "S1", device: "picture", width: 375, height: 9000, at: "top" }]; tall.takes = [{ member: "ui", verdict: "v", points: [p({ spot: { ...box, y: 0.02, h: 0.01 } }), p({ spot: { ...box, y: 0.7, h: 0.01 } }), p({ spot: { ...box, y: 0.71, h: 0.01 } })] }]; tall.advice!.ranked = ["ui 1", "ui 2", "ui 3"]; delete tall.advice!.same;
    const h = E.councilHtml(tall, { picture }), shown = h.slice(h.indexOf("On the pictures"), h.indexOf("Where they disagree</h2>")); expect(count(shown, "dc-frame dc-part")).toBe(2); expect(count(shown, "class=dc-pin")).toBe(3);
  });
  it("tells what became of the review before, and keeps bolder ideas and rivals in parts of their own", () => {
    const more = review({ compared: { uuid: "u", title: "Ember", date: 0, fresh: [], points: [{ ref: "ui 1", title: "Old one", now: "worse", seen: "It is smaller now.", shot: "S1" }] } }); more.advice!.bolder = [{ idea: "By scent", costs: "A week", risk: "One more step" }]; more.material.rivals = [{ id: "R1", url: "https://wick.example/", title: "", text: "" }]; more.takes[0]!.beside = [{ rival: "R1", does: "Scent first", idea: "Names on top" }];
    const h = E.councilHtml(more, { picture }); for (const x of ["Since the review before", "Worse", "It is smaller now.", "Bolder ideas", "A week", "How others do the same job", "wick.example"]) expect(h).toContain(x); expect(E.councilHtml(review())).not.toMatch(/Since the review before|Bolder ideas|How others/);
  });
  it("doesn't say what it is twice when that is its title", () => {
    const r = review(), under = (title: string) => E.councilHtml({ ...r, title }, { picture: () => undefined }).split("Web page").length - 1;
    expect(under("Something else")).toBe(under("Web page") - E.councilHtml({ ...r, title: "Zzz" }, { picture: () => undefined }).split("Zzz").length + 2);
  });
});
