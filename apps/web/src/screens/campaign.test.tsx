// A whole campaign on one page and as a file: every state says what is happening, each count is of the people who could get there, and a part nobody reached says why.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AD_UNFINISHED, EMAILS_LOST, NOBODY, NOBODY_CAME, NOBODY_SIGNED, PAGE_UNFINISHED } from "@climbos/cloud/journeys";
import { CAMPAIGN_CAVEAT, campaignSetup, everyVisit, noClicks, noSignups, personas, SIGNED_UP, type Run, type Setup, type Step, type Subject, type Visit } from "@climbos/engine";

const app = vi.hoisted(() => ({ role: "member", data: {} as Record<string, unknown> }));
const cloud = vi.hoisted(() => ({ rows: [] as object[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/cloud", async (orig) => ({ ...(await orig<typeof import("@/server/cloud")>()), cloud: async (fn: string) => (fn === "runs.pair" ? cloud.rows : fn === "runs.get" ? cloud.rows[1] : null) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: app.role }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: (fn: string, args: unknown) => ({ data: args === null ? undefined : app.data[fn] }) }));

const { CampaignCard } = await import("./campaign-card");
const { Pair, pairName, sideName, tabTitle } = await import("./pair");
const { kindOf } = await import("./projects");
const { exportHtml, exportPair, pairOf } = await import("@/server/report");
type Props = Parameters<typeof CampaignCard>[0];
type Part = NonNullable<Props["ad"]>;
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const base = example.run, one = base.visits.find((v) => v.interview && "finished" in v.status)!, SCENE = "https://scene.climbos.invalid", ten = personas.slice(0, 10);
const step = (url: string, comment: string, over: Partial<Step> = {}): Step => ({ ...one.steps[0]!, stoppedAt: undefined, scrolled: 0, nothingHappened: false, url, pageTitle: "", act: { ...one.steps[0]!.act, comment }, ...over });
const play = (v: Visit, urls: string[], words: string, intent: "no" | "act_now" = "no"): Visit => ({ ...one, reachedAt: undefined, onScreen: undefined, leaveReason: "satisfied", id: v.id, persona: v.persona, device: v.device, situation: v.situation, steps: urls.map((u, i) => ({ ...step(u, i ? "Later" : words), index: i })), interview: { ...one.interview!, noticed: true, intent } });
const search: Subject = { type: "searchAd", title: "bike repair", files: [], fields: { business: "Larkfield Bikes", brand: "larkfield.example", finalUrl: "https://larkfield.example/", seed: "one", headlines: "Bike repair\nAt your door\nOpen now", descriptions: "A mechanic within the day.\nFixed prices" } };
const setup: Setup = { ...base.setup, url: `${SCENE}/`, mode: "motivation", devices: "mixed", personas: ten, subject: search, confirm: undefined };
/** Ten people meet the ad, and the first `clicks` go to its page. */
const adRun = (clicks: number): Run => ({ ...base, status: "finished", setup, confirm: undefined, audit: undefined, visits: everyVisit(setup).map((v, i) => play(v, i < clicks ? [`${SCENE}/`, `${SCENE}/ad/own`] : [`${SCENE}/`], `Ad ${i + 1}`)) });
const { subject: _, ...site } = setup;
/** Those who clicked see the page, and the first `signs` of them say they would act now. `finished`: how many got to the end. */
const pageRun = (ad: Run, signs: number, finished = 10): Run => { const s = campaignSetup({ ...site, url: "https://larkfield.example/" }, ad); return { ...base, setup: s, confirm: undefined, audit: undefined, visits: everyVisit(s).map((v, i) => (i < finished ? play(v, ["https://larkfield.example/"], `Page ${i + 1}`, i < signs ? "act_now" : "no") : v)) }; };
const letters = { ...site, url: `${SCENE}/`, subject: { type: "sequence", title: "", files: [], fields: { gaps: "0,2,5", fromName: "Mara", brand: "larkfield.example" } } } as Setup;
const all3 = ["/", "/email", "/d/2/", "/d/2/email", "/d/3/", "/d/3/email"].map((p) => SCENE + p);
const emailRun = (page: Run, urls: string[][] = [all3, all3.slice(0, 3)]): Run => { const s = campaignSetup(letters, page); return { ...base, setup: s, confirm: undefined, audit: undefined, visits: everyVisit(s).map((v, i) => play(v, urls[i] ?? all3, `Email ${i + 1}`)) }; };
const unplayed = (s: Setup): Run => ({ ...base, setup: s, analysis: undefined, confirm: undefined, audit: undefined, visits: everyVisit(s) });

const NAMES = ["ad", "page", "emails"];
const info = (side: number, status: string, o: Partial<Part["info"]> = {}): Part["info"] => ({ uuid: NAMES[side]!, side, status, pause: null, headline: null, done: 0, visitors: 10, charged: 0, ...o });
const bare = (side: number, status: string, o: Partial<Part["info"]> = {}): Part => ({ info: info(side, status, o), run: null });
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([,.:])/g, "$1");
const card = (ad: Part | null, page: Part | null, emails: Part | null) => { const html = renderToStaticMarkup(<CampaignCard ad={ad} page={page} emails={emails} open={(uuid) => `/app/tests/${uuid}`} />); return { html, said: text(html), state: /data-state="(\w+)"/.exec(html)?.[1] }; };
const funnel = (html: string) => [...html.matchAll(/<dt[^>]*>(.*?)<\/dt>.*?<dd[^>]*>(.*?)<\/dd>/g)].map((m) => [text(m[1]!).trim(), text(m[2]!).trim()].join(": "));
const paid = { charged: 5, done: 10 };
/** Four clicked, two signed up, and one of those opened every email. */
const whole = () => { const ad = adRun(4), page = pageRun(ad, 2); return { ad, page, emails: emailRun(page) }; };
const finished = (): [Part, Part, Part] => { const w = whole(); return [{ info: info(0, "finished", paid), run: w.ad }, { info: info(1, "finished", { charged: 3, done: 4, visitors: 4 }), run: w.page }, { info: info(2, "finished", { charged: 2, done: 2, visitors: 2 }), run: w.emails }]; };
const nobody = (): [Part, Part, Part] => [{ info: info(0, "finished", paid), run: adRun(0) }, { info: info(1, "failed", { headline: NOBODY }), run: unplayed({ ...site, url: "https://larkfield.example/" }) }, { info: info(2, "failed", { headline: NOBODY_CAME }), run: unplayed(letters) }];

describe("a campaign that was played to the end", () => {
  test("three emails give eight steps, each out of the people who could get there", () => {
    const { html, said, state } = card(...finished());
    expect(state).toBe("done");
    expect(funnel(html)).toEqual(["Saw the ad: 10 of 10", "Clicked: 4 of 10", "Stayed on the page: 2 of 4", "Signed up: 2 of 4", "Opened email 1: 2 of 2", "Opened email 2: 1 of 2", "Opened email 3: 1 of 2", "Still on the list at the end: 1 of 2"]);
    expect(said.split(CAMPAIGN_CAVEAT)).toHaveLength(2);
    expect(said.split(SIGNED_UP)).toHaveLength(2);
    for (const uuid of NAMES) expect(html).toContain(`href="/app/tests/${uuid}"`);
    expect(said).not.toMatch(/was charged|Waiting|won|better/i);
  });
  test("everyone is there with how far they got and their first words where they stopped", () => {
    const { said } = card(...finished());
    for (const p of ten) expect(said).toContain(p.name);
    expect(said).toContain("“Ad 5” Saw the ad and didn’t click");
    expect(said).toContain("“Page 3” Opened the page and didn’t sign up");
    expect(said).toContain("Still on the list after the last email");
  });
});

describe("a campaign that ended early", () => {
  test("nobody clicked: zeros, the finding, and why nothing after it was played or charged, never an error", () => {
    const { html, said, state } = card(...nobody());
    expect(state).toBe("nobody");
    expect(funnel(html)).toEqual(["Saw the ad: 10 of 10", "Clicked: 0 of 10", "Stayed on the page: —", "Signed up: —", "Opened email 1: —", "Opened email 2: —", "Opened email 3: —", "Still on the list at the end: —"]);
    expect(said).toContain(noClicks(adRun(0)));
    expect(said).toContain(`${NOBODY} Nothing was charged for this part.`);
    expect(said).not.toContain("didn’t finish");
    expect(said).toContain(`${NOBODY_CAME} Nothing was charged for this part.`);
    expect(html).not.toMatch(/role="alert"|text-red|role="meter"/);
    expect(said).not.toContain(SIGNED_UP);
  });
  test("nobody signed up: the finding, and the emails weren't played", () => {
    const ad = adRun(3), page = pageRun(ad, 0), { said, state } = card({ info: info(0, "finished", paid), run: ad }, { info: info(1, "finished", { done: 3, visitors: 3, charged: 2 }), run: page }, { info: info(2, "failed", { headline: NOBODY_SIGNED }), run: unplayed(letters) });
    expect(state).toBe("nobody");
    expect(said).toContain(noSignups(ad, 3));
    expect(said).toContain(`${NOBODY_SIGNED} Nothing was charged for this part.`);
    expect(said).toContain("Signed up 0 of 3");
  });
  test("a part that broke off keeps its own words, and one that used credit never says nothing was charged", () => {
    const w = whole(), lost = card({ info: info(0, "finished", paid), run: w.ad }, { info: info(1, "finished", { done: 4, visitors: 4 }), run: w.page }, { info: info(2, "interrupted", { headline: EMAILS_LOST, done: 1, visitors: 2, charged: 3 }), run: { ...w.emails, analysis: undefined } });
    expect(lost.state).toBe("stopped");
    expect(lost.said).toContain(EMAILS_LOST);
    expect(lost.said).not.toContain("Nothing was charged");
    const failed = card(bare(0, "failed", { done: 2, charged: 4 }), bare(1, "failed", { headline: AD_UNFINISHED }), bare(2, "failed", { headline: PAGE_UNFINISHED }));
    expect(failed.state).toBe("stopped");
    expect(failed.said).toContain("The ad test didn’t finish");
    expect(failed.said).toContain(`${AD_UNFINISHED} Nothing was charged for this part.`);
    expect(funnel(failed.html)).toEqual([]);
  });
  test("a deleted part is named, and the others stay", () => {
    const [, page, emails] = finished(), { said, html } = card(null, page, emails);
    expect(said).toContain("The ad test was deleted");
    expect(html).toContain('href="/app/tests/page"');
    expect(funnel(html)).toEqual([]);
    expect(renderToStaticMarkup(<CampaignCard ad={null} page={null} emails={null} open={(uuid) => `/app/tests/${uuid}`} />)).toBe("");
  });
});

describe("a campaign on its way", () => {
  test("with a part deleted, what is left is called a test, as it may have no report yet", () => {
    for (const status of ["queued", "running", "paused"]) {
      const { said } = card(null, bare(1, status), bare(2, "queued"));
      expect(said).toContain("The other tests are still here.");
      expect(said).not.toContain("reports are still here");
    }
  });
  test("the page waits for the ad test, and the emails for the page test", () => {
    const { said, html, state } = card(bare(0, "running", { done: 3 }), bare(1, "queued"), bare(2, "queued"));
    expect(state).toBe("playing");
    expect(said).toContain("3 of 10 people done");
    expect(said).toContain("Waiting for the ad test to finish");
    expect(said).toContain("Waiting for the page test to finish");
    expect(html.match(/role="meter"/g)).toHaveLength(1);
    expect(funnel(html)).toEqual([]);
  });
  test("the ad's numbers show while the page plays, and what comes later is a dash, not a zero", () => {
    const ad = adRun(4), { said, html } = card({ info: info(0, "finished", paid), run: ad }, { info: info(1, "running", { done: 1, visitors: 4 }), run: { ...pageRun(ad, 2, 1), analysis: undefined } }, { info: info(2, "queued"), run: unplayed(letters) });
    expect(funnel(html).slice(0, 4)).toEqual(["Saw the ad: 10 of 10", "Clicked: 4 of 10", "Stayed on the page: —", "Signed up: —"]);
    expect(said).toContain("1 of 4 people done");
    expect(said).toContain("Waiting for the page test to finish");
    expect(said).not.toMatch(/didn’t finish|Nobody/);
  });
  test("a paused part says why, and what waits for it", () => {
    const { said } = card(bare(0, "paused", { done: 3, pause: "limit" }), bare(1, "queued"), bare(2, "queued"));
    expect(said).toContain("The ad test is paused at its spending limit.");
    expect(said).toContain("Paused with 3 of 10 people done");
  });
  test("a report that isn't read yet is counted, never shown as people who didn't finish", () => {
    const ad = adRun(4), { said, html } = card({ info: info(0, "finished", paid), run: ad }, bare(1, "finished", { done: 4, visitors: 4 }), bare(2, "queued"));
    expect(said).toContain("Counting how far people got");
    expect(funnel(html)).toEqual([]);
  });
});

const row = (p: Part, run: Run) => ({ ...p.info, pair: "x", relation: "campaign", subject: run.setup.subject?.type ?? null, host: "larkfield.example", title: null, date: 1, updatedAt: 1, limit: 0, score: null, mine: false, body: JSON.stringify(run), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
const rows = (parts: Part[]) => parts.map((p) => row(p, p.run!));

describe("the campaign's page", () => {
  const show = () => renderToStaticMarkup(<Pair id="x" />);
  beforeEach(() => { app.role = "member"; app.data = {}; });
  test("has its own name, tab and sides", () => {
    const side = { host: "larkfield.example", relation: "campaign" as const, subject: "searchAd" };
    expect([pairName(side, side, 3), tabTitle(side)]).toEqual(["larkfield.example, whole campaign", "larkfield.example, whole campaign · climbOS"]);
    expect([0, 1, 2].map((n) => sideName(side, n))).toEqual(["The ad", "The landing page", "The emails"]);
  });
  test("is called a whole campaign in a project's list", () => {
    expect(kindOf({ pair: "x", relation: "campaign", subject: "searchAd", other: "larkfield.example" } as never)).toBe("Whole campaign");
  });
  test("a finished campaign shows the funnel and an export, and never which side won", () => {
    const all = rows(finished());
    app.data = { "runs.list": all, "runs.pair": all };
    const said = text(show());
    expect(said).toContain("larkfield.example, whole campaign");
    expect(said).toContain("Signed up 2 of 4");
    expect(said).toContain("Export");
    expect(said).not.toMatch(/graded higher|Too close to call|Which side|Grades side by side|same visitors|same searchers/);
  });
  test("while it plays it says so and has nothing to export", () => {
    const [ad, page, emails] = finished();
    app.data = { "runs.list": [row({ ...ad, info: info(0, "running", { done: 3 }) }, ad.run!), row(bare(1, "queued"), page.run!), row(bare(2, "queued"), emails.run!)] };
    const said = text(show());
    expect(said).toContain("Waiting for the page test to finish");
    expect(said).not.toContain("Export");
  });
});

describe("the campaign as a file", () => {
  const who = { token: "t", team: null };
  beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 }))); });
  test("a finished one holds the funnel, what signing up means and the caveat", async () => {
    cloud.rows = rows(finished());
    const { html, host } = await exportPair(who, "x"), said = text(html);
    expect(host).toBe("larkfield.example");
    expect(html).toContain("whole campaign</title>");
    expect(said).toContain("Signed up".toLowerCase());
    expect(said).toContain("2 of 4 signed up");
    expect(said.split(CAMPAIGN_CAVEAT)).toHaveLength(2);
    expect(said.split(SIGNED_UP)).toHaveLength(2);
  });
  test("nobody clicked is the finding there too, and a part that broke off says why", async () => {
    cloud.rows = rows(nobody());
    expect(text((await exportPair(who, "x")).html)).toContain(`${NOBODY} ${noClicks(adRun(0))}`);
    const [ad, page, emails] = finished();
    cloud.rows = rows([ad, page, { info: info(2, "interrupted", { headline: EMAILS_LOST, charged: 1 }), run: { ...emails.run!, analysis: undefined } }]);
    expect(text((await exportPair(who, "x")).html)).toContain(EMAILS_LOST);
  });
  test("the page's own report says its visitors came from the ad", async () => {
    cloud.rows = rows(finished());
    expect(text((await exportHtml(who, "page", { pdf: false })).html)).toContain("These visitors came from an ad. In a simulated test of an ad they clicked it");
  });
  test("isn't ready before all three are over, or without all three", async () => {
    const [ad, page, emails] = rows(finished());
    for (const [list, said] of [[[ad, page, { ...emails, status: "running" }], "The numbers are ready when all three tests are over."], [[ad, page], "One of the three tests was deleted. Read the reports of the others instead."], [[{ ...ad, status: "failed" }, page, emails], AD_UNFINISHED]] as const) {
      cloud.rows = list as unknown as object[];
      await expect(exportPair(who, "x")).rejects.toThrow(said);
    }
    cloud.rows = rows(finished());
    await expect(pairOf(who, "x")).rejects.toThrow("The parts of a campaign aren’t compared.");
  });
});
