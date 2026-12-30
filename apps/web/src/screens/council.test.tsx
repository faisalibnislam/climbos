// @vitest-environment happy-dom
// The Design council on screen: its home, its lists, who sits in it, and the form with its three steps. The server is a pretend one.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said, type } from "./dom.fixture";

vi.mock("server-only", () => ({}));
const nav = { path: "/app/council", q: "", pushed: [] as string[] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.q) }));
const { server, askedFor, refuse, Team, wait } = await import("./audit.fixture"), { councilRow, usual } = await import("./council.fixture"), { MEMBERS } = await import("@climbos/engine/council-parts");
const { CouncilHome, CouncilReviews } = await import("./council"), { CouncilWho } = await import("./council-who"), { NewCouncil, fitted, minutesSaid } = await import("./council-new"), { blankCouncil, councilDraft } = await import("@/lib/council-draft"), { CouncilProjects } = await import("./council-list");
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let n = 0, team = "", role = "member";
const answers = (more: Record<string, (a: Any) => unknown> = {}) => { server.answer = (fn, a) => ({ ...usual, ...more })[fn]?.(a) ?? null; };
const show = async (node: React.ReactElement) => { await draw(<Team key={`${team}${role}`} team={team} role={role}>{node}</Team>); await wait(); };
const area = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
/** Enter, and then the page as Next draws it for the address the form went to. */
const submit = async () => { await act(async () => { document.querySelector("form")!.requestSubmit(); }); nav.q = location.search.slice(1); await show(<NewCouncil />); };
const seated = () => [...document.querySelectorAll('[aria-label="Who sits"] li')].map((e) => MEMBERS.find((m) => e.textContent!.includes(m.name))!.id);
// Each test has a team of its own, so nothing that is kept from the last one answers here.
beforeEach(() => { team = `t${++n}`; role = "member"; server.asked = []; answers(); Object.assign(nav, { path: "/app/council", q: "", pushed: [] }); sessionStorage.clear(); councilDraft.reset(); history.replaceState(null, "", "/app/council/new"); });
afterEach(clear);

describe("home and lists", () => {
  test("Home says what it is in two sentences and starts a review, before there is any", async () => {
    await show(<CouncilHome />); expect(document.querySelector("[data-what]")!.textContent!.match(/[.](\s|$)/g)).toHaveLength(2); expect(document.querySelector('main a[href="/app/council/new"], a[href="/app/council/new"]')!.textContent).toContain("Start a review"); expect(said()).toContain("Simulated"); expect(said()).toContain("No reviews yet");
  });
  test("Home shows the last five, each with its verdict in words and what to do first, and leads to the rest", async () => {
    answers({ "council.list": () => ({ reviews: Array.from({ length: 7 }, (_, k) => councilRow({ uuid: `c${k}`, title: `Page ${k}` })), cursor: null }) }); await show(<CouncilHome />);
    expect(said()).toContain("Revise. Make the price readable"); expect(said()).toContain("Page 4"); expect(said()).not.toContain("Page 5"); expect(document.querySelector('a[href="/app/council/reviews"]')).toBeTruthy(); expect(document.querySelector('a[href="/app/council/reviews/c0"]')).toBeTruthy();
  });
  test("a row says how far one at work is, that one stopped, and how much is done", async () => {
    answers({ "council.list": () => ({ reviews: [councilRow({ uuid: "a", status: "working", answered: 1, first: null, verdict: null }), councilRow({ uuid: "b", status: "stopped", first: null, verdict: null }), councilRow({ uuid: "c", points: { of: 5, done: 2, later: 0, no: 1 } })], cursor: null }) }); await show(<CouncilReviews />);
    expect(said()).toContain("1 of 3 members have judged"); expect(said()).toContain("Stopped before it was done"); expect(said()).toContain("2 done");
  });
  test("older reviews come when they are asked for", async () => {
    answers({ "council.list": (a) => (a.cursor ? { reviews: [councilRow({ uuid: "old", title: "Old one" })], cursor: null } : { reviews: [councilRow()], cursor: "k" }) }); await show(<CouncilReviews />); expect(said()).not.toContain("Old one"); await click("button", "Show older reviews"); await wait(); expect(said()).toContain("Old one"); expect(find("button", "Show older reviews")).toBeUndefined();
  });
  test("one project's reviews have a page of their own, which the sidebar leads to", async () => {
    answers({ "council.list": () => ({ reviews: [councilRow(), councilRow({ uuid: "x", host: "~abcdefghijkl", project: "Spring sale" })], cursor: null }) }); await show(<CouncilProjects find="" />); expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/app/council/reviews?project=ember.example", "/app/council/reviews?project=~abcdefghijkl"]);
    nav.q = "project=~abcdefghijkl"; await show(<CouncilReviews />); expect(askedFor("council.list").at(-1)).toMatchObject({ host: "~abcdefghijkl" }); expect(document.querySelector("h1")!.textContent).toBe("Spring sale");
  });
  test("a viewer isn't offered to start one, on Home or in the empty list", async () => { role = "viewer"; for (const page of [<CouncilHome key="h" />, <CouncilReviews key="r" />]) { await show(page); expect(said()).toContain("No reviews yet"); expect(document.querySelector('a[href="/app/council/new"]')).toBeNull(); } });
  test("while the council is closed for a team, Home says that and nothing else", async () => { const says = "The Design council isn’t open for this team yet."; answers({ "council.list": () => refuse(says, "forbidden") }); await show(<CouncilHome />); expect(said()).toContain(says); expect(document.querySelector('a[href="/app/council/new"]')).toBeNull(); expect(said()).not.toMatch(/Show five designers|No reviews yet|is simulated: its members/); });
  test("a list that can't be read says why", async () => { answers({ "council.list": () => refuse("The Design council isn’t open for this team yet.") }); await show(<CouncilReviews />); expect(said()).toContain("isn’t open for this team yet"); });
});

