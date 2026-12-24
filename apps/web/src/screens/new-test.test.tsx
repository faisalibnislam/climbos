// The whole New test page: what it says beside Start, and when a search ad's landing page is tested. Nothing here reaches the cloud.
import { costsOf } from "@/lib/costs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: Object.fromEntries(["visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ q: "", role: "owner", mac: false, info: null as unknown, error: null as string | null, busy: false, sets: undefined as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()),
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "credits.balance": { balance: 5_000_000 }, "runs.sets": at.sets } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: at.busy, error: at.error, setError: () => {}, act: async () => true }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { staff: false } }) }));
const { blank, draft } = await import("./app"), { opened, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { AdForm } = await import("./new-test-ad"), { adShare, writingCost } = await import("@/lib/ad-limits"), { personas } = await import("@climbos/engine"), { limitSaid, rounded } = await import("@/lib/format"), { confirmCost, siteCost } = await import("@/lib/more-cost");

const page = (step: 1 | 2 | 3 = 1) => { at.q = step === 1 ? "" : `step=${step}`; return renderToStaticMarkup(<NewTest />); };
/** What stands beside the button, on every step: what is still missing. */
const beside = (out: string) => out.match(/id="new-test-why"[^>]*>(.*?)<\/div>/)![1]!;
/** The one button of the bar: Next, and Start on the last step. */
const button = (out: string) => { const [, how, name] = out.match(/<button([^>]*aria-describedby="new-test-why"[^>]*)>(.*?)<\/button>/)!; return [name!.replace(/<[^>]+>/g, ""), / disabled=""/.test(how!) ? "off" : "on"]; };
const AD = { type: "searchAd" as const, title: "emergency plumber", text: "", files: [], fields: { headlines: "One\nTwo\nThree", descriptions: "One\nTwo", finalUrl: "larkfield.example" } };
const landingSwitch = (out: string) => out.match(/<[^>]*aria-label="Then test the landing page"[^>]*>/)![0];
beforeEach(() => { Object.assign(at, { q: "", role: "owner", mac: false, info: null, error: null, busy: false, sets: undefined }); draft.now = blank(); });

describe("why Start is grey", () => {
  test("is said beside it on every step, for every type of test", () => {
    for (const step of [1, 2, 3] as const) { expect(beside(page(step))).toContain("Type the website’s address."); expect(button(page(step))).toEqual(step < 3 ? ["Next", "on"] : ["Start test", "off"]); }
    draft.now = pickType(blank(), "newsletter");
    expect(beside(page())).toContain("Add the subject line.");
    draft.now = pickType(blank(), "searchAd");
    expect(beside(page())).toContain("Type the search term.");
  });
  test("isn't said when Start works, or when a start was refused", () => {
    draft.now = { ...blank(), address: "https://shop.com" };
    for (const step of [1, 2, 3] as const) { expect(beside(page(step))).toBe(""); expect(button(page(step))).toEqual([step < 3 ? "Next" : "Start test", "on"]); }
    draft.now = blank(); at.error = "This team has no credit.";
    expect(page()).toContain("This team has no credit.");
    expect(beside(page())).not.toContain("Type the website’s address.");
  });
});

describe("a search ad's landing page", () => {
  const ad = (more: object = {}) => ({ ...pickType(blank(), "searchAd"), address: "larkfield.example", subject: AD, landing: true, ...more });
  test("is tested and costed on climbOS servers", () => {
    draft.now = ad();
    const out = page();
    expect(landingSwitch(out)).toContain('aria-checked="true"');
    expect(out).toContain("for both");
    expect(page(3)).toContain("Start both tests");
    expect(page(3)).toContain("Estimate for both");
  });
  test("shows what each side may spend as the server works it out: the results page comes off first", () => {
    draft.now = ad({ limit: 5 });
    const { each } = adShare(TEAM as never, 5, 2);
    expect(each).toBeLessThan(2.5);
    expect(page(3)).toContain(`For the ad and its landing page together: ${limitSaid(each)} each`);
  });
  test("with a chat app chosen, names the option that leads back: climbOS", () => {
    const form = (chat: boolean) => renderToStaticMarkup(<AdForm d={ad() as never} set={() => {}} here chat={chat} landing={false} />);
    expect(form(true)).toContain("To test the landing page too, choose climbOS under When and where in step 3.");
    expect(form(false)).toContain("To test the landing page too, choose climbOS servers under When and where in step 3.");
  });
  test("shows off, and says where to go, with This Mac chosen, whatever the groups", () => {
    Object.assign(at, { mac: true, info: { ads: true } });
    for (const sets of [["built-in"], ["built-in", "us-shoppers"]]) {
      draft.now = ad({ place: "mac", set: "built-in", sets });
      const out = page() + page(3);
      expect(landingSwitch(out)).toContain('aria-checked="false"');
      expect(out).not.toContain("Estimate for both");
      expect(out).toContain("climbOS servers");
      expect(out).toContain(sets.length > 1 ? "Turn this on to use climbOS servers and one group." : "To test the landing page too, choose climbOS servers under When and where in step 3.");
    }
  });
});

describe("several audiences", () => {
  const two = (counts: Record<string, number>) => { draft.now = { ...blank(), address: "https://shop.com", sets: ["built-in", "us-shoppers"], count: 5, counts, limit: 10 }; return page(3); };
  test("show what each may spend: one amount when alike, else the smallest and the largest by size", async () => {
    const { audienceShares } = await import("@/lib/ad-limits"), [large, small] = audienceShares(costsOf(TEAM.use as never), 10, [40, 5]);
    expect(two({})).toContain("For all audiences together: 500 credits each");
    expect(two({ "built-in": 40 })).toContain(`For all audiences together, shared by size: ${limitSaid(small!)} to ${limitSaid(large!)} each`);
  });
});

describe("a social ad, a post, banners, a profile and a prototype", () => {
  const pic = (key: string) => ({ key, name: `${key}.png`, mime: "image/png", size: 9, progress: 1, id: key, pixels: [300, 250] as [number, number] });
  const social = (more: object = {}) => ({ ...pickType(blank(), "socialAd"), address: "larkfield.example", subject: { type: "socialAd" as const, title: "", text: "Dry feet", files: [pic("a")], fields: { feed: "photo", finalUrl: "larkfield.example" } }, ...more });
  const other = { type: "socialAd" as const, title: "", text: "Warm feet", files: [pic("b")], fields: {} };
  test("each shows its own form, and says why Start waits beside it", () => {
    for (const [type, label, why] of [["socialAd", "Where people see it", "Choose where people see it."], ["socialPost", "Where people see it", "Choose where people see it."], ["banner", "Banners", "Add 1 to 6 banners."], ["profile", "Where the profile is", "Type the name on the profile."], ["prototype", "Screens", "Upload the screens or give a share link."]] as const) {
      draft.now = pickType(blank(), type);
      const out = page();
      expect(out, type).toContain(`aria-label="${label}"`);
      expect(beside(out), type).toContain(why);
    }
  });
  test("versions are costed together, run on climbOS servers and switch Confirm findings off", () => {
    Object.assign(at, { mac: true, info: { social: true, confirm: true } });
    draft.now = social({ place: "mac" }) as never;
    expect(page(3)).toContain("This Mac");
    draft.now = social({ place: "mac", confirm: true, versions: [other], sets: ["built-in", "us-shoppers"], limit: 5 }) as never;
    opened.options = true;
    const out = page(3);
    opened.options = null;
    expect(out).toContain("Start 2 tests");
    expect(out).toContain("Estimate for all 2 versions");
    expect(out).toContain("For all versions together: 250 credits each");
    expect(out).toContain("A comparison of versions runs on climbOS servers.");
    expect(out).not.toContain("This Mac");
    const confirm = out.match(/<[^>]*aria-label="Confirm findings"[^>]*>/)![0];
    expect(confirm).toContain('aria-checked="false"');
    expect(confirm).toContain("data-disabled");
  });
  test("a vertical video feed plays on phones, whatever was chosen", () => {
    const d = social({ devices: "desktop" });
    draft.now = { ...d, subject: { ...d.subject, fields: { ...d.subject.fields, feed: "video" } } } as never;
    expect(page(2)).toContain("A vertical video feed is only on phones.");
  });
});

describe("documents and job posts", () => {
  const job = (more: object = {}) => ({ ...pickType(blank(), "jobPost"), address: "larkfield.example", subject: { type: "jobPost" as const, title: "Baker", text: "Bake", files: [], fields: { company: "Larkfield" } }, ...more });
  test("each shows its own form, and says why Start waits beside it", () => {
    for (const [type, label, why, does] of [["deck", "The deck", "Upload the deck as a PDF or a PowerPoint file.", "flip through your deck"], ["proposal", "How you add it", "Add a file or paste the text.", "read your proposal"], ["onePager", "What kind of document it is", "Add a file or paste the text.", "skim your one-pager"], ["pressRelease", "Subject line", "Add the subject line.", "find your press release in their inbox"], ["jobPost", "Job title", "Type the job’s title.", "find your job post on a job site"]] as const) {
      draft.now = pickType(blank(), type);
      const out = page();
      expect(out, type).toContain(`aria-label="${label}"`);
      expect(beside(out), type).toContain(why);
      expect(out, type).toContain(does);
    }
  });
  test("a deck's estimate follows its longer visits, with its second group's", () => {
    const usual = { ...TEAM.use }, shown = (out: string) => Number(out.match(/font-semibold tabular-nums">About ([\d,]+) credit/)![1]!.replace(",", ""));
    for (const k of Object.keys(TEAM.use)) TEAM.use[k] = "claude-opus-5-5";
    try {
      const at = (type: string, confirm: boolean) => { draft.now = { ...pickType(blank(), type as never), kind: "quick", confirm }; return shown(page()); };
      expect(at("deck", false)).toBe(rounded(siteCost(costsOf(TEAM.use as never), 3, { steps: 40 })));
      expect(at("onePager", false)).toBeLessThan(at("pressRelease", false));
      expect(Math.abs(at("deck", true) - at("deck", false) - confirmCost(costsOf(TEAM.use as never), { steps: 40 }) * 100)).toBeLessThanOrEqual(50);
    } finally { Object.assign(TEAM.use, usual); }
  });
  test("a job post's estimate and its shares make room for writing the other posts", () => {
    const shown = (out: string) => Number(out.match(/font-semibold tabular-nums">About ([\d,]+) credit/)![1]!.replace(",", ""));
    // A dearer writer, so its one call shows.
    const usual = TEAM.use.prepare;
    TEAM.use.prepare = "claude-opus-5-6";
    try {
      draft.now = job({ kind: "quick" });
      const post = shown(page()), writing = writingCost("jobPost", TEAM as never);
      draft.now = { ...pickType(blank(), "pressRelease"), kind: "quick", confirm: false };
      const release = shown(page());
      expect(post).toBeGreaterThan(release);
      expect(Math.abs(post - release - writing * 100)).toBeLessThanOrEqual(10);
      draft.now = job({ sets: ["built-in", "us-professionals"], limit: 5 });
      const { each } = adShare(TEAM as never, 5, 2, writing);
      expect(page(3)).toContain(`For all audiences together: ${limitSaid(each)} each`);
      // Posts from an earlier test cost nothing.
      const again = { subject: { ...job().subject, fields: { company: "Larkfield", boardOf: "r1" } } };
      draft.now = job({ ...again, kind: "quick" });
      expect(shown(page())).toBe(release);
      draft.now = job({ ...again, sets: ["built-in", "us-professionals"], limit: 5 });
      expect(page(3)).toContain("For all audiences together: 250 credits each");
    } finally { TEAM.use.prepare = usual; }
  });
  test("a start says what it is waiting for", () => {
    at.busy = true;
    draft.now = job();
    expect(page()).toContain("Writing the other posts. This can take half a minute.");
    draft.now = job({ subject: { ...job().subject, fields: { company: "Larkfield", boardOf: "r1" } } });
    expect(page()).toContain("Getting the earlier test’s other posts. This can take half a minute.");
    expect(page()).not.toContain("Writing the other posts");
    draft.now = { ...pickType(blank(), "deck"), subject: { type: "deck", title: "A", text: "", files: [{ key: "a", id: "a", name: "a.pdf", mime: "application/pdf", size: 9, progress: 1 }] } };
    expect(page()).toContain("Checking the file. This can take half a minute.");
  });
  test("a press release goes to journalists, who are suggested again when others are chosen", () => {
    // They are the ones chosen to begin with, and are suggested again to someone who left them.
    draft.now = pickType(blank(), "pressRelease");
    expect(page(2)).not.toContain("Use Journalists and editors");
    expect(page(2)).toContain("Because they decide whether it becomes a story.");
    draft.now = { ...draft.now, set: "built-in" };
    expect(page(2)).toContain("Use Journalists and editors");
    draft.now = pickType(blank(), "newsletter");
    expect(page(2)).not.toContain("Use Journalists and editors");
  });
});

describe("people who use a screen reader, on this Mac", () => {
  const LINE = "Update the climbOS app to play people who use a screen reader here.", people = personas.slice(0, 5).map((p, n) => (n === 1 ? { ...p, need: "screenReader" } : p));
  const runsOn = (out: string) => out.match(/<button[^>]*aria-label="Runs on[^>]*>/)![0];
  const site = (more: object = {}) => ({ ...blank(), address: "https://larkfield.example", set: "g1", place: "mac" as const, ...more });
  beforeEach(() => { Object.assign(at, { mac: true, info: { version: "1.7.4", pages: true, docs: true }, sets: [{ id: "g1", name: "Listeners", about: "", people: JSON.stringify(people) }] }); });
  test("an older app can't be chosen for them, and says so; the test goes to climbOS servers", () => {
    draft.now = site();
    const out = page(3);
    expect(out).toContain(LINE);
    expect(runsOn(out)).toMatch(/ disabled=""| data-disabled/);
    expect(out).not.toContain("Now, on this Mac");
  });
  test("one that says it plays them is offered as always", () => {
    Object.assign(at, { info: { version: "1.8.0", screenReader: true } });
    draft.now = site();
    const out = page(3);
    expect(out).not.toContain(LINE);
    expect(runsOn(out)).not.toMatch(/ disabled=""| data-disabled/);
    expect(out).toContain("Now, on this Mac");
  });
  test("an older app still plays everyone else, also when only someone past the chosen number uses one", () => {
    draft.now = site({ set: "built-in" });
    expect(page(3)).not.toContain(LINE);
    draft.now = site({ count: 1 });
    expect(page(3)).not.toContain(LINE);
  });
});

describe("a short form", () => {
  test("asks what to test first, then for the address and the kind of test, and keeps the rest for later steps", () => {
    draft.now = blank();
    const out = page(), at = (x: string) => { const i = out.indexOf(x); expect(i, x).toBeGreaterThan(-1); return i; };
    expect(at("What do you want to test?")).toBeLessThan(at('aria-label="Website"'));
    expect(at('aria-label="Website"')).toBeLessThan(at("Kind of test"));
    expect(out).not.toContain("Saved in");
    for (const x of [">Prototype<", 'aria-label="Who visits"', 'aria-label="Repeat"']) expect(out).not.toContain(x);
    // Rare options wait behind More options, which names what is in it.
    for (const x of ['aria-label="Trial conditions"', 'aria-label="Visit while signed in"', 'aria-label="Pages to check"']) expect(out + page(2) + page(3)).not.toContain(x);
    expect(page(3)).toContain("pages to check, sign-in, trial conditions");
  });
  test("a type outside the common ones opens its own tab", () => {
    draft.now = pickType(blank(), "prototype") as never;
    expect(page()).toMatch(/aria-checked="true"(?:(?!<\/button>).)*>Prototype</);
    expect(page()).toMatch(/aria-selected="true"[^>]*>Websites</);
  });
  test("a closed list names what was changed, and one that matters opens itself", () => {
    draft.now = { ...blank(), ownLanguage: true, pages: 25 };
    expect(page(3)).toContain("Changed: up to 25 pages");
    expect(page(3)).toContain("They think in their own language");
    draft.now = { ...blank(), signedIn: true };
    expect(page(3)).toContain('aria-label="Visit while signed in"');
    draft.now = blank();
  });
});

test("a viewer is told why there is no test to start here, and where the reports are", () => {
  at.role = "viewer"; draft.now = { ...blank(), address: "https://shop.com" };
  const out = page();
  expect(out).toContain("You can read this team’s reports");
  expect(out).toContain("Ask an admin to make you a member.");
  expect(out).toContain('href="/app"');
  expect(out).not.toMatch(/Start test|aria-label="Website"/);
});
