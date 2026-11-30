// The six Journeys recipes end to end against the in-memory workspace
// (./testing.ts): plan with real numbers, estimate, run, what was made and
// recorded for undo, and the honest limits (no booking dates, no sign-up events).
import { describe, expect, it } from "vitest";
import { estimateRun, executeRun } from "./engine";
import { planRun, replanRun } from "./plan";
import { RECIPES } from "./recipes";
import { checkJourneyDraft } from "./ai/journey-draft";
import { audienceParam, countsParam, datesParam, emailText, stepsParam } from "./actions/journeys";
import { fakeId, fakeWorld, planFacts, RUN, type FakeContact } from "./testing";
import type { DealSummary, JourneyDraftInput, PlanContext } from "./types";

const NOW = new Date("2026-11-30T12:00:00Z");
const ctxOf = (data: PlanContext["data"], over = {}): PlanContext => ({ facts: planFacts(over), data, now: NOW });
const deps = (w: ReturnType<typeof fakeWorld>) => ({ services: w.services, store: w.store, now: () => NOW });

function person(w: ReturnType<typeof fakeWorld>, email: string, over: Partial<FakeContact> = {}): string {
  const id = fakeId();
  w.world.contacts.set(id, { id, email, firstName: email.split("@")[0]!, role: null, companyId: null, kind: "consumer", addedDaysAgo: 2, ...over });
  return id;
}

const deal = (over: Partial<DealSummary>): DealSummary => ({ id: fakeId(), title: "Visit", stage: "lead", companyId: null, companyName: null, contactId: null, contactName: null, email: null, idleDays: 3, closeOn: null, ...over });

function upload(w: ReturnType<typeof fakeWorld>, rows: { email: string }[]) {
  const batchId = fakeId();
  w.world.imports.set(batchId, { companies: [], contacts: rows.map((r) => ({ email: r.email, company: null, consent: "customer", kind: "consumer" })) });
  return { batchId, filename: "clients.csv", rows: rows.length, columns: ["Email", "Last visit"] };
}

const journeyOf = (w: ReturnType<typeof fakeWorld>) => [...w.world.journeys.values()].at(-1)!;

describe("registry", () => {
  it("has the six Journeys recipes, three of them weekly", () => {
    const keys = ["ask-for-reviews-after-visit", "follow-up-unbooked-enquiries", "guide-trial-users-to-first-win", "remind-clients-to-rebook", "welcome-new-customers", "win-back-lapsed-customers"];
    for (const k of keys) expect(RECIPES.get(k)?.checklist).toBeFalsy();
    expect(keys.filter((k) => RECIPES.get(k)!.repeatable).sort()).toEqual(["ask-for-reviews-after-visit", "follow-up-unbooked-enquiries", "welcome-new-customers"]);
  });
});

