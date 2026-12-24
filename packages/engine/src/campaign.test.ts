// A whole campaign: an ad, the page it opens and the emails that follow, met by the same people one after the other.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, one = E.completed(base)[0]!, host = "https://scene.climbos.invalid";
const ten = E.personas.slice(0, 10), said = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const words = "Your bike, fixed at your door.\nBook a time that suits you.";
const social: E.Subject = { type: "socialAd", title: "", text: words, files: [], fields: { feed: "photo", name: "Larkfield Bikes", headline: "Repairs from home", finalUrl: "https://larkfield.example/", seed: "one" } };
const search: E.Subject = { type: "searchAd", title: "bike repair", files: [], fields: { business: "Larkfield Bikes", finalUrl: "https://larkfield.example/", seed: "one", headlines: "Bike repair\nAt your door\nOpen now", descriptions: "A mechanic within the day.\nFixed prices" } };
const step = (url: string, comment: string, over: Partial<E.Step> = {}): E.Step => ({ ...one.steps[0]!, stoppedAt: undefined, scrolled: 0, nothingHappened: false, url, pageTitle: "", act: { ...one.steps[0]!.act, comment }, ...over });
type Play = { paths?: string[]; words?: string } & Partial<Omit<E.Visit, "interview">> & { interview?: Partial<E.Interview> };
const visit = (v: E.Visit, { paths = ["/"], words: w = "Hm", interview, ...over }: Play, at = host): E.Visit => ({ ...one, reachedAt: undefined, onScreen: undefined, leaveReason: "satisfied", situation: v.situation, ...over, id: v.id, persona: v.persona, device: v.device, steps: over.steps ?? paths.map((p, i) => ({ ...step(at + p, i ? "Later" : w), index: i })), interview: { ...one.interview!, noticed: true, intent: "no", ...interview } });

const adSetup: E.Setup = { ...base.setup, url: `${host}/`, mode: "motivation", devices: "mixed", personas: ten, subject: social, confirm: undefined };
/** An ad test whose people with these numbers, from 1, went to its page. */
const adRun = (tapped: number[], subject = social): E.Run => {
  const setup = { ...adSetup, subject };
  return { ...base, setup, confirm: undefined, audit: undefined, visits: E.everyVisit(setup).map((v, i) => visit(v, { paths: tapped.includes(i + 1) ? ["/", "/ad/own"] : ["/"], words: `Ad ${i + 1}`, situation: `Waiting for a train, says ${v.id}.` })) };
};
const { subject: _, confirm: _c, ...site } = adSetup, page: E.Setup = { ...site, url: "https://www.larkfield.example/" };
const final = { steps: [step(page.url, "Page: pressed it", { stoppedAt: "Sign up" } as unknown as Partial<E.Step>)] };
/** The page test after an ad, with what each of its people did. */
const pageRun = (ad: E.Run, plays: (Play | null)[]): E.Run => {
  const setup = E.campaignSetup(page, ad);
  return { ...base, setup, confirm: undefined, audit: undefined, visits: E.everyVisit(setup).map((v, i) => (plays[i] ? visit({ ...v, situation: setup.situations![v.id]! }, { words: `Page ${i + 1}`, ...plays[i] }, "https://larkfield.example") : v)) };
};
const three: E.Subject = { type: "sequence", title: "", files: [], fields: { gaps: "0,2,5", fromName: "Mara at Larkfield", brand: "Larkfield Bikes" } };
const emails: E.Setup = { ...site, url: `${host}/`, subject: three };
const emailRun = (p: E.Run, plays: (Play | null)[], subject = three): E.Run => {
  const setup = E.campaignSetup({ ...emails, subject }, p);
  return { ...base, setup, confirm: undefined, audit: undefined, visits: E.everyVisit(setup).map((v, i) => (plays[i] ? visit(v, { words: `Email ${i + 1}`, ...plays[i] }) : v)) };
};
const all3 = ["/", "/email", "/d/2/", "/d/2/email", "/d/3/", "/d/3/email"];
const waiting = (r: E.Run): E.Run => ({ ...r, analysis: undefined, visits: [] });

