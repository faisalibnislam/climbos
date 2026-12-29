// @vitest-environment happy-dom
import type { SubjectType } from "@climbos/engine";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(""), usePathname: () => "/app/new" }));
const { draw, clear, said, find, click } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team } = await import("./audit.fixture");
const { SuggestedAudiences, useSuggestion } = await import("./new-test-suggest");

const answer = { offers: "Offers a Greek prayer", picks: [{ id: "g1", why: "Often order for family" }], fresh: { name: "Greek families", who: "They grew up with it.", why: "The closest match" }, about: "", tested: { g1: 2 }, traffic: false };
let sets = [{ id: "g1", name: "Seniors", people: [1, 2, 3] }], n = 0, chosen: string[] = [], made: string[] = [];
const Shown = ({ host, on = true, type = "website" }: { host: string; on?: boolean; type?: SubjectType }) => { const of = { host, type, url: `https://${host}/` }, { got, ask } = useSuggestion("t1" as never, of, on); return <SuggestedAudiences team={"t1" as never} of={of} got={got} ask={ask} sets={sets} chosen={chosen} onChoose={(id) => chosen.push(id)} onMade={(id) => { made.push(id); }} cost={(c) => c * 0.02} many="visitors" />; };
/** Each test has a website of its own, since what was suggested stays while the app is open. */
const show = async (on = true) => { const host = `site${++n}.com`; await draw(<Team role="member"><Shown host={host} on={on} /></Team>); await wait(); return host; };
beforeEach(() => { server.asked = []; sets = [{ id: "g1", name: "Seniors", people: [1, 2, 3] }]; chosen = []; made = []; server.answer = (fn) => (fn === "people.suggest" ? answer : fn === "people.write" ? { people: [{ name: "Ann" }] } : null); });
afterEach(clear);

test("asks once for a website and offers the groups with a reason", async () => {
  const host = await show();
  expect(askedFor("people.suggest")).toEqual([expect.objectContaining({ host, type: "website" })]);
  for (const w of ["Offers a Greek prayer", "Seniors", "Often order for family", "3 people, tested before", "Greek families", "The closest match", "They grew up with it."]) expect(said()).toContain(w);
  await click("button", "Use: Seniors"); expect(chosen).toEqual(["g1"]);
  await clear(); await draw(<Team role="member"><Shown host={host} /></Team>); await wait();
  expect(askedFor("people.suggest")).toHaveLength(1);
});
test("asks nothing until it may", async () => { await show(false); expect(askedFor("people.suggest")).toHaveLength(0); });
test("the new group is written only when asked, says its price first, and is then used", async () => {
  await show(); expect(said()).toMatch(/About \d+ credits to write them/); expect(askedFor("people.write")).toHaveLength(0);
  await click("button", /Write 25 people/); await wait();
  expect(askedFor("people.write")).toEqual([expect.objectContaining({ audience: "They grew up with it.", count: 25 })]);
  const id = (askedFor("people.save")[0] as { id: string }).id;
  expect(askedFor("people.save")).toEqual([expect.objectContaining({ name: "Greek families" })]);
  expect(askedFor("people.suggested")).toEqual([expect.objectContaining({ id })]); expect(made).toEqual([id]);
});
test("a save that fails doesn't write and charge twice", async () => {
  const was = server.answer; server.answer = (fn, a) => (fn === "people.save" ? refuse("Try again.", "server") : was(fn, a));
  await show(); await click("button", /Write 25 people/); await wait(); expect(said()).toContain("Try again.");
  server.answer = was; await click("button", /Write 25 people/); await wait();
  expect([askedFor("people.write").length, made.length]).toEqual([1, 1]);
});
test("a website that can't be read, and an error, both say what to do", async () => {
  server.answer = () => ({ unread: true, about: "" }); await show(); expect(said()).toContain("Say who your customers are below"); await clear();
  server.answer = () => refuse("This team has no credits left.", "credit"); await show(); expect(said()).toContain("This team has no credits left."); expect(find("button", "Try again")).toBeDefined();
});
test("the question fits what is tested: nobody has customers for a private message", async () => {
  for (const [type, question, example] of [["website", "Who are your customers?", "parents in Texas"], ["message", "Who is the message for?", "grandparents"], ["invitation", "Who is invited?", "school friends"], ["speech", "Who will hear it?", "wedding guests"], ["cv", "Who decides about the job?", "bakeries"], ["jobPost", "Who should apply?", "bakers"], ["fundraiser", "Who do you ask for help?", "neighbors"], ["story", "Who is it made for?", "crime stories"], ["socialAd", "Who are your customers?", "parents in Texas"]] as const) {
    await draw(<Team role="member"><Shown host={`${type}.example`} type={type} /></Team>); await wait(); expect([type, said().includes(question)]).toEqual([type, true]); expect(document.querySelector("#customers")!.getAttribute("placeholder")).toContain(example); if (question !== "Who are your customers?") expect(said()).not.toContain("your customers"); await clear();
  }
});