describe("welcome-new-customers", () => {
  const recipe = RECIPES.get("welcome-new-customers")!;

  it("plans with real numbers: who can get the emails, why the rest can't, and one credit per email", async () => {
    const w = fakeWorld();
    person(w, "ann@home.example", { consent: "customer" });
    person(w, "bo@home.example", { consent: "customer" });
    person(w, "old@home.example", { consent: "customer", addedDaysAgo: 40 });
    const lead = person(w, "cy@home.example");
    w.world.deals.set("d1", deal({ id: "d1", stage: "won", contactId: lead }));
    person(w, "gone@home.example", { consent: "customer", unsubscribed: true });
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.params.link).toBe("https://brightsmile.example/");
    expect(plan.params.counts).toMatchObject({ matched: 4, eligible: 2 });
    expect(plan.missing).toEqual([]);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Write 3 emails in your voice for a “Welcome new customers” journey: the first straight away, then 3 days later, then 4 days later",
      "Add the 2 people who can get emails now; 2 more can't (they haven't agreed to hear from you)",
      "Send the journey to Approvals: nothing goes out until you approve it",
    ]);
    expect(plan.estimate).toMatchObject({ credits: 3, aiCredits: 3, reserve: 3, approval: true });
    expect(estimateRun(recipe, plan.params, planFacts({ ownAiKey: true })).reserve).toBe(0);
    // A longer window counts again.
    const wider = await replanRun(recipe, plan.params, { withinDays: 9999 }, [], ctxOf(w.data));
    expect(wider.params.withinDays).toBe(90);
    expect(wider.params.counts?.eligible).toBe(3);
    // No customers who can get emails: the optional file input appears.
    const empty = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(empty.inputs.find((i) => i.key === "file")).toMatchObject({ kind: "file", customers: true, required: false });
    expect(empty.estimate.steps[1]!.text).toBe("Nobody can get these emails yet");
  });

  it("runs: drafts in the business's voice, adds who can get emails, and asks for one approval", async () => {
    const w = fakeWorld();
    person(w, "ann@home.example", { consent: "customer" });
    person(w, "bo@home.example", { marketingChannels: ["email"], consent: "opted_in" });
    person(w, "no@home.example");
    const lead = person(w, "won@home.example", { consent: "customer" });
    w.world.deals.set("d1", deal({ id: "d1", stage: "won", contactId: lead }));
    const plan = await planRun(recipe, ctxOf(w.data));
    const r = await executeRun(recipe, plan.params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j).toMatchObject({ name: "Welcome new customers", kind: "welcome", linkUrl: "https://brightsmile.example/", postalAddress: "1 Congress Ave, Austin TX", status: "draft", stopWhenBooked: false });
    expect(j.steps.map((s) => s.waitHours)).toEqual([0, 72, 96]);
    expect(j.steps.every((s) => s.body.includes("{{link}}") || s.subject === "Any questions so far?")).toBe(true);
    expect(w.world.journeyDrafts).toHaveLength(3);
    expect(w.world.journeyDrafts[0]).toMatchObject({ kind: "welcome", step: { index: 0, total: 3 }, sender: { business: "Bright Smile Agency" } });
    // Opted-in subscribers aren't customers; the won deal's contact is.
    expect([...j.people.keys()].map((id) => w.world.contacts.get(id)!.email).sort()).toEqual(["ann@home.example", "won@home.example"]);
    expect(j.approvalId).toBeTruthy();
    expect(w.store.items.map((i) => [i.kind, i.label])).toEqual([
      ["journey", "Welcome new customers"],
      ["journey_enrollments", "Added 2 people to “Welcome new customers”"],
    ]);
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Wrote “Welcome new customers” with 3 emails; it stays a draft until you approve it.",
      "Added 2 people to “Welcome new customers”.",
      "Sent “Welcome new customers” to Approvals. Nothing goes out until you approve it; you can change any email in Journeys first.",
    ]);
  });

  it("asks for the postal address when the business profile has none", async () => {
    const w = fakeWorld();
    w.world.postalAddress = null;
    person(w, "ann@home.example", { consent: "customer" });
    const params = recipe.params.parse({ link: "shop.example" });
    const first = await executeRun(recipe, params, RUN, null, deps(w));
    expect(first.status).toBe("needs_input");
    if (first.status !== "needs_input") return;
    expect(first.waiting).toMatchObject({ key: "postalAddress", kind: "text", phase: "run" });
    expect(w.world.journeys.size).toBe(0);
    first.state.answers.postalAddress = "2 Main St, Austin TX";
    const second = await executeRun(recipe, params, RUN, first.state, deps(w));
    expect(second.status).toBe("done");
    expect(journeyOf(w).postalAddress).toBe("2 Main St, Austin TX");
  });

  it("falls back to the templates when AI drafts fail or credits run out, and says so", async () => {
    for (const mode of ["fail", "credits"] as const) {
      const w = fakeWorld({ drafting: mode });
      person(w, "ann@home.example", { consent: "customer" });
      const r = await executeRun(recipe, recipe.params.parse({ link: "https://shop.example" }), RUN, null, deps(w));
      expect(r.status).toBe("done");
      expect(journeyOf(w).steps[0]!.subject).toBe("Thank you from {{business}}");
      expect(r.state.steps[0]!.summary).toContain("3 are the starting template");
      expect(w.world.journeyDrafts).toHaveLength(mode === "credits" ? 1 : 3);
      if (mode === "credits") expect(r.state.steps[0]!.summary).toContain("reserved credits ran out");
    }
  });

  it("weekly repeats add new customers to the same journey without asking again", async () => {
    const w = fakeWorld();
    person(w, "ann@home.example", { consent: "customer" });
    const plan = await planRun(recipe, ctxOf(w.data));
    await executeRun(recipe, plan.params, RUN, null, deps(w));
    person(w, "new@home.example", { consent: "customer" });
    const weekly = recipe.params.parse(recipe.weekly!(plan.params));
    expect(weekly).toMatchObject({ reuse: true, withinDays: 8, file: null });
    expect(estimateRun(recipe, weekly, planFacts()).steps[0]!.text).toBe("Use your “Welcome new customers” journey (or write its 3 emails again if it was removed)");
    w.store.items.length = 0;
    w.asRun("00000000-0000-4000-8000-00000000aaaa");
    const r = await executeRun(recipe, weekly, { ...RUN, scheduled: true }, null, deps(w));
    expect(r.status).toBe("done");
    expect(w.world.journeys.size).toBe(1);
    expect(journeyOf(w).people.size).toBe(2);
    expect(w.store.items.map((i) => i.kind)).toEqual(["journey_enrollments"]);
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Using your “Welcome new customers” journey.",
      "Added 1 person to “Welcome new customers”; 1 person was already in it.",
      "“Welcome new customers” still waits for approval in Approvals.",
    ]);
  });
});