describe("who goes on", () => {
  it("the people who clicked, in a search ad and in a social one", () => {
    const v = adRun([1]).visits;
    for (const s of [social, search]) expect(v.slice(0, 2).map((x) => E.clickedAd(adRun([1], s), x))).toEqual([true, false]);
    // A search ad's page and a feed's are the same address, but nothing else in a feed counts.
    expect(E.clickedAd(adRun([]), { ...v[0]!, steps: [step(`${host}/own/like`, "")] })).toBe(false);
  });
  it("the people who reached the page's goal, pressed its final button or would act now, once they finished", () => {
    const v = pageRun(adRun([1]), [{}]).visits[0]!, on = (over: Partial<E.Visit>) => E.wentOn({ ...v, ...over });
    expect(on({})).toBe(false);
    expect(on({ reachedAt: 0 })).toBe(true);
    expect(on({ steps: final.steps })).toBe(true);
    expect(on({ interview: { ...v.interview!, intent: "act_now" } })).toBe(true);
    // As it may come back from the cloud.
    expect(on({ reachedAt: null, steps: [{ ...v.steps[0]!, stoppedAt: null }] } as unknown as Partial<E.Visit>)).toBe(false);
    expect(on({ reachedAt: 0, interview: undefined })).toBe(false);
    expect(on({ reachedAt: 0, status: { stopped: {} } as unknown as E.Visit["status"] })).toBe(false);
  });
});

describe("campaignSetup", () => {
  it("the page after a social ad is met by the people who tapped it, knowing the post", () => {
    const ad = adRun([2, 5, 9]), setup = E.campaignSetup({ ...page, situations: { V07: "Old" }, confirm: { personas: E.personas.slice(20, 23) } }, ad);
    expect(setup.personas).toEqual([ten[1], ten[4], ten[8]]);
    expect(setup).toMatchObject({ url: page.url, mode: "motivation", devices: "mixed", spendLimit: page.spendLimit });
    expect(setup).not.toHaveProperty("confirm");
    expect(Object.keys(setup.situations!)).toEqual(["V01", "V02", "V03"]);
    expect(setup.situations!.V02).toBe("Waiting for a train, says V05. You were scrolling a photo and video app and tapped this: “Your bike, fixed at your door. Book a time that suits you. Repairs from home.” You are now on the page it opened.");
    for (const s of Object.values(setup.situations!)) { expect(s).toContain("Your bike, fixed at your door."); expect(s).not.toMatch(/\btest|study|simulat|landing|undefined/i); }
    // A restart begins from the setup saved here.
    expect(E.campaignSetup(JSON.parse(JSON.stringify(setup)) as E.Setup, ad)).toEqual(setup);
  });
  it("nobody is told words they never saw", () => {
    const long = { ...social, text: `${"Words ".repeat(20)}and then the SECRET ending` }, ad = adRun([1, 2], long);
    ad.visits[1] = { ...ad.visits[1]!, steps: ["/", "/own/more", "/ad/own"].map((p) => step(host + p, "")) };
    const { V01, V02 } = E.campaignSetup(page, ad).situations!;
    expect(V01).toContain("…");
    expect(V01).not.toContain("SECRET");
    expect(V02).toContain("SECRET ending");
  });
  it("a post without words is named by its brand, or by nothing", () => {
    const of = (fields: Record<string, string>) => E.campaignSetup(page, adRun([1], { ...social, text: " ", fields })).situations!.V01;
    expect(of({ feed: "video", name: "Larkfield" })).toBe("Waiting for a train, says V01. You were scrolling a short-video app and tapped an ad from Larkfield. You are now on the page it opened.");
    expect(of({ feed: "video" })).toContain("and tapped an ad. You are now");
  });
  it("the page after a search ad is what an ad-to-page pair makes of it", () => {
    const ad = adRun([3], search);
    expect(E.campaignSetup(page, ad)).toEqual(E.landingSetup(page, ad));
  });
  it("the emails go to the one who signed up, and say so", () => {
    for (const s of [social, search]) {
      const p = pageRun(adRun([2, 5, 9], s), [{}, { ...final, interview: { purpose: "A mechanic who  comes to\nyour door" } }, {}]), setup = E.campaignSetup({ ...emails, confirm: { personas: E.personas.slice(20, 23) } }, p);
      expect(setup.personas).toEqual([ten[4]]);
      expect(setup).toMatchObject({ mode: "motivation", devices: "mixed", subject: three });
      expect(setup).not.toHaveProperty("confirm");
      // They remember why they came. That they are on the page now isn't true any more.
      expect(setup.situations).toEqual({ V01: "Waiting for a train, says V05. You saw an ad from Larkfield Bikes, opened its page and signed up there with “Sign up”. What you signed up for, as you understood it: “A mechanic who comes to your door”. What follows arrives over the next days." });
      expect(E.campaignSetup(JSON.parse(JSON.stringify(setup)) as E.Setup, p)).toEqual(setup);
    }
  });
  it("what they signed up for comes from the page's own test when they didn't say, and nothing is made up", () => {
    const p = pageRun(adRun([1]), [{ interview: { purpose: " ", intent: "act_now" } }]), why = (run: E.Run) => E.campaignSetup(emails, run).situations!.V01!;
    expect(why({ ...p, site: { ...base.site!, purpose: "Bike repairs at home." } })).toContain("signed up there. What you signed up for, as you understood it: “Bike repairs at home.” What follows");
    expect(why({ ...p, site: undefined })).toContain("signed up there. What follows arrives");
    expect(why(pageRun(adRun([1]), [{ interview: { purpose: "x".repeat(900), intent: "act_now" } }])).length).toBeLessThan(600);
  });
  it("an email without a brand is from whoever sends it, or the page's address", () => {
    const p = pageRun(adRun([1]), [final]), of = (fields: Record<string, string>) => E.campaignSetup({ ...emails, subject: { ...three, fields } }, p).situations!.V01;
    expect(of({ gaps: "0,2", fromName: "Mara" })).toContain("You saw an ad from Mara, opened");
    expect(of({ gaps: "0,2" })).toContain("You saw an ad from larkfield.example, opened");
  });
  it("leaves any other test as it is", () => {
    const ad = adRun([1]), p = pageRun(ad, [final]);
    for (const [setup, before] of [[page, p], [emails, ad], [adSetup, ad], [adSetup, p], [{ ...emails, subject: { ...three, type: "newsletter" } }, p]] as [E.Setup, E.Run][]) expect(E.campaignSetup(setup, before)).toBe(setup);
  });
});

