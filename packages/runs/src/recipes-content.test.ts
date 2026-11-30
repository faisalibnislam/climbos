// The content, ads, experiments and insights recipes end to end against the
// in-memory workspace (./testing.ts): plan with real numbers, estimate, run,
// what was made and recorded for undo, and what waits for approval.
import { describe, expect, it } from "vitest";
import { actionFor } from "./actions";
import { postSlots, questionsIn, fitText, localToUtc, templateCopy } from "./actions/content";
import { fixFor, nameFor } from "./actions/insights";
import { currentOffer, experimentPlan, perVersion, withOffer } from "./actions/experiments";
import { budgetMinor, suggestCap } from "./actions/ads";
import { checkCopy } from "./ai/copy";
import { planProportion } from "../../experiments/src/planner";
import { executeRun } from "./engine";
import { planRun, replanRun, describeRun } from "./plan";
import { missingInputs } from "./inputs";
import { RECIPES } from "./recipes";
import { fakeId, fakeWorld, planFacts, RUN } from "./testing";
import type { FeedbackItem, LandingPageDoc } from "./content-types";
import type { PlanContext, PlanFacts } from "./types";

const NOW = new Date("2026-11-30T12:00:00Z");
const ctxOf = (data: PlanContext["data"], over: Partial<PlanFacts> = {}): PlanContext => ({ facts: planFacts(over), data, now: NOW });
const social = { connections: { gmail: "connected" as const, social_linkedin: "connected" as const, social_facebook: "connected" as const } };
const deps = (w: ReturnType<typeof fakeWorld>) => ({ services: w.services, store: w.store, now: () => NOW });

const fb = (text: string, over: Partial<FeedbackItem> = {}): FeedbackItem => ({ id: fakeId(), source: "review", author: "Ann Lee", rating: 5, text, createdAt: "2026-11-20T10:00:00Z", sentiment: 0.6, ...over });
const seed = (w: ReturnType<typeof fakeWorld>, items: FeedbackItem[]) => items.forEach((f) => w.world.feedback.set(f.id, f));

