// The panel on a website's page, on New test and on a report. Nothing here reaches the cloud.
import { costsOf } from "@/lib/costs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Interview, Run, Visit } from "@climbos/engine";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: Object.fromEntries(["visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ q: "", role: "member", mac: false, info: null as unknown, error: null as string | null, answers: {} as Record<string, unknown>, asked: [] as { fn: string; args: unknown }[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()),
  useData: (fn: string, args: unknown) => { if (args) at.asked.push({ fn, args }); return { data: args ? at.answers[fn] : undefined, error: args && at.error && fn === "panels.ofHost" ? new Error(at.error) : undefined }; },
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async () => true }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { staff: false } }) }));
// Dialogs draw in a portal, which a static render leaves out.
vi.mock("@/ui/kit", async (original) => ({ ...(await original<object>()), Sheet: ({ title, children, footer }: { title: string; children: React.ReactNode; footer: React.ReactNode }) => <form aria-label={title}>{children}{footer}</form> }));

const { blank, draft } = await import("./app"), { opened, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { CreatePanel, ProjectPanel } = await import("./panel-card"), { PanelChange } = await import("./panel-change");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const PANEL = { id: "p1", name: "Regulars", size: 20, at: Date.UTC(new Date().getUTCFullYear(), 11, 2, 12), tests: 3, last: 1, more: false };
const HOST = "larkfield.example", site = { host: HOST, archived: false, latest: { date: 1 } };
beforeEach(() => { Object.assign(at, { role: "member", mac: false, info: null, error: null, asked: [], answers: { "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "credits.balance": { balance: 5_000_000 }, "projects.list": [site], "panels.ofHost": null } }); draft.now = blank(); });

describe("the panel on a website’s page", () => {
  const card = () => text(renderToStaticMarkup(<ProjectPanel team={"t1" as never} host={HOST} />));
  test("offers to make one, to those who may", () => {
    expect(card()).toContain("A fixed group of people who see every test of this website and remember the earlier ones.");
    expect(card()).toContain("Create a panel");
    at.role = "viewer";
    expect(card()).not.toContain("Create a panel");
  });
  test("says how big it is, what it did, and how many remember a visit", () => {
    Object.assign(at.answers, { "panels.ofHost": PANEL, "panels.remember": 14 });
    const s = card();
    expect(s).toContain("20 people · 3 tests since December 2");
    expect(s).toContain("14 of 20 remember an earlier visit. A test that climbOS ended by itself leaves no memories.");
    expect(s).toContain("Test with the panel");
    expect(s).toContain("Retire panel");
    at.answers["panels.ofHost"] = { ...PANEL, more: true };
    expect(card()).toContain("20 people · more than 3 tests since December 2");
    at.answers["panels.ofHost"] = { ...PANEL, tests: 0, last: null };
    expect(card()).toContain("20 people · no tests yet");
    expect(card()).not.toContain("leaves no memories");
  });
  test("a viewer reads it, can’t use or retire it, and isn’t asked for its memories", () => {
    at.role = "viewer"; at.answers["panels.ofHost"] = PANEL;
    const s = card();
    expect(s).toContain("20 people · 3 tests since December 2");
    expect(s).not.toMatch(/Test with the panel|Retire panel/);
    expect(at.asked.map((a) => a.fn)).not.toContain("panels.remember");
  });
  test("the sheet starts at 20 people and can’t be sent outside 5 to 30, or without a name", () => {
    const sheet = (from: object = {}) => renderToStaticMarkup(<CreatePanel team={"t1" as never} host={HOST} onClose={() => {}} from={{ name: "Regulars", ...from }} />), create = (out: string) => out.match(/<button[^>]*type="submit"[^>]*>/)![0];
    expect(sheet()).toContain('value="20"');
    expect(text(sheet())).toContain("They stay the same people for as long as the panel lasts.");
    expect(create(sheet())).not.toMatch(/disabled=/);
    for (const from of [{ size: 4 }, { size: 31 }, { name: " " }]) expect(create(sheet(from)), JSON.stringify(from)).toMatch(/disabled=/);
  });
});

describe("New test", () => {
  // Who takes part is the second step; the kinds of test are the first, and Confirm findings is under More options of the third.
  const page = (step = 2) => { at.q = `step=${step}`; return renderToStaticMarkup(<NewTest />); }, mine = (more: object = {}) => ({ ...blank(), address: `https://${HOST}`, ...more });
  test("asks who tests it only when the website has a panel", () => {
    draft.now = mine();
    expect(page()).not.toContain("Who tests it");
    at.answers["panels.ofHost"] = PANEL;
    expect(page()).toContain("Who tests it");
    expect(page(1)).toContain("Quick check");
    draft.now = mine({ address: "https://never-tested.example" });
    expect(page()).not.toContain("Who tests it");
  });
  test("the panel takes the place of the group, the count, Quick check and Confirm findings", () => {
    at.answers["panels.ofHost"] = PANEL; draft.now = mine({ panel: "p1" });
    const out = page(), s = text(out);
    expect(s).toContain(`The 20 people of Regulars. They remember the earlier tests of ${HOST}.`);
    opened.options = true;
    expect(out + page(1) + page(3)).not.toMatch(/Quick check|aria-label="Who visits"|aria-label="Number of visitors"|aria-label="Confirm findings"/);
    opened.options = null;
    expect(s).toContain("20 from Regulars");
    expect(s).not.toContain("know what is being tested");
    at.answers["panels.ofHost"] = { ...PANEL, tests: 0, last: null };
    expect(text(page())).toContain(`The 20 people of Regulars. They will remember this one in later tests of ${HOST}.`);
    expect(text(page())).not.toContain("They remember the earlier tests");
  });
  test("says that noticing an ad, a post or a banner can’t be compared with a first test", () => {
    at.answers["panels.ofHost"] = PANEL;
    for (const [type, noun] of [["socialAd", "ad"], ["socialPost", "post"], ["banner", "banner ad"]] as const) {
      draft.now = { ...pickType(blank(), type), address: HOST, panel: "p1" };
      expect(text(page()), type).toMatch(new RegExp(`People who saw an earlier [a-z ]*${noun} know what is being tested, so how many notice this one can’t be compared with a first test\\.`));
    }
  });
  test("on a Mac whose app can’t play panels it says why, and a group tests it", () => {
    at.answers["panels.ofHost"] = PANEL; Object.assign(at, { mac: true, info: { social: true } });
    draft.now = mine({ panel: "p1", place: "mac" });
    const NEEDS = "This Mac can’t play panel tests yet. Update climbOS, or run the test on climbOS servers.";
    at.info = { pages: true };
    expect(text(page())).toContain(NEEDS);
    expect(page()).toContain('aria-label="Who visits"');
    at.info = { pages: true, panels: true };
    expect(text(page())).not.toContain(NEEDS);
    expect(text(page())).toContain("20 from Regulars");
  });
  test("a comparison or a schedule uses a group, and says so", () => {
    at.answers["panels.ofHost"] = PANEL;
    for (const more of [{ kind: "competitor" }, { repeat: "week" }]) {
      draft.now = mine({ panel: "p1", ...more });
      expect(text(page())).toContain("The panel plays one test at a time, started now.");
      expect(page()).toContain('aria-label="Who visits"');
    }
  });
  test("a panel that is gone is said, and one still being looked up holds Start", () => {
    draft.now = mine({ panel: "p1" });
    expect(text(page())).toContain(`${HOST} has no panel, so a group tests it.`);
    at.answers["panels.ofHost"] = undefined;
    expect(text(page())).toContain("Looking up the panel.");
    // Without an answer the person can go on with a group.
    at.error = "climbOS couldn’t be reached.";
    expect(text(page())).toContain("climbOS couldn’t be reached. Use a group instead");
  });
});

describe("what changed, on a report", () => {
  const base = example.run.visits.find((v) => v.interview)!, visit = (n: number, said: Partial<Interview>): Visit => ({ ...base, id: `V0${n}`, persona: { ...base.persona, id: `p${n}`, name: `Person ${n}` }, status: { finished: {} }, interview: { ...base.interview!, ease: 3, trust: 3, intent: "no", ...said } });
  const run = (visits: Visit[], remembers?: Record<string, string[]>): Run => ({ ...example.run, visits, setup: { ...example.run.setup, personas: visits.map((v) => v.persona), ...(remembers ? { remembers } : {}) } });
  const before = run([1, 2, 3].map((n) => visit(n, {})), {}), after = run([visit(1, { ease: 5, trust: 5, intent: "act_now" }), visit(2, { ease: 4 }), visit(3, { ease: 2 })], { p1: ["Once."], p2: ["Once."] });
  const shown = (r: Run) => renderToStaticMarkup(<PanelChange run={r} uuid="new" />);
  const stored = (r: Run) => ({ uuid: "old", date: 1, body: JSON.stringify({ ...r, visits: [] }), visits: r.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
  test("counts who found it easier, person by person, and leads to the earlier report", () => {
    Object.assign(at.answers, { "panels.previous": "old", "runs.get": stored(before) });
    const out = shown(after), s = text(out);
    expect(s).toContain("Since last time");
    expect(s).toContain("2 of 3 found it easier, 1 harder");
    expect(s).toContain("2 of 3 people remembered an earlier visit.");
    expect(s).toContain("Would act now 0 of 3 1 of 3");
    expect(s).toContain("Person 2");
    expect(out).toContain('href="/app/tests/old"');
    expect(out).toContain(".rf-table{");
  });
  test("a test with none before it says so, and a test without a panel shows nothing", () => {
    at.answers["panels.previous"] = null;
    expect(text(shown(before))).toContain("There is no earlier test of this kind to compare with.");
    at.asked.length = 0;
    expect(shown(run([visit(1, {})]))).toBe("");
    expect(at.asked).toEqual([]);
  });
  test("a test with a trial condition isn’t compared, and nothing is looked up for it", () => {
    at.asked.length = 0;
    expect(text(shown({ ...after, setup: { ...after.setup, condition: "slow" } }))).toContain("A test with a trial condition isn’t compared with others.");
    expect(at.asked).toEqual([]);
  });
  test("an ad nobody noticed both times says that", () => {
    const ad = (r: Run): Run => ({ ...r, setup: { ...r.setup, subject: { type: "socialAd", title: "Pots", files: [], fields: {} } } });
    Object.assign(at.answers, { "panels.previous": "old", "runs.get": stored(ad(run([visit(9, {})], {}))) });
    expect(text(shown(ad(after)))).toContain("Nobody noticed it both times, so there is nothing to compare.");
  });
  test("says so when nobody finished both", () => {
    Object.assign(at.answers, { "panels.previous": "old", "runs.get": stored(run([visit(9, {})], {})) });
    expect(text(shown(after))).toContain("Nobody finished both tests, so there is nothing to compare.");
  });
});