describe("win-back-lapsed-customers", () => {
  const recipe = RECIPES.get("win-back-lapsed-customers")!;

  it("without store segments it needs a list; with them it shows the store's numbers", async () => {
    const none = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(none.missing).toEqual(["file"]);
    expect(none.inputs.find((i) => i.key === "store")).toMatchObject({ kind: "connection", required: false, providers: ["shopify", "woocommerce", "stripe"] });
    const w = fakeWorld();
    w.world.storeAt = "2026-11-20T10:00:00Z";
    w.world.lapsed = new Set(["ann@home.example", "bo@home.example"]);
    person(w, "ann@home.example", { consent: "customer" });
    person(w, "bo@home.example");
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.missing).toEqual([]);
    expect(plan.inputs.find((i) => i.key === "store")!.help).toBe("Your segments from 2026-11-20 show 2 lapsed customers. climbOS keeps the 10 biggest spenders per group by name, and 1 of them can get emails now.");
    expect(plan.estimate.credits).toBe(2);
  });

  it("puts the owner's offer in the first email, never one of its own, and keeps only rows lapsed long enough", async () => {
    const w = fakeWorld();
    const file = upload(w, [{ email: "old@home.example" }, { email: "recent@home.example" }, { email: "nodate@home.example" }]);
    const params = recipe.params.parse({ link: "https://shop.example", offer: "Free delivery on your next order", file, dateColumn: "Last order", dates: { "old@home.example": "2026-01-02", "recent@home.example": "2026-11-01" }, lapsedDays: 120 });
    expect(estimateRun(recipe, params, planFacts()).steps.map((s) => s.text)[2]).toBe("Add everyone it's for who can get emails, plus the people in your file who can get emails (3 rows); only those whose last order was over 120 days ago");
    const r = await executeRun(recipe, params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j.kind).toBe("win_back");
    expect(j.steps[0]!.body).toContain("As a thank you for coming back: Free delivery on your next order.");
    expect(j.steps.map((s) => s.condition)).toEqual(["always", "always"]);
    expect(w.world.journeyDrafts[0]!.facts).toEqual({ offer: "Free delivery on your next order" });
    expect([...j.people.keys()].map((id) => w.world.contacts.get(id)!.email).sort()).toEqual(["nodate@home.example", "old@home.example"]);
    expect(w.store.items.filter((i) => i.kind === "contact")).toHaveLength(3);
    const noOffer = recipe.params.parse({ link: "https://shop.example", file });
    expect(RECIPES.get("win-back-lapsed-customers")!.steps(noOffer).find((s) => s.id === "journey")!.params).toMatchObject({ facts: {} });
  });
});

describe("ask-for-reviews-after-visit", () => {
  const recipe = RECIPES.get("ask-for-reviews-after-visit")!;

  it("needs the owner's review link (climbOS can't look it up) and leaves out complaints", async () => {
    const w = fakeWorld();
    person(w, "ann@home.example", { consent: "customer" });
    const unhappy = person(w, "cross@home.example", { consent: "customer" });
    w.world.complaints.add(unhappy);
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.missing).toEqual(["reviewUrl"]);
    expect(plan.estimate.steps[1]!.text).toBe("Add the 1 person who can get emails now; leaving out 1 person with a complaint");
    const next = await replanRun(recipe, plan.params, { reviewUrl: "g.page/r/abc/review" }, [], ctxOf(w.data));
    expect(next.missing).toEqual([]);
    const r = await executeRun(recipe, next.params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j).toMatchObject({ kind: "review_request", linkUrl: "https://g.page/r/abc/review" });
    expect(j.steps.map((s) => [s.waitHours, s.condition])).toEqual([[24, "always"], [96, "not_opened"]]);
    expect(j.people.size).toBe(1);
    expect(r.state.steps[1]!.summary).toBe("Added 1 person to “Ask for a review”; left out 1 person with a complaint or a booking.");
  });
});