describe("scheduling and copy helpers", () => {
  it("spreads posts weekly on the weekday, in the owner's time zone, never in the next day, around taken hours", () => {
    const slots = postSlots({ count: 4, weeks: 4, weekday: "tue", hour: 10, from: NOW, now: NOW, tz: "America/Chicago", taken: ["2026-12-01T16:00:00.000Z"] });
    // Tuesday 1 December 10:00 in Chicago is 16:00 UTC; that hour is taken, so it moves to 11:00.
    expect(slots).toEqual(["2026-12-01T17:00:00.000Z", "2026-12-08T16:00:00.000Z", "2026-12-15T16:00:00.000Z", "2026-12-22T16:00:00.000Z"]);
    expect(postSlots({ count: 3, weeks: 1, weekday: "mon", hour: 9, from: NOW, now: NOW, tz: null, taken: [] })).toEqual(["2026-12-07T09:00:00.000Z", "2026-12-09T09:00:00.000Z", "2026-12-11T09:00:00.000Z"]);
    expect(localToUtc(2026, 7, 1, 10, "Europe/London").toISOString()).toBe("2026-07-01T09:00:00.000Z");
    expect(localToUtc(2026, 7, 1, 10, "Not/AZone").toISOString()).toBe("2026-07-01T10:00:00.000Z");
  });

  it("finds customers' questions, fits text to a network without cutting words, and writes plain templates", () => {
    expect(questionsIn(["Great service. Do you work on Saturdays? Thanks!", "do you work on saturdays?", "How much is a check-up?"])).toEqual(["Do you work on Saturdays?", "How much is a check-up?"]);
    const t = fitText("First sentence is here. Second sentence is a lot longer and goes past the limit for sure.", 60, "https://x.example");
    expect(t).toBe("First sentence is here.\n\nhttps://x.example");
    expect(t.length).toBeLessThanOrEqual(60);
    const sender = { business: "Bright Smile", offerings: "booking pages", customers: "dental clinics", website: null };
    expect(templateCopy({ kind: "review_reply", sender, topic: "A 2-star review", quote: { text: "Late and rude", author: "Bo Jones", rating: 2 }, maxLength: 600 }).body).toMatch(/^Bo, thank you .* sorry/);
    expect(templateCopy({ kind: "post", sender, topic: "Do you work on Saturdays?", maxLength: 300 }).body).toContain("“Do you work on Saturdays?”");
  });

  it("checks AI copy: no invented numbers, no strange links, no offers in review replies", () => {
    const sender = { business: "Bright Smile", offerings: "booking pages", customers: "dental clinics", website: null };
    const input = { kind: "review_reply" as const, sender, topic: "A 2-star review", quote: { text: "Waited ages", author: null, rating: 2 }, maxLength: 600 };
    expect(checkCopy({ title: "Reply", body: "Thank you for telling us. We're sorry about the wait; please get in touch so we can put it right." }, input).ok).toBe(true);
    expect(checkCopy({ title: "Reply", body: "Sorry! Here is a 50% discount for your next visit, we promise it won't happen again." }, input)).toMatchObject({ ok: false });
    expect(checkCopy({ title: "Post", body: "Book now at https://evil.example and save time on every single appointment you make." }, { ...input, kind: "post" })).toEqual({ ok: false, reasons: ["unknown link"] });
  });

  it("names customers the way the owner chose", () => {
    expect(nameFor("ann lee", "first_name")).toBe("Ann");
    expect(nameFor("Ann Lee", "initials")).toBe("A. L.");
    expect(nameFor("Ann Lee", "anonymous")).toBe("A happy customer");
    expect(nameFor(null, "first_name")).toBe("A happy customer");
  });

  it("matches complaint themes to fixes and playbooks", () => {
    expect(fixFor("waiting time", []).playbook?.key).toBe("follow-up-unbooked-enquiries");
    expect(fixFor("price", []).playbook).toMatchObject({ key: "show-a-starting-price", href: "pages" });
    expect(fixFor("parking", ["no parking nearby"]).playbook).toBeNull();
  });

  it("plans an experiment from a page's numbers, and changes only the offer", () => {
    expect(perVersion(0.05)).toBe(planProportion({ baselineRate: 0.05, mde: 0.2 }).perVariation);
    expect(experimentPlan({ views: 3000, responses: 150 })).toMatchObject({ baselineValue: 5, mde: 0.2, dailyUnits: 100, plannedUnitsPerVariation: 8158, plannedDays: 164 });
    expect(experimentPlan({ views: 10, responses: 1 }).plannedUnitsPerVariation).toBeNull();
    const data = { root: { props: { title: "x" } }, content: [{ type: "Hero", props: { id: "h", headline: "Old", subheadline: "Book a visit", primaryLabel: "Get a quote" } }, { type: "LeadForm", props: { id: "f", anchor: "contact" } }] };
    expect(currentOffer(data)).toBe("Book a visit · Get a quote");
    const v = withOffer(data, { headline: "Free first visit", subheadline: "No obligation" });
    expect(v.content[0]!.props).toMatchObject({ headline: "Free first visit", subheadline: "No obligation", primaryLabel: "Get a quote" });
    expect(v.content[1]).toEqual(data.content[1]);
    expect(data.content[0]!.props.headline).toBe("Old");
    expect(withOffer({ content: [{ type: "LeadForm", props: { anchor: "contact" } }] }, { headline: "H", subheadline: "S" }).content[0]!.props).toMatchObject({ headline: "H", primaryHref: "#contact" });
  });

  it("ad budgets are whole cents set by the owner; suggestions round up and never pass the existing cap", () => {
    const b = budgetMinor();
    expect(b.parse(undefined)).toBeNull();
    expect(b.parse(0)).toBeNull();
    expect(b.parse(25_000)).toBe(25_000);
    expect(b.parse(9e12)).toBe(2_000_000_000);
    expect(suggestCap(0, null)).toBe(30_000);
    expect(suggestCap(123_456, null)).toBe(130_000);
    expect(suggestCap(123_456, 50_000)).toBe(50_000);
  });

  it("clamps action params and estimates with real numbers", () => {
    const draft = actionFor("content.draft");
    const p = draft.params.parse({ channels: ["linkedin", "myspace", "linkedin"], max: 999, link: "brightsmile.example" });
    expect(p).toMatchObject({ channels: ["linkedin"], max: 16, link: "https://brightsmile.example/" });
    expect(draft.estimate(p, { facts: planFacts() })).toMatchObject({ credits: 16, aiCredits: 16, text: "Write 16 drafts for LinkedIn and put them in the calendar" });
    expect(actionFor("content.request_publish").estimate(actionFor("content.request_publish").params.parse({ expected: 3 }), { facts: planFacts() })).toMatchObject({ approval: true, credits: 0 });
    expect(actionFor("insights.reply_drafts").params.parse({ max: 500, ids: ["nope"] })).toMatchObject({ max: 25, ids: [] });
    expect(actionFor("ads.set_cap").estimate(actionFor("ads.set_cap").params.parse({ cap: 30_000, currency: "GBP" }), { facts: planFacts() }).text).toBe("Set your monthly ad cap to £300.00: climbOS pauses its campaigns before they pass it");
    expect(actionFor("ads.set_cap").params.parse({ currency: "JPY" }).currency).toBe("USD");
  });
});