describe("who is in the council", () => {
  test("ten faces, each simulated and each with a profile that says who they are", async () => {
    await show(<CouncilWho />); for (const m of MEMBERS) { expect(find("button", `${m.name}, ${m.title}`)).toBeTruthy(); expect(document.querySelector(`img[src="/council/${m.id}.webp"]`)).toBeTruthy(); } expect(said()).toMatch(/simulated/i);
    find("button", "Lars Henriksen, Design Systems Lead")!.focus(); await click("button", "Lars Henriksen, Design Systems Lead"); const lars = MEMBERS.find((m) => m.id === "systems")!, t = document.querySelector("[role=dialog]")!.textContent!; for (const x of [lars.past, lars.temper, lars.holds, lars.dislikes, ...lars.asks, "15 years", "Simulated member"]) expect(t).toContain(x);
    await click("button", "Done"); await wait(300); expect(document.querySelector("[role=dialog]")).toBeNull(); expect(document.activeElement).toBe(find("button", "Lars Henriksen, Design Systems Lead"));
  });
});

describe("a new review", () => {
  const pic = (key: string, x: Any = {}) => ({ key, name: `${key}.png`, mime: "image/png", size: 9, progress: 1, id: `as-${key}`, ...x });
  test("an address is enough: five sit, the price and the time are said, and it starts", async () => {
    await show(<NewCouncil />); await type("Web address", "ember.example"); await submit(); expect(seated()).toEqual(["product", "web", "ui", "writing", "access"]); expect(said()).toContain("Helena Brandt"); expect(said()).toContain("Principal Product Designer"); expect(said()).toContain("Looks at whether people find where to start");
    await submit(); await wait(700); expect(said()).toContain("About 55 credits"); expect(said()).toContain("3 to 5 minutes"); await click("button", "Start review"); await wait();
    const [sent] = askedFor("council.start") as Any[]; expect(sent).toMatchObject({ team, ask: { kind: "page", url: "https://ember.example", about: { who: "", task: "" }, freedom: "keep" }, members: ["product", "web", "ui", "writing", "access"] }); expect(sent!.uuid).toMatch(/^[\w-]{36}$/); expect(sent!.ask).not.toHaveProperty("draft"); expect(nav.pushed).toEqual([`/app/council/reviews/${sent!.uuid}`]); expect(councilDraft.now()).toEqual(blankCouncil());
  });
  test("without an address it says what is missing and stays", async () => { await show(<NewCouncil />); await submit(); expect(said()).toContain("Type the page’s address"); expect(seated()).toEqual([]); });
  test("a walk asks once what people should get done, and says where the guide stops", async () => {
    await show(<NewCouncil />); await click("radio", /A task to walk through/); expect(said()).toContain("stops before it pays, sends or signs up"); await type("Web address", "ember.example"); await submit(); expect(said()).toContain("Say what the guide should do"); await area("What should the guide do?", "Buy a candle"); await submit(); expect(seated()).toEqual(["product", "interaction", "research", "writing", "access"]);
    nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ kind: "flow", task: "Buy a candle", about: { task: "Buy a candle" } });
  });
  test("who it is for comes from the business brief, and what somebody types stands instead", async () => {
    answers({ "briefs.get": () => ({ brief: { sells: { text: "Candles", by: "person" }, for: { text: "People who buy presents.", by: "person" }, goal: { text: "Order a candle.", by: "person" } } }) }); councilDraft.change((d) => ({ ...d, url: "ember.example" })); await show(<NewCouncil />); await wait(700);
    const who = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Who is it for?"]')!.value; expect(who()).toBe("People who buy presents."); expect(said()).toContain("From the business brief"); await area("Who is it for?", "Florists"); expect(who()).toBe("Florists");
    nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ about: { who: "Florists", task: "Order a candle." } }); expect((askedFor("council.start")[0] as Any).ask).not.toHaveProperty("background");
  });
  test("the business brief can be left out, and then nothing of it goes along", async () => {
    answers({ "briefs.get": () => ({ brief: { for: { text: "People who buy presents.", by: "person" } } }) }); councilDraft.change((d) => ({ ...d, url: "ember.example" })); await show(<NewCouncil />); await wait(700); await click("switch", "Use the business brief of ember.example"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ background: "", about: { who: "" } });
  });
  test("one that comes after another says so, and is held against it only while it is about the same", async () => {
    const follows = { uuid: "c1", title: "First look", date: 1, kind: "page" as const, url: "https://www.ember.example/a" }; councilDraft.change((d) => ({ ...d, url: "ember.example/a/", follows })); await show(<NewCouncil />); expect(said()).toContain("This comes after First look"); nav.q = "step=3"; await show(<NewCouncil />); await wait(700); expect(askedFor("council.cost").at(-1)).toMatchObject({ follows: true }); await click("button", "Start review"); await wait(); expect(askedFor("council.start")[0]).toMatchObject({ follows: "c1" });
    councilDraft.change((d) => ({ ...d, url: "ember.example/b", follows })); nav.q = ""; await show(<NewCouncil />); expect(said()).toContain("about something else"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); await wait(); expect(askedFor("council.start")[1]).not.toHaveProperty("follows");
    councilDraft.change((d) => ({ ...d, url: "ember.example/a", follows })); nav.q = ""; await show(<NewCouncil />); await click("button", "Don’t compare"); expect(councilDraft.now().follows).toBeNull();
  });
  test("rivals and a draft stand under more, which says what was set there", async () => {
    councilDraft.change((d) => ({ ...d, url: "ember.example" })); await show(<NewCouncil />); expect(find("switch", "It’s a draft")).toBeUndefined(); await click("button", /^More/); await click("switch", "It’s a draft"); await click("button", "Add a rival"); await type("Rival 1", "ember.example/x"); await submit(); expect(said()).toContain("ember.example is your own website");
    await type("Rival 1", "wick.example"); await submit(); expect(seated()).toContain("research"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ draft: true, rivals: ["https://wick.example"] });
  });
  test("a prototype needs a link, and the device it is made for goes with it", async () => { await show(<NewCouncil />); await click("radio", /Prototype link/); expect(said()).toContain("anyone with the link"); await type("Link to the prototype", "figma.com/proto/x"); await click("radio", "Computer"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ kind: "prototype", url: "https://figma.com/proto/x", device: "desktop" }); });
  test("pictures go along by their numbers, and one that failed holds the start up", async () => {
    councilDraft.change((d) => ({ ...d, kind: "pictures", of: "logo", pictures: [pic("a"), pic("b", { id: undefined, error: "Lost." })] })); await show(<NewCouncil />); expect(said()).toContain("Up to 10 pictures"); await submit(); expect(said()).toContain("Try the picture that didn’t upload again");
    await act(async () => councilDraft.change((d) => ({ ...d, pictures: [pic("a"), pic("b")] }))); await submit(); expect(seated()).toEqual(["brand", "art", "ui", "systems", "access"]); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect(askedFor("council.start")[0]).toMatchObject({ ask: { kind: "pictures", of: "logo", count: 2 }, pictures: ["as-a", "as-b"] });
  });
  test("a social post takes its place, its slides and its caption, and gets the five who fit it", async () => {
    await show(<NewCouncil />); expect(all("radio").slice(0, 6).map((e) => e.querySelector("span.font-medium")?.textContent)).toEqual(["Web page", "A task to walk through", "Social media post", "Digital ad", "Pictures", "Prototype link"]); await click("radio", /^Social media post/); expect(said()).toContain("Up to 10. The slides of a post in their order. For a video, its cover and a few frames."); await submit(); expect(said()).toContain("Add a picture of the post"); expect(document.querySelector('textarea[aria-label="Headline"]')).toBeNull();
    await act(async () => councilDraft.change((d) => ({ ...d, pictures: [pic("a"), pic("b")] }))); await area("Caption", "Four candles."); await submit(); expect(seated()).toEqual(["art", "brand", "writing", "research", "access"]); nav.q = "step=3"; await show(<NewCouncil />); expect(said()).toContain("Four candles."); expect(said()).toContain("Instagram"); await click("button", "Start review");
    expect(askedFor("council.start")[0]).toMatchObject({ ask: { kind: "pictures", of: "social", count: 2, post: { where: "instagram", text: "Four candles." } }, pictures: ["as-a", "as-b"] }); expect((askedFor("council.start")[0] as Any).ask.post).not.toHaveProperty("headline");
  });
  test("an ad takes a main text, a headline and a button, none of them needed, at places that take ads", async () => {
    councilDraft.change((d) => ({ ...d, kind: "ad", pictures: [pic("a")] })); await show(<NewCouncil />); expect(document.querySelector('[aria-label="Where will it appear?"]')!.textContent).toBe("Facebook and Instagram"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask).toMatchObject({ of: "ad", post: { where: "meta", text: "" } }); await wait();
    councilDraft.change((d) => ({ ...d, kind: "ad", pictures: [pic("a")] })); nav.q = ""; await show(<NewCouncil />); await area("Main text", "By Thursday."); await area("Headline", "Light"); await type("Button", "Shop now"); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); expect((askedFor("council.start")[1] as Any).ask.post).toEqual({ where: "meta", text: "By Thursday.", headline: "Light", button: "Shop now" });
  });
  test("words that are too long hold the start up", async () => { councilDraft.change((d) => ({ ...d, kind: "social", pictures: [pic("a")], post: { ...d.post, text: "x".repeat(5001) } })); await show(<NewCouncil />); await submit(); expect(said()).toContain("Keep the caption under 5,000 characters"); });
  test("a post is there again after the page is loaded once more", async () => { await show(<NewCouncil />); await click("radio", /^Social media post/); await area("Caption", "Four candles."); await clear(); councilDraft.reset(); await show(<NewCouncil />); expect(find("radio", /^Social media post/)!.getAttribute("aria-checked")).toBe("true"); expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Caption"]')!.value).toBe("Four candles."); });
  test("members can be taken out, added and swapped, three to ten, and the usual five come back", async () => {
    councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=2"; await show(<NewCouncil />); await click("button", "Take Helena Brandt out"); await click("button", "Take Priya Chandran out"); expect(seated()).toEqual(["ui", "writing", "access"]); expect(find("button", "Take Mateo Ferrer out")!.getAttribute("aria-disabled")).toBe("true"); await click("button", "Take Mateo Ferrer out"); expect(seated()).toHaveLength(3); expect(said()).toContain("Three is the least");
    await click("button", "Add Jonas Albrecht"); expect(seated()).toContain("brand"); expect(said()).toContain("4 members"); await click("button", "Use the suggested five"); expect(seated()).toEqual(["product", "web", "ui", "writing", "access"]);
    const { pick } = await import("./audit.fixture"); await pick("Swap Mateo Ferrer", /Camille Laurent/ as never); expect(seated()).toEqual(["product", "web", "art", "writing", "access"]);
  });
  test("after somebody is taken out the keyboard is still among the members", async () => { councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=2"; await show(<NewCouncil />); await click("button", "Take Helena Brandt out"); await wait(80); expect(document.activeElement).not.toBe(document.body); expect(document.activeElement!.getAttribute("aria-label")).toMatch(/^Take .* out$/); });
  test("suggestions keep the design unless the switch allows bolder ideas", async () => { councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=3"; await show(<NewCouncil />); expect(said()).toContain("Every suggestion keeps your look"); await click("switch", "Allow bolder ideas"); await click("button", "Start review"); expect((askedFor("council.start")[0] as Any).ask.freedom).toBe("bolder"); });
  test("what was filled in stays on the screen until the review opens", async () => {
    councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); await wait();
    expect(councilDraft.now()).toEqual(blankCouncil()); expect(said()).toContain("ember.example"); expect(said()).not.toContain("Nothing added yet"); expect(said()).not.toContain("Type the page’s address"); await click("button", "Starting…"); expect(askedFor("council.start")).toHaveLength(1);
  });
  test("a team with fewer credits than it takes hears so before it starts, and may start all the same", async () => {
    const short = "The team has 30 credits, so this review will probably stop halfway. What was said by then is kept."; councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=3";
    answers({ "credits.balance": () => ({ balance: 300_000, held: 0 }) }); await show(<NewCouncil />); await wait(700); expect(said()).toContain(short); expect((find("button", "Start review") as HTMLButtonElement).disabled).toBe(false);
    team += "d"; councilDraft.change((d) => ({ ...d, url: "ember.example" })); answers({ "credits.balance": () => ({ balance: 9_000_000, held: 0 }) }); await show(<NewCouncil />); await wait(700); expect(said()).not.toContain("stop halfway");
  });
  test("a failed start keeps everything and asks again with the same number", async () => {
    answers({ "council.start": () => refuse("That didn’t work.") }); councilDraft.change((d) => ({ ...d, url: "ember.example" })); nav.q = "step=3"; await show(<NewCouncil />); await click("button", "Start review"); await wait(); expect(said()).toContain("That didn’t work."); expect(councilDraft.now().url).toBe("ember.example"); answers(); await click("button", "Start review"); await wait(); const ids = askedFor("council.start").map((a) => a.uuid); expect(ids[0]).toBe(ids[1]);
  });
  test("what was typed is there after the page is loaded again, for this person and team alone", async () => {
    await show(<NewCouncil />); await type("Web address", "ember.example"); await area("Who is it for?", "Florists"); await clear(); councilDraft.reset(); await show(<NewCouncil />); expect(document.querySelector<HTMLInputElement>('input[aria-label="Web address"]')!.value).toBe("ember.example"); expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Florists");
    await clear(); councilDraft.reset(); team = `${team}b`; await show(<NewCouncil />); expect(document.querySelector<HTMLInputElement>('input[aria-label="Web address"]')!.value).toBe("");
  });
  test("a viewer is told who can start one, and a team without credits why not", async () => { role = "viewer"; await show(<NewCouncil />); expect(said()).toContain("Ask a member"); expect(document.querySelector("form")).toBeNull(); role = "member"; team += "c"; answers({ "credits.balance": () => ({ balance: 0, held: 0 }) }); await show(<NewCouncil />); expect(said()).toContain("no credits left"); });
  test("a long line of a brief is cut at a sentence or a word, and a time is never less than a minute", () => { expect(fitted("One. Two words here", 12)).toBe("One. Two"); expect(fitted("People who buy. And more of them", 20)).toBe("People who buy."); expect(fitted("short", 20)).toBe("short"); expect(minutesSaid([10, 40])).toBe("About 1 minute"); expect(minutesSaid([150, 270])).toBe("3 to 5 minutes"); });
  test("no part of it is one of the browser's own controls", async () => { await show(<NewCouncil />); expect(document.querySelectorAll("select,input[type=checkbox],input[type=radio],input[type=range]")).toHaveLength(0); expect(all("radio").length).toBeGreaterThan(3); });
});

test("the bell leads to the point that somebody was given, and not only to its review", async () => {
  const { Bell } = await import("./comments"); answers({ "comments.inbox": () => ({ unread: 1, items: [{ id: "n", kind: "point", at: 1, read: true, uuid: "c1", host: "", review: "ember.example", thread: "", anchor: { kind: "point", key: "ui 2" }, study: null, search: null, count: 0, by: { name: "Ann", picture: null }, text: "The price", href: "/app/council/reviews/c1" }] }) });
  await show(<Bell />); await click("button", /^Notifications/); await wait(80); await click("button", /gave you a point to change/); expect(nav.pushed).toEqual(["/app/council/reviews/c1?point=ui-2"]);
});