describe("follow-up-unbooked-enquiries", () => {
  const recipe = RECIPES.get("follow-up-unbooked-enquiries")!;

  it("reaches enquiries who agreed to emails, leaves out bookings, and stops when a deal is booked", async () => {
    const w = fakeWorld();
    person(w, "form@home.example", { source: "livoform", marketingChannels: ["email"], consent: "opted_in" });
    person(w, "asked@home.example", { source: "landing_page" });
    const booked = person(w, "booked@home.example", { consent: "opted_in" });
    w.world.deals.set("d1", deal({ id: "d1", stage: "qualified", contactId: booked }));
    w.world.deals.set("d2", deal({ id: "d2", stage: "booked", contactId: booked }));
    const plan = await planRun(recipe, ctxOf(w.data));
    expect(plan.params.counts).toMatchObject({ matched: 3, eligible: 1, booked: 1 });
    expect(plan.estimate.steps[1]!.text).toBe("Add the 1 person who can get emails now; 1 more can't (they haven't agreed to hear from you); leaving out 1 person with a booking");
    const withAnswer = await replanRun(recipe, plan.params, { answer: "Yes, we cover the whole city" }, [], ctxOf(w.data));
    const r = await executeRun(recipe, withAnswer.params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j).toMatchObject({ kind: "custom", stopWhenBooked: true });
    expect(j.steps[0]!.body).toContain("A question we hear a lot: Yes, we cover the whole city.");
    expect(j.people.size).toBe(1);
  });
});

describe("remind-clients-to-rebook", () => {
  const recipe = RECIPES.get("remind-clients-to-rebook")!;

  it("needs a client list (there's no booking source) and holds each client until they're due", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(plan.missing).toEqual(["file"]);
    expect(plan.inputs[0]).toMatchObject({ kind: "file", customers: true, dates: true, required: true });
    expect(plan.inputs[0]!.help).toContain("climbOS has no booking system");
    const w = fakeWorld();
    const file = upload(w, [{ email: "due@home.example" }, { email: "later@home.example" }, { email: "x@home.example" }]);
    const params = recipe.params.parse({ link: "https://book.example", everyDays: 42, file, dateColumn: "Last visit", dates: { "due@home.example": "2026-09-01", "later@home.example": "2026-11-20" } });
    expect(estimateRun(recipe, params, planFacts()).steps.map((s) => s.text)).toEqual([
      "Import 3 people from clients.csv, skipping duplicates and do-not-contact addresses",
      "Write 2 emails in your voice for a “Time to book again” journey: the first straight away, then 7 days later",
      "Add the people in your file who can get emails (3 rows); each held until 42 days after their last visit",
      "Send the journey to Approvals: nothing goes out until you approve it",
    ]);
    const r = await executeRun(recipe, params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j.stopWhenBooked).toBe(true);
    const by = Object.fromEntries([...j.people.entries()].map(([id, v]) => [w.world.contacts.get(id)!.email, v.startsOn]));
    expect(by).toEqual({ "due@home.example": "2026-10-13", "later@home.example": "2027-01-01" });
    expect(r.state.steps[2]!.summary).toBe("Added 2 people to “Time to book again”; skipped 1 row with no date; those not due yet wait until their day.");
  });

  it("asks what to do when the file has no dates", async () => {
    const w = fakeWorld();
    const file = upload(w, [{ email: "a@home.example" }]);
    const params = recipe.params.parse({ link: "https://book.example", file });
    const first = await executeRun(recipe, params, RUN, null, deps(w));
    expect(first.status).toBe("needs_input");
    if (first.status !== "needs_input") return;
    expect(first.waiting).toMatchObject({ key: "noDates", kind: "choice", value: "stop" });
    const stopped = await executeRun(recipe, params, RUN, { ...first.state, answers: { noDates: "stop" } }, deps(w));
    expect(stopped.status).toBe("failed");
    const now = await executeRun(recipe, params, RUN, { ...first.state, answers: { noDates: "now" } }, deps(w));
    expect(now.status).toBe("done");
    expect(journeyOf(w).people.size).toBe(1);
  });
});