describe("plan-steady-helpful-content", () => {
  const recipe = RECIPES.get("plan-steady-helpful-content")!;

  it("plans from the profile with connected channels, estimates credits, and asks for a connection when there's none", async () => {
    const w = fakeWorld();
    const plan = await planRun(recipe, ctxOf(w.data, social));
    expect(plan.params.channels).toEqual(["linkedin", "facebook"]);
    expect(plan.params.themes[0]).toBe("How patient booking websites works and what it costs");
    expect(plan.estimate.credits).toBe(4);
    expect(plan.estimate.approval).toBe(true);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Plan 4 posts over the next 4 weeks, from Tuesday at 10:00, about “How patient booking websites works and what it costs” and “Common mistakes dental clinics make, and how to avoid them”",
      "Write 4 drafts for LinkedIn and Facebook and put them in the calendar",
      "Send the 4 posts to Approvals: nothing is posted until you approve",
    ]);
    expect(plan.missing).toEqual([]);
    const none = await planRun(recipe, ctxOf(w.data));
    expect(none.missing).toEqual(["channels", "social"]);
    const sc = describeRun(recipe, plan.params, [], { facts: planFacts({ connections: { ...social.connections, search_console: "connected" } }) });
    expect(sc.inputs.find((i) => i.key === "themes")?.help).toContain("only keeps its totals");
    const edited = await replanRun(recipe, plan.params, { posts: 99, blogs: 1 }, [], ctxOf(w.data, social));
    expect(edited.params.posts).toBe(12);
    expect(edited.estimate.credits).toBe(13);
  });

  it("runs: answers customers' questions first, drafts posts and a blog, sends each post for approval; undo has every item", async () => {
    const w = fakeWorld();
    seed(w, [fb("Lovely team. Do you take walk-in patients?", { sentiment: 0.4 })]);
    const params = recipe.params.parse({ themes: ["Flossing tips"], posts: 3, blogs: 1, weeks: 2, channels: ["linkedin", "facebook", "x"], link: "https://brightsmile.example/book", weekday: "wed", hour: 9 });
    const r = await executeRun(recipe, params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const posts = [...w.world.posts.values()];
    expect(posts).toHaveLength(4);
    expect(posts.filter((x) => x.kind === "blog")).toHaveLength(1);
    expect(posts.filter((x) => x.status === "pending")).toHaveLength(3);
    expect(posts.find((x) => x.kind === "blog")!.channels).toEqual([]);
    // X isn't connected, so it was left out.
    for (const x of posts.filter((x) => x.kind === "social")) expect(x.channels).toEqual(["linkedin", "facebook"]);
    expect(w.world.copies.map((c) => c.topic)).toEqual(["Do you take walk-in patients?", "Flossing tips", "Do you take walk-in patients?", "Flossing tips"]);
    expect(posts.every((x) => x.body.endsWith("https://brightsmile.example/book"))).toBe(true);
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Planned 4 pieces from Wed 2 Dec, 09:00 to Fri 11 Dec, 09:00; 2 answer questions customers asked.",
      "Put 4 drafts in your calendar. 1 blog draft is for your own website: climbOS can't publish blogs, so post it there. X isn't connected, so it was left out.",
      "3 posts wait in Approvals. Edit any of them in Content first; nothing is posted until you approve.",
    ]);
    expect(w.store.items.filter((i) => i.kind === "content_item")).toHaveLength(4);
    expect(w.store.items[0]!.link).toMatch(/^calendar\//);
  });

  it("falls back to written copy when AI fails, and the weekly repeat continues after what's planned", async () => {
    const w = fakeWorld({ copying: "credits" });
    const params = recipe.params.parse({ themes: ["Whitening"], posts: 4, weeks: 4, channels: ["linkedin"] });
    await executeRun(recipe, params, RUN, null, deps(w));
    // Drafts run three at a time, so up to three asked before the first said the credits ran out.
    expect(w.world.copies.length).toBeLessThanOrEqual(3);
    expect([...w.world.posts.values()][0]!.body).toContain("Whitening");
    const weekly = recipe.weekly!(params);
    expect(weekly).toMatchObject({ weeks: 1, posts: 1, continueAfterPlanned: true, startOn: null });
    const last = Math.max(...[...w.world.posts.values()].map((x) => Date.parse(x.scheduledAt!)));
    w.world.copying = "ok";
    await executeRun(recipe, weekly, RUN, null, deps(w));
    const added = [...w.world.posts.values()].slice(4);
    expect(added).toHaveLength(1);
    expect(Date.parse(added[0]!.scheduledAt!)).toBeGreaterThan(last);
  });

  it("fails plainly before drafting when no social account is connected", async () => {
    const w = fakeWorld({ social: [] });
    const r = await executeRun(recipe, recipe.params.parse({ themes: ["Tips"], posts: 2, channels: ["linkedin"] }), RUN, null, deps(w));
    expect(r).toMatchObject({ status: "failed", error: "Connect a social account in Content first (LinkedIn, Facebook, X, Threads or Bluesky), then try again." });
    expect(w.world.posts.size).toBe(0);
  });
});