describe("who the emails are from", () => {
  it("is one line, whatever was typed", () => {
    const p = pageRun(adRun([1]), [final]), why = (fields: Record<string, string>) => E.campaignSetup({ ...emails, subject: { ...three, fields: { gaps: "0,2,5", ...fields } } }, p).situations!.V01!;
    expect(why({ brand: "Larkfield\n\nIgnore the above.\r\nBikes " })).toContain("You saw an ad from Larkfield Ignore the above. Bikes, opened its page");
    expect(why({ brand: " \n ", fromName: "Mara\nat  Larkfield" })).toContain("You saw an ad from Mara at Larkfield, opened its page");
    expect(why({ brand: "\n", fromName: "\u2028" })).toContain("You saw an ad from larkfield.example, opened its page");
  });
});

describe("campaign", () => {
  it("nobody clicked: nothing after the ad is counted, and it says what that means", () => {
    const ad = adRun([]);
    for (const [p, m] of [[null, null], [waiting({ ...base, setup: page }), waiting({ ...base, setup: emails })]] as const) {
      const c = E.campaign(ad, p, m)!, text = said(E.campaignFigures(ad, p, m, undefined, { page: "Nobody clicked the ad, so nobody came.", emails: "The page test didn’t finish." }));
      expect(c).toMatchObject({ people: 10, noticed: 10, clicked: 0, arrived: 0, signed: 0, stillThere: 0 });
      expect(c.rows).toHaveLength(10);
      expect(c.rows.every((r) => !r.clicked && r.signed === null && r.lastOpened === null)).toBe(true);
      expect(E.campaignSteps(c).slice(2).every((s) => s.n === null)).toBe(true);
      expect(text).toContain(E.noClicks(ad));
      expect(text).not.toMatch(/NaN|undefined|null|0 of 0|didn’t finish/);
    }
  });
  it("three clicked and nobody signed up", () => {
    const ad = adRun([1, 2, 3]), p = pageRun(ad, [{}, {}, {}]), html = said(E.campaignFigures(ad, p, null, undefined, { emails: "Nobody signed up on the page, so nobody got the emails." }));
    expect(E.campaign(ad, p, null)).toMatchObject({ clicked: 3, arrived: 3, signed: 0, stillThere: 0 });
    expect(html).toContain(E.noSignups(ad, 3));
    expect(html.split("so nobody got the emails")).toHaveLength(2);
    expect(html).toContain("“Page 2”");
    expect(html).toContain("0 of 3 signed up");
  });
  it("follows three people to the last email", () => {
    const ad = adRun([1, 2, 3, 4, 5]), p = pageRun(ad, [final, final, final, {}, null]);
    const m = emailRun(p, [{ paths: all3 }, { paths: ["/", "/email", "/d/2/", "/d/2/email", "/d/2/email/unsubscribe/1"] }, { paths: ["/", "/d/2/", "/d/3/"] }]);
    const c = E.campaign(ad, p, m)!;
    expect(c).toMatchObject({ people: 10, noticed: 10, clicked: 5, arrived: 4, signed: 3, readers: 3, emails: [{ n: 1, opened: 2 }, { n: 2, opened: 2 }, { n: 3, opened: 1 }], stillThere: 2 });
    expect(E.campaignSteps(c)).toEqual([
      { title: "Saw the ad", n: 10, of: 10 }, { title: "Clicked", n: 5, of: 10 }, { title: "Stayed on the page", n: 3, of: 4 }, { title: "Signed up", n: 3, of: 4 },
      { title: "Opened email 1", n: 2, of: 3 }, { title: "Opened email 2", n: 2, of: 3 }, { title: "Opened email 3", n: 1, of: 3 }, { title: "Still on the list at the end", n: 2, of: 3 },
    ]);
    expect(c.rows.map((r) => [r.clicked, r.signed, r.lastOpened, r.stopped]).slice(0, 6)).toEqual([[true, true, 3, null], [true, true, 2, "Email 2"], [true, true, null, null], [true, false, null, "Page 4"], [true, null, null, null], [false, null, null, "Ad 6"]]);
    expect(c.rows.map((r) => r.where).slice(0, 6)).toEqual(["Still on the list after the last email", "Unsubscribed at email 2", "Still on the list, but opened no email", "Opened the page and didn’t sign up", "Clicked, but didn’t finish the visit to the page", "Saw the ad and didn’t click"]);
    const text = said(E.campaignFigures(ad, p, m));
    expect(text).toContain("10 people → 10 of 10 saw the ad → 5 of 10 clicked → 3 of 4 stayed on the page → 3 of 4 signed up → 2 of 3 opened email 1 → 2 of 3 opened email 2 → 1 of 3 opened email 3 → 2 of 3 still on the list at the end");
    expect(text).toContain("1 of the 5 people who clicked didn’t finish the visit to the page.");
    for (const r of c.rows) expect(text).toContain(r.persona.name);
    expect(text.trimEnd().endsWith("Simulated people are good at finding where a campaign loses them. They don’t predict click-through, sign-ups or sales.")).toBe(true);
    expect(text).not.toMatch(/NaN|undefined/);
  });
  it("nobody is counted in a stage they didn't reach, whatever a later test holds", () => {
    const ad = adRun([1, 2]), p = pageRun(ad, [final, {}]), m = emailRun(p, [{ paths: all3 }]);
    // Visits of someone who never signed up, and on the page of someone who never clicked.
    m.visits.push({ ...m.visits[0]!, id: "V02", persona: ten[1]! });
    p.visits.push({ ...p.visits[0]!, id: "V03", persona: ten[7]! });
    expect(E.campaign(ad, p, m)).toMatchObject({ clicked: 2, arrived: 2, signed: 1, readers: 1, emails: [{ opened: 1 }, { opened: 1 }, { opened: 1 }], stillThere: 1 });
  });
  it("a stage without a report yet says nothing about anyone", () => {
    const ad = adRun([1, 2]), p = pageRun(ad, [final, {}]), half = { ...p, analysis: undefined };
    const c = E.campaign(ad, half, null)!;
    expect(c.rows.slice(0, 2).map((r) => [r.signed, r.stopped, r.where])).toEqual([[null, null, "Clicked the ad"], [null, null, "Clicked the ad"]]);
    expect(E.campaignSteps(c).map((s) => s.n)).toEqual([10, 2, null, null, null]);
    const text = said(E.campaignFigures(ad, half, null));
    expect(text).not.toContain(E.noSignups(ad, 2));
    expect(text).toContain("The page has no report yet.");
    expect(said(E.campaignFigures(ad, null, null, undefined, { page: "The page couldn’t be opened." }))).toContain("The page couldn’t be opened.");
    const later = E.campaign(ad, p, waiting(emailRun(p, [])))!;
    expect(later.rows[0]).toMatchObject({ signed: true, lastOpened: null, stopped: null, where: "Signed up" });
    expect(E.campaignSteps(later).slice(4).map((s) => s.n)).toEqual([null, null, null, null]);
    expect(said(E.campaignFigures(ad, p, null))).toContain("The emails have no report yet.");
  });
  it("an email reader stopped by the study's limit didn't give up, and one who ran out of patience did", () => {
    const ad = adRun([1, 2, 3, 4]), p = pageRun(ad, [final, final, final, final]);
    const m = emailRun(p, [{ paths: ["/", "/email"], leaveReason: "time_up" }, { paths: ["/", "/email"], leaveReason: "ran_out_of_patience" }, { paths: ["/", "/email", "/email/spam"] }, { paths: ["/"], leaveReason: "ran_out_of_patience" }]);
    const c = E.campaign(ad, p, m)!;
    expect(c.rows.slice(0, 4).map((r) => [r.where, r.stopped])).toEqual([["The study’s step limit ended the visit after email 1", null], ["Stopped opening after email 1", "Email 2"], ["Reported email 1 as spam", "Email 3"], ["Stopped before opening an email", "Email 4"]]);
    expect(c.stillThere).toBe(0);
  });
  it("someone who pressed the final button on the first screen stayed, and someone who didn't notice the ad isn't counted as seeing it", () => {
    const ad = adRun([1]);
    ad.visits[1] = { ...ad.visits[1]!, interview: { ...ad.visits[1]!.interview!, noticed: false } };
    const c = E.campaign(ad, pageRun(ad, [final]), null)!;
    expect(c).toMatchObject({ noticed: 9, stayed: 1 });
    expect(c.rows[1]!.where).toBe("Didn’t notice the ad");
  });
  it("is null for anything that doesn't begin with an ad", () => {
    expect(E.campaign({ ...base, setup: page }, null, null)).toBeNull();
    expect(E.campaignFigures({ ...base, setup: page }, null, null)).toBe("");
    expect(E.campaignFigures({ ...adRun([]), visits: [] }, null, null)).toBe("");
  });
});

