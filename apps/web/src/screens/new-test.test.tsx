// The whole New test page: what it says beside Start, and when a search ad's landing page is tested. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: Object.fromEntries(["visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
const at = vi.hoisted(() => ({ mac: false, info: null as unknown, error: null as string | null, busy: false, sets: undefined as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()),
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "teams.get": TEAM, "credits.balance": { balance: 5_000_000 }, "runs.sets": at.sets } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: at.busy, error: at.error, setError: () => {}, act: async () => true }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
const { blank, draft } = await import("./app"), { opened, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { AdForm } = await import("./new-test-ad"), { adShare, writingCost } = await import("@/lib/ad-limits"), { estimate, estimateConfirm, personas } = await import("@climbos/engine");

const page = () => renderToStaticMarkup(<NewTest />);
/** What stands under the header where the Start button is in it, below 1280 px. */
const narrow = (out: string) => out.match(/<div class="[^"]*xl:hidden[^"]*">(.*?)<\/div>/)?.[1] ?? "";
const AD = { type: "searchAd" as const, title: "emergency plumber", text: "", files: [], fields: { headlines: "One\nTwo\nThree", descriptions: "One\nTwo", finalUrl: "larkfield.example" } };
const landingSwitch = (out: string) => out.match(/<[^>]*aria-label="Then test the landing page"[^>]*>/)![0];
beforeEach(() => { Object.assign(at, { mac: false, info: null, error: null, busy: false, sets: undefined }); draft.now = blank(); });

describe("why Start is grey", () => {
  test("is said under the header too, for every type of test", () => {
    expect(narrow(page())).toContain("Type the website’s address.");
    draft.now = pickType(blank(), "newsletter");
    expect(narrow(page())).toContain("Add the subject line.");
    draft.now = pickType(blank(), "searchAd");
    expect(narrow(page())).toContain("Type the search term.");
  });
  test("isn't said when Start works, or when a start was refused", () => {
    draft.now = { ...blank(), address: "https://shop.com" };
    expect(narrow(page())).not.toContain("text-fg-2"); // only Start itself
    draft.now = blank(); at.error = "This team has no credit.";
    expect(page()).toContain("This team has no credit.");
    expect(narrow(page())).not.toContain("Type the website’s address.");
  });
});

describe("a search ad's landing page", () => {
  const ad = (more: object = {}) => ({ ...pickType(blank(), "searchAd"), address: "larkfield.example", subject: AD, landing: true, ...more });
  test("is tested and costed on climbOS servers", () => {
    draft.now = ad();
    const out = page();
    expect(landingSwitch(out)).toContain('aria-checked="true"');
    expect(out).toContain("Start both tests");
    expect(out).toContain("Estimate for both");
  });
  test("shows what each side may spend as the server works it out: the results page comes off first", () => {
    draft.now = ad({ limit: 5 });
    const { each } = adShare(TEAM as never, 5, 2);
    expect(each).toBeLessThan(2.5);
    expect(page()).toContain(`For the ad and its landing page together: $${each.toFixed(2)} each`);
  });
  test("with a chat app chosen, names the option that leads back: climbOS", () => {
    const form = (chat: boolean) => renderToStaticMarkup(<AdForm d={ad() as never} set={() => {}} here chat={chat} landing={false} />);
    expect(form(true)).toContain("To test the landing page too, choose climbOS under When and where.");
    expect(form(false)).toContain("To test the landing page too, choose climbOS servers under When and where.");
  });
  test("shows off, and says where to go, with This Mac chosen, whatever the groups", () => {
    Object.assign(at, { mac: true, info: { ads: true } });
    for (const sets of [["built-in"], ["built-in", "us-shoppers"]]) {
      draft.now = ad({ place: "mac", set: "built-in", sets });
      const out = page();
      expect(landingSwitch(out)).toContain('aria-checked="false"');
      expect(out).not.toContain("Estimate for both");
      expect(out).toContain("climbOS servers");
      expect(out).toContain(sets.length > 1 ? "Turn this on to use climbOS servers and one group." : "To test the landing page too, choose climbOS servers under When and where.");
    }
  });
});

describe("several audiences", () => {
  const two = (counts: Record<string, number>) => { draft.now = { ...blank(), address: "https://shop.com", sets: ["built-in", "us-shoppers"], count: 5, counts, limit: 10 }; return page(); };
  test("show what each may spend: one amount when alike, else the smallest and the largest by size", async () => {
    const { audienceShares } = await import("@/lib/ad-limits"), [large, small] = audienceShares(TEAM.use as never, 10, [40, 5]);
    expect(two({})).toContain("For all audiences together: $5.00 each");
    expect(two({ "built-in": 40 })).toContain(`For all audiences together, shared by size: $${small!.toFixed(2)} to $${large!.toFixed(2)} each`);
  });
});

describe("a social ad, a post, banners, a profile and a prototype", () => {
  const pic = (key: string) => ({ key, name: `${key}.png`, mime: "image/png", size: 9, progress: 1, id: key, pixels: [300, 250] as [number, number] });
  const social = (more: object = {}) => ({ ...pickType(blank(), "socialAd"), address: "larkfield.example", subject: { type: "socialAd" as const, title: "", text: "Dry feet", files: [pic("a")], fields: { feed: "photo", finalUrl: "larkfield.example" } }, ...more });
  const other = { type: "socialAd" as const, title: "", text: "Warm feet", files: [pic("b")], fields: {} };
  test("each shows its own form, and says why Start waits under the header too", () => {
    for (const [type, label, why] of [["socialAd", "Where people see it", "Choose where people see it."], ["socialPost", "Where people see it", "Choose where people see it."], ["banner", "Banners", "Add 1 to 6 banners."], ["profile", "Where the profile is", "Type the name on the profile."], ["prototype", "Screens", "Upload the screens or give a share link."]] as const) {
      draft.now = pickType(blank(), type);
      const out = page();
      expect(out, type).toContain(`aria-label="${label}"`);
      expect(narrow(out), type).toContain(why);
    }
  });
  test("versions are costed together, run on climbOS servers and switch Confirm findings off", () => {
    Object.assign(at, { mac: true, info: { social: true, confirm: true } });
    draft.now = social({ place: "mac" }) as never;
    expect(page()).toContain("This Mac");
    draft.now = social({ place: "mac", confirm: true, versions: [other], sets: ["built-in", "us-shoppers"], limit: 5 }) as never;
    opened.options = true;
    const out = page();
    opened.options = null;
    expect(out).toContain("Start 2 tests");
    expect(out).toContain("Estimate for all 2 versions");
    expect(out).toContain("For all versions together: $2.50 each");
    expect(out).toContain("A comparison of versions runs on climbOS servers.");
    expect(out).not.toContain("This Mac");
    const confirm = out.match(/<[^>]*aria-label="Confirm findings"[^>]*>/)![0];
    expect(confirm).toContain('aria-checked="false"');
    expect(confirm).toContain("data-disabled");
  });
  test("a vertical video feed plays on phones, whatever was chosen", () => {
    const d = social({ devices: "desktop" });
    draft.now = { ...d, subject: { ...d.subject, fields: { ...d.subject.fields, feed: "video" } } } as never;
    expect(page()).toContain("A vertical video feed is only on phones.");
  });
});

describe("documents and job posts", () => {
  const job = (more: object = {}) => ({ ...pickType(blank(), "jobPost"), address: "larkfield.example", subject: { type: "jobPost" as const, title: "Baker", text: "Bake", files: [], fields: { company: "Larkfield" } }, ...more });
  test("each shows its own form, and says why Start waits under the header too", () => {
    for (const [type, label, why, does] of [["deck", "The deck", "Upload the deck as a PDF or a PowerPoint file.", "flip through your deck"], ["proposal", "How you add it", "Add a file or paste the text.", "read your proposal"], ["onePager", "What kind of document it is", "Add a file or paste the text.", "skim your one-pager"], ["pressRelease", "Subject line", "Add the subject line.", "find your press release in their inbox"], ["jobPost", "Job title", "Type the job’s title.", "find your job post on a job site"]] as const) {
      draft.now = pickType(blank(), type);
      const out = page();
      expect(out, type).toContain(`aria-label="${label}"`);
      expect(narrow(out), type).toContain(why);
      expect(out, type).toContain(does);
    }
  });
  test("a deck's estimate follows its longer visits, with its second group's", () => {
    const usual = { ...TEAM.use }, shown = (out: string) => Number(out.match(/leading-tight">About \$([\d.]+)/)![1]);
    for (const k of Object.keys(TEAM.use)) TEAM.use[k] = "claude-opus-5-5";
    try {
      const at = (type: string, confirm: boolean) => { draft.now = { ...pickType(blank(), type as never), kind: "quick", confirm }; return shown(page()); };
      expect(at("deck", false)).toBeCloseTo(estimate(TEAM.use as never, 3, { steps: 40 }) * 1.5, 1);
      expect(at("onePager", false)).toBeLessThan(at("pressRelease", false));
      expect(at("deck", true) - at("deck", false)).toBeCloseTo(estimateConfirm(TEAM.use as never, { steps: 40 }) * 1.5, 1);
    } finally { Object.assign(TEAM.use, usual); }
  });
  test("a job post's estimate and its shares make room for writing the other posts", () => {
    const shown = (out: string) => Number(out.match(/leading-tight">About \$([\d.]+)/)![1]);
    // A dearer writer, so its one call shows in cents.
    const usual = TEAM.use.prepare;
    TEAM.use.prepare = "claude-opus-5-6";
    try {
      draft.now = job({ kind: "quick" });
      const post = shown(page()), writing = writingCost("jobPost", TEAM as never);
      draft.now = { ...pickType(blank(), "pressRelease"), kind: "quick", confirm: false };
      const release = shown(page());
      expect(post).toBeGreaterThan(release);
      expect(post - release).toBeCloseTo(writing, 1);
      draft.now = job({ sets: ["built-in", "us-professionals"], limit: 5 });
      const { each } = adShare(TEAM as never, 5, 2, writing);
      expect(page()).toContain(`For all audiences together: $${each.toFixed(2)} each`);
      // Posts from an earlier test cost nothing.
      const again = { subject: { ...job().subject, fields: { company: "Larkfield", boardOf: "r1" } } };
      draft.now = job({ ...again, kind: "quick" });
      expect(shown(page())).toBe(release);
      draft.now = job({ ...again, sets: ["built-in", "us-professionals"], limit: 5 });
      expect(page()).toContain("For all audiences together: $2.50 each");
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
  test("a press release suggests the group of journalists until it is chosen", () => {
    draft.now = pickType(blank(), "pressRelease");
    expect(page()).toContain("Use Journalists and editors");
    draft.now = { ...draft.now, set: "journalists" };
    expect(page()).not.toContain("Use Journalists and editors");
    draft.now = pickType(blank(), "newsletter");
    expect(page()).not.toContain("Use Journalists and editors");
  });
});

describe("people who use a screen reader, on this Mac", () => {
  const LINE = "Update the climbOS app to play people who use a screen reader here.", people = personas.slice(0, 5).map((p, n) => (n === 1 ? { ...p, need: "screenReader" } : p));
  const runsOn = (out: string) => out.match(/<button[^>]*aria-label="Runs on[^>]*>/)![0];
  const site = (more: object = {}) => ({ ...blank(), address: "https://larkfield.example", set: "g1", place: "mac" as const, ...more });
  beforeEach(() => { Object.assign(at, { mac: true, info: { version: "1.7.4", pages: true, docs: true }, sets: [{ id: "g1", name: "Listeners", about: "", people: JSON.stringify(people) }] }); });
  test("an older app can't be chosen for them, and says so; the test goes to climbOS servers", () => {
    draft.now = site();
    const out = page();
    expect(out).toContain(LINE);
    expect(runsOn(out)).toMatch(/ disabled=""| data-disabled/);
    expect(out).not.toContain("Now, on this Mac");
  });
  test("one that says it plays them is offered as always", () => {
    Object.assign(at, { info: { version: "1.8.0", screenReader: true } });
    draft.now = site();
    const out = page();
    expect(out).not.toContain(LINE);
    expect(runsOn(out)).not.toMatch(/ disabled=""| data-disabled/);
    expect(out).toContain("Now, on this Mac");
  });
  test("an older app still plays everyone else, also when only someone past the chosen number uses one", () => {
    draft.now = site({ set: "built-in" });
    expect(page()).not.toContain(LINE);
    draft.now = site({ count: 1 });
    expect(page()).not.toContain(LINE);
  });
});

describe("a short form", () => {
  test("asks for the address right after the common types, and keeps the rest under More options", () => {
    draft.now = blank();
    const out = page(), at = (x: string) => { const i = out.indexOf(x); expect(i, x).toBeGreaterThan(-1); return i; };
    expect(at("Show all")).toBeLessThan(at('aria-label="Website"'));
    expect(at('aria-label="Website"')).toBeLessThan(at("Kind of test"));
    for (const x of [">Prototype<", "Trial conditions", "Visit while signed in", 'aria-label="Pages to check"']) expect(out).not.toContain(x);
  });
  test("a type outside the common ones is shown first when it is in use", () => {
    draft.now = pickType(blank(), "prototype") as never;
    expect(page()).toMatch(/aria-checked="true"(?:(?!<\/button>).)*>Prototype</);
  });
  test("a closed list names what was changed, and one that matters opens itself", () => {
    draft.now = { ...blank(), ownLanguage: true, pages: 25 };
    expect(page()).toContain("Changed: their own language, up to 25 pages");
    draft.now = { ...blank(), signedIn: true };
    expect(page()).toContain('aria-label="Visit while signed in"');
    draft.now = blank();
  });
});