describe("share-customer-stories", () => {
  const recipe = RECIPES.get("share-customer-stories")!;

  it("offers happy reviews, asks for permission, and asks for feedback when there's none", async () => {
    const w = fakeWorld();
    seed(w, [fb("The team rebuilt our booking page and patients now book online every evening."), fb("Terrible.", { rating: 1, sentiment: -0.8 }), fb("Good", { rating: 5 })]);
    const plan = await planRun(recipe, ctxOf(w.data, social));
    expect(plan.params.candidates).toHaveLength(1);
    expect(plan.params.picks).toHaveLength(1);
    expect(plan.missing).toEqual(["permission"]);
    const ok = await replanRun(recipe, plan.params, { permission: "yes" }, [], ctxOf(w.data, social));
    expect(ok.missing).toEqual([]);
    expect(ok.estimate.credits).toBe(1);
    const not = await replanRun(recipe, ok.params, { permission: "no" }, [], ctxOf(w.data, social));
    expect(not.missing).toEqual(["permission"]);
    const empty = await planRun(recipe, ctxOf(fakeWorld().data, { ...social, counts: { companies: 0, contactsWithEmail: 0, openDeals: 0, feedback: 0 } }));
    expect(empty.missing).toEqual(["feedbackSource", "picks", "permission"]);
  });

  it("runs: posts in the customer's exact words, a testimonial snippet, and each post waits for approval", async () => {
    const w = fakeWorld();
    const story = fb("They rebuilt our booking page & patients now book online <every> evening.", { author: "ann lee" });
    seed(w, [story]);
    const params = recipe.params.parse({ candidates: [story], picks: [story.id], permission: "yes", naming: "first_name", channels: ["linkedin", "facebook"], link: "https://brightsmile.example" });
    const r = await executeRun(recipe, params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const post = [...w.world.posts.values()][0]!;
    expect(post.body).toContain(`“${story.text}”\n— Ann`);
    expect(post.status).toBe("pending");
    expect(w.world.copies[0]).toMatchObject({ kind: "story" });
    expect(r.state.briefs[0]).toMatchObject({ kind: "copy", title: "Testimonials for your website" });
    expect(r.state.briefs[0]!.items[0]!.snippet).toContain("&amp; patients now book online &lt;every&gt; evening");
  });

  it("won't run without permission, even if stored params skip the screen", async () => {
    const w = fakeWorld();
    const story = fb("They rebuilt our booking page and patients now book online.");
    seed(w, [story]);
    const r = await executeRun(recipe, { candidates: [story], picks: [story.id], permission: "no", channels: ["linkedin"] }, RUN, null, deps(w));
    expect(r).toMatchObject({ status: "failed", error: "Confirm you have permission to quote these customers first." });
    expect(w.world.posts.size).toBe(0);
  });
});

describe("cap-ad-spend-while-testing", () => {
  const recipe = RECIPES.get("cap-ad-spend-while-testing")!;
  const account = { id: fakeId(), platform: "meta" as const, name: "Bright Smile Ads", currency: "GBP", monthSpentMinor: 12_040, last30Minor: 41_000, syncedAt: null, syncError: null };

  it("shows real spend, leaves the amount to the owner, and asks to connect when there's no account", async () => {
    const w = fakeWorld({ adAccounts: [account], adCap: { minor: 80_000, currency: "GBP" } });
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.params).toMatchObject({ cap: null, currency: "GBP", monthSpent: 12_040, last30: 41_000, existing: 80_000 });
    expect(plan.missing).toEqual(["cap"]);
    expect(plan.inputs[0]!.help).toBe("Bright Smile Ads: £120.40 spent this month, £410.00 in the last 30 days. Your cap now: £800.00 a month. A testing cap of about £450.00 a month would be a safe start. Only the workspace owner can set or raise it.");
    expect(plan.estimate.credits).toBe(0);
    const none = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(none.missing).toEqual(["cap", "adAccount"]);
  });

  it("runs: sets the cap, turns the guard's alerts on, writes the platform limits brief; undo info is recorded", async () => {
    const w = fakeWorld({ adAccounts: [account], adCap: { minor: 80_000, currency: "GBP" } });
    const r = await executeRun(recipe, recipe.params.parse({ cap: 45_000, currency: "GBP", alerts: "on" }), RUN, null, deps(w));
    expect(r.status).toBe("done");
    expect(w.world.adCap).toEqual({ minor: 45_000, currency: "GBP" });
    expect(w.world.adAlerts).toEqual({ email: true, push: true });
    expect(r.state.steps[0]!.summary).toBe("Set your monthly ad cap to £450.00. It was £800.00. Spent so far this month: £120.40.");
    expect(w.store.items.map((i) => [i.kind, i.undo])).toEqual([
      ["ad_spend_cap", { previous: 80_000, previous_currency: "GBP", set: 45_000, currency: "GBP" }],
      ["notification_pref", { category: "ads", email: false, push: true, user: RUN.startedBy }],
      ["fix_brief", undefined],
    ]);
    expect(r.state.briefs[0]!.items[0]!.where).toContain("Account spending limit");
  });

  it("an editor can't raise the cap: the run says so plainly", async () => {
    const w = fakeWorld({ adAccounts: [account], adCap: { minor: 10_000, currency: "GBP" }, isOwner: false });
    const r = await executeRun(recipe, recipe.params.parse({ cap: 45_000, currency: "GBP" }), RUN, null, deps(w));
    expect(r).toMatchObject({ status: "failed", error: "Only the workspace owner can set or raise the monthly ad cap." });
    expect(missingInputs(recipe.inputs(recipe.params.parse({}), planFacts(), []), recipe.params.parse({}) as Record<string, unknown>, planFacts()).map((s) => s.key)).toEqual(["cap", "adAccount"]);
  });
});