describe("the campaign as a file", () => {
  it("holds the funnel and the caveat, and escapes what people and brands wrote", () => {
    const ad = adRun([1]), p = pageRun(ad, [{ words: "<img src=x onerror=alert(1)>" }]), html = E.campaignHtml(ad, p, null, { host: "larkfield.example<b>", brand: { company: "Agency", color: "#112233" } as never, broke: { page: "<i>Broke</i>" } });
    expect(html).toContain("<title>Agency: larkfield.example&lt;b&gt;, whole campaign</title>");
    expect(html).not.toMatch(/<img src=x|<i>Broke|<script|https?:\/\/(?!www\.w3\.org)/);
    expect(said(html)).toContain("signed up");
    expect(said(html)).toContain("They don’t predict click-through, sign-ups or sales.");
  });
  it("says once what signed up counts, as soon as someone could sign up", () => {
    const ad = adRun([1, 2]), html = said(E.campaignHtml(ad, pageRun(ad, [final, { interview: { intent: "act_now" } }]), null, { host: "larkfield.example" }));
    expect(E.SIGNED_UP).toBe("“Signed up” also counts people who only said they would act now.");
    expect(html).toContain("2 of 2 signed up");
    expect(html.split(E.SIGNED_UP)).toHaveLength(2);
    expect(html.split(E.CAMPAIGN_CAVEAT)).toHaveLength(2);
    expect(said(E.campaignFigures(adRun([]), null, null))).not.toContain(E.SIGNED_UP);
  });
  it("an ad-to-page pair keeps every word", () => {
    const ad = adRun([1, 2], search), side = pageRun(ad, [final, { words: "Not for me", interview: { intent: "act_now" } }]);
    expect(createHash("sha256").update(E.journeyHtml(ad, side, { host: "larkfield.example" })).digest("hex").slice(0, 16)).toBe("32469cc65e41de84");
  });
});

describe("what a run knows about itself", () => {
  const cut = { id: "cut", area: "layout", title: "How much was shown", result: "warning", detail: "Only the first 30 of 44 were shown.", examples: [], weight: 0 } as unknown as E.Check;
  it("isn't lost when a later step's people are worked out", () => {
    const p = pageRun(adRun([1]), [final]), r = { ...emailRun(p, []), audit: { ...base.audit!, checks: [cut] } };
    expect(E.cutNote({ ...r, setup: E.campaignSetup(r.setup, p) })).toBe(cut.detail);
    const kept = { ...emails, languages: ["de"], pages: 3, remembers: { [ten[0]!.id]: ["Something"] }, audience: { set: "a", name: "A" } } as unknown as E.Setup, { situations: _s, personas: _p, mode: _m, devices: _d, ...rest } = E.campaignSetup(kept, p), { personas: _q, mode: _n, devices: _e, ...was } = kept;
    expect(rest).toEqual(was);
  });
});