describe("guide-trial-users-to-first-win", () => {
  const recipe = RECIPES.get("guide-trial-users-to-first-win")!;

  it("asks for the one action, its screen and a list of trial users, then leads every email to it", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(plan.missing.sort()).toEqual(["file", "firstWin", "link"]);
    expect(plan.inputs.find((i) => i.key === "file")!.help).toContain("no sign-up or activation events");
    const w = fakeWorld();
    const file = upload(w, [{ email: "t1@app.example" }, { email: "t2@app.example" }]);
    const params = recipe.params.parse({ firstWin: "Send your first invoice.", link: "https://app.example/invoices/new", file });
    const r = await executeRun(recipe, params, RUN, null, deps(w));
    expect(r.status).toBe("done");
    const j = journeyOf(w);
    expect(j.kind).toBe("welcome");
    expect(j.steps[0]!.body).toContain("one thing: send your first invoice.");
    expect(j.steps.every((s) => s.body.includes("{{link}}"))).toBe(true);
    expect(j.people.size).toBe(2);
    expect(w.world.journeyDrafts[0]!.facts).toEqual({ first_win: "Send your first invoice." });
  });
});

describe("params and checks", () => {
  it("clamp what the owner or model gives", () => {
    expect(audienceParam.parse({ sources: ["customers", "hackers", "customers"], withinDays: 99999, excludeBooked: "yes" })).toEqual({ sources: ["customers"], withinDays: 3650, excludeComplaints: false, excludeBooked: false });
    const steps = stepsParam.parse([{ waitHours: -5, subject: "Hi\nthere", body: "Hello <b>{{firstName}}</b>\u0000", condition: "not_purchased" }, { subject: "", body: "x" }, ...Array(9).fill({ subject: "s", body: "b" })]);
    expect(steps[0]).toEqual({ waitHours: 0, subject: "Hi there", body: "Hello b{{firstName}}/b", condition: "always", aim: "" });
    expect(steps).toHaveLength(4);
    expect(countsParam.parse({ matched: -3, eligible: 2.7, blocked: [{ reason: "<x>", count: 2 }, { reason: "", count: 1 }] })).toMatchObject({ matched: 0, eligible: 2, blocked: [{ reason: "x", count: 2 }], store: null });
    expect(datesParam.parse({ "A@B.example ": "2026-02-30", "c@d.example": "2026-02-03", nope: "2026-01-01" })).toEqual({ "c@d.example": "2026-02-03" });
    expect(emailText("a\r\n\n\n\nb", 100)).toBe("a\n\nb");
  });

  const input = (over: Partial<JourneyDraftInput> = {}): JourneyDraftInput => ({
    purpose: "a review request.",
    step: { index: 0, total: 2, aim: "Ask for a review." },
    sender: { business: "Bright Smile", offerings: "teeth cleaning", customers: "families", website: "https://brightsmile.example" },
    template: { subject: "How did we do?", body: "Hi {{firstName}},\n\nWould you leave us a review? {{link}}\n\n{{business}}" },
    linkLabel: "your review page",
    facts: {},
    kind: "review_request",
    ...over,
  });
  const good = "Hi {{firstName}},\n\nThank you for visiting Bright Smile. Would you leave us a short review? It helps other families find us: {{link}}\n\n{{business}}";

  it("check AI journey emails: placeholders, the link, no invented numbers, no review gating", () => {
    expect(checkJourneyDraft({ subject: "How was your visit?", body: good }, input()).ok).toBe(true);
    const reasons = (body: string, over: Partial<JourneyDraftInput> = {}) => {
      const r = checkJourneyDraft({ subject: "How was your visit?", body }, input(over));
      return r.ok ? [] : r.reasons;
    };
    expect(reasons(good.replace("{{link}}", "here"))).toContain("link missing");
    expect(reasons(good.replace("{{link}}", "{{link}} {{coupon}}"))).toContain("unknown placeholder coupon");
    expect(reasons(good.replace("{{link}}", "{{link}} https://evil.example"))).toContain("writes a link");
    expect(reasons(`${good} Enjoy 20% off.`)).toEqual(expect.arrayContaining([expect.stringMatching(/^invented/)]));
    expect(reasons(`${good} Enjoy 20% off.`, { facts: { offer: "20% off" } })).toEqual([]);
    expect(reasons(good.replace("Would you", "If you were happy, would you"))).toContain("asks only happy customers");
    expect(reasons(good.replace("Would you", "If you were happy, would you"), { kind: "welcome" })).toEqual([]);
    expect(reasons("Hi {{firstName}}, short {{link}}")).toContain("body length");
  });
});