describe("test-stronger-offer", () => {
  const recipe = RECIPES.get("test-stronger-offer")!;
  const page = (over: Partial<LandingPageDoc> = {}): LandingPageDoc & { approvalId: null } => ({
    id: fakeId(),
    slug: "home",
    title: "Home",
    status: "published",
    views: 3000,
    responses: 150,
    offer: "Book a visit · Get a quote",
    data: { root: { props: {} }, content: [{ type: "Hero", props: { id: "h", headline: "Old", subheadline: "Book a visit", primaryLabel: "Get a quote" } }] },
    seoTitle: "Home",
    seoDescription: null,
    themeColor: "#1f5f8b",
    approvalId: null,
    ...over,
  });

  it("picks the most visited page, suggests an offer for the owner to confirm, and takes the model's", async () => {
    const w = fakeWorld();
    const p1 = page();
    w.world.pages.set(p1.id, p1);
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.params).toMatchObject({ pageId: p1.id, offer: "A free 20-minute call to plan your first step", current: "Book a visit · Get a quote" });
    expect(plan.inputs.find((i) => i.key === "offer")?.guessed).toBe(true);
    expect(plan.estimate.credits).toBe(1);
    expect(plan.estimate.approval).toBe(true);
    const ai = await planRun(recipe, ctxOf(w.data), async () => ({ offer: "Free first check-up for new patients" }));
    expect(ai.params.offer).toBe("Free first check-up for new patients");
    const none = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(none.inputs[0]).toMatchObject({ key: "mode", label: "You have no climbOS landing page yet" });
  });

  it("runs on a climbOS page: a variant with only the offer changed, an experiment planned from its numbers, both in Approvals", async () => {
    const w = fakeWorld();
    const p1 = page();
    w.world.pages.set(p1.id, p1);
    const r = await executeRun(recipe, recipe.params.parse({ pages: [p1], pageId: p1.id, offer: "Free first visit", current: "Book a visit" }), RUN, null, deps(w));
    expect(r.status).toBe("done");
    const variant = [...w.world.pages.values()].find((x) => x.slug === "home-offer")!;
    expect((variant.data as { content: { props: Record<string, unknown> }[] }).content[0]!.props).toMatchObject({ headline: "Now: Free first visit", primaryLabel: "Get a quote" });
    expect(variant.approvalId).not.toBeNull();
    expect(p1.approvalId).toBeNull();
    const exp = [...w.world.experiments.values()][0]!;
    expect(exp).toMatchObject({ plannedUnitsPerVariation: 8158, baselineValue: 5, variations: [{ key: "control", name: "Current page (/p/clinic/home)" }, { key: "offer", name: "Stronger offer (/p/clinic/home-offer)" }] });
    expect(exp.approvalId).not.toBeNull();
    expect(r.state.steps[2]!.summary).toContain("climbOS pages don't split visitors by themselves yet");
    expect(w.store.items.map((i) => i.kind)).toEqual(["landing_page", "experiment"]);
  });

  it("without a page: makes one from the profile plus the variant; or a brief for the owner's own site", async () => {
    const w = fakeWorld();
    const r = await executeRun(recipe, recipe.params.parse({ mode: "climbos", offer: "Free first visit" }), RUN, null, deps(w));
    expect(r.status).toBe("done");
    expect([...w.world.pages.values()].map((x) => [x.slug, !!x.approvalId])).toEqual([
      ["bright-smile-agency", true],
      ["bright-smile-agency-offer", true],
    ]);
    const own = fakeWorld();
    const o = await executeRun(recipe, recipe.params.parse({ mode: "own_site", offer: "Free first visit", website: "https://brightsmile.example" }), RUN, null, deps(own));
    expect(o.status).toBe("done");
    expect(own.world.pages.size).toBe(0);
    expect(o.state.briefs[0]).toMatchObject({ kind: "fix", title: "A second version of your page with the new offer" });
    expect([...own.world.experiments.values()][0]!.variations.map((v) => v.name)).toEqual(["Your current page", "Page with the new offer"]);
  });
});

describe("read-complaints-first", () => {
  const recipe = RECIPES.get("read-complaints-first")!;

  it("asks for feedback (CSV or Livoform) when there's none, and is weekly", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data, { counts: { companies: 0, contactsWithEmail: 0, openDeals: 0, feedback: 0 } }));
    expect(plan.missing).toEqual(["feedbackSource"]);
    expect(plan.inputs[0]!.providers).toEqual(["livoform"]);
    expect(plan.estimate.credits).toBe(0);
    expect(recipe.repeatable).toBe(true);
  });

  it("runs: groups complaints into themes and reports the top ones with quotes and fixes", async () => {
    const w = fakeWorld();
    seed(w, [
      fb("The waiting room was full and the waiting went on for an hour.", { rating: 2, sentiment: -0.4 }),
      fb("Long waiting again, nobody told us anything.", { rating: 1, sentiment: -0.6 }),
      fb("Lovely staff and quick appointment.", { rating: 5 }),
    ]);
    const r = await executeRun(recipe, recipe.params.parse({ days: 90, top: 2 }), RUN, null, deps(w));
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Read 3 pieces of feedback: 2 read as a complaint, across 1 theme.");
    const brief = r.state.briefs[0]!;
    expect(brief).toMatchObject({ kind: "report", title: "Your top 1 complaint" });
    expect(brief.items[0]).toMatchObject({ what: "“waiting”: 2 complaints (67% of feedback mentions it)", href: "journeys" });
    expect(brief.items[0]!.why).toContain("Playbook: Follow up every enquiry that didn't book".slice(0, 20));
    expect(brief.items.at(-1)!.why).toContain("Playbook: Reply to every review, good or bad.");
  });
});

describe("reply-to-every-review", () => {
  const recipe = RECIPES.get("reply-to-every-review")!;

  it("lists reviews to reply to, all picked, with an honest note that nothing is posted", async () => {
    const w = fakeWorld();
    seed(w, [fb("Great work."), fb("Late and rude.", { rating: 1, author: "Bo Jones" }), fb("Survey answer", { source: "survey" })]);
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.params.reviews).toHaveLength(2);
    expect(plan.params.picks).toHaveLength(2);
    expect(plan.estimate.credits).toBe(2);
    expect(plan.estimate.steps[0]!.text).toBe("Write 2 replies to copy and post yourself (climbOS can't post to review sites)");
    expect(plan.inputs.find((i) => i.key === "picks")!.help).toContain("can't post replies on Google, Yelp");
  });

  it("runs: a copy-ready reply per review, signed, and posts nothing", async () => {
    const w = fakeWorld({ copying: "fail" });
    const bad = fb("Late and rude.", { rating: 1, author: "Bo Jones" });
    const good = fb("Great work on our site.", { rating: 5 });
    seed(w, [bad, good]);
    const r = await executeRun(recipe, recipe.params.parse({ reviews: [bad, good], picks: [bad.id], signoff: "Ann" }), RUN, null, deps(w));
    expect(r.status).toBe("done");
    const brief = r.state.briefs[0]!;
    expect(brief.kind).toBe("copy");
    expect(brief.items).toHaveLength(1);
    expect(brief.items[0]!.what).toBe("Reply to Bo Jones (1 star), 20 Nov 2026");
    expect(brief.items[0]!.snippet).toMatch(/^Bo, thank you .*\n\nAnn$/s);
    expect(r.state.steps[0]!.summary).toBe("Wrote 1 reply to copy. Nothing was posted: climbOS has no way to post to review sites. 1 was written from a template.");
    expect(w.world.posts.size).toBe(0);
    const weekly = recipe.weekly!(recipe.params.parse({ reviews: [bad, good], picks: [bad.id, good.id] }));
    expect(weekly).toMatchObject({ days: 7, everyReview: true, weeklyMax: 2, picks: [] });
    expect(RECIPES.get("reply-to-every-review")!.steps(weekly)[0]!.params).toMatchObject({ ids: [], max: 2, days: 7 });
  });
});
