// Each of the six recipes end to end against the in-memory workspace
// (./testing.ts): plan, estimate, run, what was made and recorded for undo.
import { describe, expect, it } from "vitest";
import { executeRun } from "./engine";
import { planRun, replanRun } from "./plan";
import { PLAYBOOKS } from "@climbos/plan/advisor";
import { RECIPES, hasRecipe, recipeFor } from "./recipes";
import { stepLink } from "./recipes/fallback";
import { suggestDeal } from "./recipes/leads";
import { company, fakeId, fakeWorld, planFacts, RUN } from "./testing";
import type { DealSummary, PlanContext } from "./types";

const ctxOf = (data: PlanContext["data"], over = {}): PlanContext => ({ facts: planFacts(over), data, now: new Date("2026-11-30T12:00:00Z") });

const deal = (over: Partial<DealSummary>): DealSummary => ({ id: fakeId(), title: "Website rebuild", stage: "qualified", companyId: null, companyName: null, contactId: null, contactName: null, email: null, idleDays: 40, closeOn: null, ...over });

describe("registry", () => {
  // Playbooks without a recipe of their own yet (other modules add theirs over time).
  const withoutRecipe = PLAYBOOKS.filter((p) => !hasRecipe(p.key));

  it("has the six leads and partners recipes and a checklist for the rest", () => {
    // Other modules' recipes (journeys.test.ts and so on) are checked in their own files.
    expect([...RECIPES.keys()]).toEqual(
      expect.arrayContaining(["build-nearby-business-list", "check-in-before-renewal", "clear-stalled-deals", "import-existing-contacts", "partner-referrals", "personal-outreach-to-best-fit"]),
    );
    for (const p of withoutRecipe) expect(recipeFor(p.key)?.checklist).toBe(true);
    expect(recipeFor("no-such-playbook")).toBeNull();
  });

  it("the checklist links each step to where it's done", async () => {
    expect(stepLink("Open Measure and compare search clicks", "plan")).toBe("measure");
    expect(stepLink("Open Business profile and confirm your name", "plan")).toBe("settings");
    expect(stepLink("Send it from your own Gmail", "leads")).toBe("leads");
    const { data } = fakeWorld();
    const playbook = withoutRecipe[0];
    if (!playbook) return;
    const plan = await planRun(recipeFor(playbook.key)!, ctxOf(data));
    expect(plan.estimate.credits).toBe(0);
    expect(plan.estimate.steps[0]!.text).toMatch(/^Work through \d steps/);
    expect(plan.params.steps.length).toBe(Math.min(8, playbook.steps.length));
  });
});

describe("build-nearby-business-list", () => {
  const recipe = RECIPES.get("build-nearby-business-list")!;

  it("plans from the profile, estimates with real numbers, and asks for kinds when there are none", async () => {
    const { data } = fakeWorld();
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.kinds).toEqual(["dental clinics", "law firms"]);
    expect(plan.params.places).toEqual(["Austin, TX"]);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Search Find for “dental clinics”, “law firms” in Austin, TX (about 120 businesses)",
      "Keep the 50 best fits as list “Dental Clinics prospects”",
      "Enrich the top 50",
      "Add the top 20 to the pipeline",
    ]);
    expect(plan.missing).toEqual([]);
    const empty = await planRun(recipe, ctxOf(data, { profile: { ...planFacts().profile, customers: null, locations: [] } }));
    expect(empty.missing).toEqual(["kinds", "places"]);
  });

  it("takes the model's kinds and places, marks them as guesses, and clamps them", async () => {
    const { data } = fakeWorld();
    const plan = await planRun(recipe, ctxOf(data), async () => ({ kinds: ["dental clinic", "law firm", "a", "b", "c", "d"], places: ["Austin", "Dallas", "Houston"], listName: "Agency prospects" }));
    expect(plan.usedAi).toBe(true);
    expect(plan.params.kinds).toHaveLength(5);
    expect(plan.guessed).toEqual(["kinds", "places", "listName"]);
    expect(plan.inputs.find((i) => i.key === "kinds")?.guessed).toBe(true);
    const edited = await replanRun(recipe, plan.params, { kinds: ["dental clinic", "law firm"], total: 9999, keep: 500 }, plan.guessed, ctxOf(data));
    expect(edited.params).toMatchObject({ total: 200, keep: 100, enrich: 50 });
    expect(edited.guessed).toEqual(["places", "listName"]);
    expect(edited.estimate.steps[0]!.text).toContain("about 200 businesses");
  });

  it("runs: finds, keeps the best as a list, enriches, adds the top to the pipeline", async () => {
    const { world, services, store } = fakeWorld();
    const params = recipe.params.parse({ kinds: ["dentist"], places: ["Austin", "Dallas"], total: 20, keep: 4, enrich: 3, pipeline: 2, listName: "Dentists" });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect(world.log).toEqual(["search:dentist@Austin", "search:dentist@Dallas"]);
    expect(world.companies.size).toBe(4);
    expect([...world.lists.values()][0]).toMatchObject({ name: "Dentists" });
    expect(world.enriched).toHaveLength(3);
    expect(world.deals.size).toBe(2);
    expect(store.items.filter((i) => i.kind === "company")).toHaveLength(4);
    expect(store.items.filter((i) => i.kind === "list")).toHaveLength(1);
    expect(store.items.filter((i) => i.kind === "deal")).toHaveLength(2);
    expect(r.state.steps.every((s) => s.status === "done")).toBe(true);
    expect(r.state.steps[3]!.summary).toBe("Added 2 companies to the pipeline.");
  });

  it("leaves chains' branches and public bodies out of the list, and says so", async () => {
    const { world, services, store } = fakeWorld();
    world.search = (c, p) => [
      company("Rivera Freight", { category: c, city: p }),
      company("United States Postal Service", { category: c, city: p, prospectFlag: { kind: "public", reason: "A public body, not a business" } }),
      company("FedEx Office", { category: c, city: p, prospectFlag: { kind: "chain", reason: "A branch of FedEx Office" } }),
      company("Lone Star Haulers", { category: c, city: p }),
    ];
    const params = recipe.params.parse({ kinds: ["logistics company"], places: ["Dallas"], total: 20, keep: 10, enrich: 0, pipeline: 0, listName: "Freight" });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect([...world.companies.values()].map((c) => c.name).sort()).toEqual(["Lone Star Haulers", "Rivera Freight"]);
    expect(r.state.steps[0]!.summary).toBe("Found 2 businesses in 1 search. Left out 2 chain branches and public bodies.");
  });

  it("weekly repeats skip companies already in leads and reuse the list", async () => {
    const { world, services, store } = fakeWorld();
    const params = recipe.params.parse({ kinds: ["dentist"], places: ["Austin"], total: 10, keep: 10, enrich: 0, pipeline: 0, listName: "Dentists" });
    await executeRun(recipe, params, RUN, null, { services, store });
    expect(world.companies.size).toBe(3);
    world.search = (c, p) => [1, 2, 3, 4].map((i) => company(`${c} ${p} ${i}`, { category: c, city: p }));
    const weekly = recipe.weekly!(params);
    expect(weekly.onlyNew).toBe(true);
    const r = await executeRun(recipe, weekly, { ...RUN, scheduled: true }, null, { services, store });
    expect(r.state.steps[0]!.summary).toBe("Found 1 business not already in your leads in 1 search.");
    expect(world.lists.size).toBe(1);
    expect(store.items.filter((i) => i.kind === "list_member")).toHaveLength(1);
  });
});

describe("import-existing-contacts", () => {
  const recipe = RECIPES.get("import-existing-contacts")!;

  it("needs the file before Start", async () => {
    const { data } = fakeWorld();
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.missing).toEqual(["file"]);
    expect(plan.inputs.find((i) => i.key === "mode")?.options?.map((o) => o.value)).toEqual(["past_customer", "warm", "cold"]);
  });

  it("imports, merges a duplicate, enriches what's missing, tags from the column and pipelines the warm ones", async () => {
    const { world, services, store } = fakeWorld();
    const existing = fakeId();
    world.companies.set(existing, { id: existing, name: "Old Acme", domain: "acme.example", website: "https://acme.example", category: null, city: null, fitScore: 40, enriched: true });
    const batchId = fakeId();
    world.imports.set(batchId, {
      companies: [{ name: "Acme", domain: "acme.example" }, { name: "Beta", domain: "beta.example" }, { name: "Gamma", domain: "gamma.example" }],
      contacts: [{ email: "ann@acme.example", company: "Acme" }, { email: "bo@beta.example", company: "Beta" }, { email: "cy@gamma.example", company: "Gamma" }],
    });
    const params = recipe.params.parse({ file: { batchId, filename: "crm.csv", rows: 3, columns: ["Email", "Status"] }, column: "Status", mode: "column", tags: { "ann@acme.example": "p", "bo@beta.example": "w" }, enrichMissing: 10, pipelineWarm: 10 });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Imported 3 people.",
      "Merged 1 duplicate.",
      "Enriched 2 companies.",
      "Tagged 1 past customers, 1 warm contacts, 1 cold prospects.",
      "Added 1 company to the pipeline.",
    ]);
    const lists = [...world.lists.values()].map((l) => l.name).sort();
    expect(lists).toEqual(["Cold prospects", "Past customers", "Warm contacts"]);
    // The past customer was merged into the existing company, and is tagged there.
    expect([...world.lists.values()].find((l) => l.name === "Past customers")!.members.has(existing)).toBe(true);
    expect(store.items.find((i) => i.kind === "merge")).toMatchObject({ reversible: false });
    expect([...world.deals.values()].map((d) => d.title)).toEqual(["Beta"]);
  });

  it("fails clearly when the file was already imported", async () => {
    const { services, store } = fakeWorld();
    const params = recipe.params.parse({ file: { batchId: fakeId(), filename: "x.csv", rows: 1, columns: [] } });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r).toMatchObject({ status: "failed", error: "This import has already run or was removed." });
  });
});

describe("clear-stalled-deals", () => {
  const recipe = RECIPES.get("clear-stalled-deals")!;

  it("proposes per card: follow up when someone can be emailed, close the very old ones", () => {
    expect(suggestDeal(deal({ email: "a@b.example", companyId: fakeId(), idleDays: 40 }))).toBe("follow_up");
    expect(suggestDeal(deal({ idleDays: 200 }))).toBe("lost");
    expect(suggestDeal(deal({ idleDays: 40 }))).toBe("keep");
  });

  it("drafts follow-ups into one approval and moves the rest to Lost (recorded for undo)", async () => {
    const { world, services, store, data } = fakeWorld();
    const co = fakeId();
    world.companies.set(co, { id: co, name: "Acme", domain: "acme.example", website: null, category: null, city: null, fitScore: null, enriched: true });
    const person = fakeId();
    world.contacts.set(person, { id: person, email: "ann@acme.example", firstName: "Ann", role: null, companyId: co });
    const a = deal({ title: "Acme site", companyId: co, companyName: "Acme", contactId: person, email: "ann@acme.example", idleDays: 45 });
    const b = deal({ title: "Old one", idleDays: 200 });
    const fresh = deal({ title: "Fresh", idleDays: 3 });
    for (const d of [a, b, fresh]) world.deals.set(d.id, d);

    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.deals.map((d: DealSummary) => d.title)).toEqual(["Old one", "Acme site"]);
    expect(plan.params.decisions).toEqual({ [a.id]: "follow_up", [b.id]: "lost" });
    expect(plan.inputs.some((i) => i.kind === "connection")).toBe(true);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual(["Draft 1 follow-up email, which wait in Approvals", "Move 1 deal to Lost"]);

    const r = await executeRun(recipe, plan.params, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect(world.deals.get(b.id)!.stage).toBe("lost");
    expect(store.items.find((i) => i.kind === "deal_stage")).toMatchObject({ ref: b.id, undo: { previous: "qualified", to: "lost" } });
    const batch = [...world.batches.values()][0]!;
    expect(batch.approvalId).toBeTruthy();
    expect(world.drafts[0]).toMatchObject({ kind: "follow_up", extra: { deal: "Acme site" } });
  });

  it("re-reads the board when the owner changes the idle threshold, keeping their choices", async () => {
    const { world, data } = fakeWorld();
    const a = deal({ idleDays: 45 });
    const b = deal({ idleDays: 12 });
    world.deals.set(a.id, a);
    world.deals.set(b.id, b);
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.deals).toHaveLength(1);
    const next = await replanRun(recipe, plan.params, { idleDays: 10, decisions: { [a.id]: "lost" } }, [], ctxOf(data));
    expect(next.params.deals).toHaveLength(2);
    expect(next.params.decisions).toEqual({ [a.id]: "lost", [b.id]: "keep" });
  });
});

describe("check-in-before-renewal", () => {
  const recipe = RECIPES.get("check-in-before-renewal")!;

  it("drafts check-ins timed before each renewal, skipping clients without a date", async () => {
    const { world, services, store, data } = fakeWorld();
    const co = fakeId();
    world.companies.set(co, { id: co, name: "Client Co", domain: "client.example", website: null, category: null, city: null, fitScore: null, enriched: true });
    const person = fakeId();
    world.contacts.set(person, { id: person, email: "cy@client.example", firstName: "Cy", role: null, companyId: co });
    const won = deal({ title: "Retainer", stage: "won", companyId: co, companyName: "Client Co", contactId: person, email: "cy@client.example", closeOn: "2027-03-01" });
    const other = deal({ title: "Other", stage: "won", companyId: co });
    world.deals.set(won.id, won);
    world.deals.set(other.id, other);

    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.dates).toEqual({ [won.id]: "2027-03-01" });
    expect(plan.inputs[0]).toMatchObject({ kind: "rows", rowKind: "date" });
    const r = await executeRun(recipe, { ...plan.params, daysBefore: 30 }, RUN, null, { services, store, now: () => new Date("2026-11-30T12:00:00Z") });
    expect(r.status).toBe("done");
    const batch = [...world.batches.values()][0]!;
    expect([...batch.messages.values()][0]).toMatchObject({ sendAfter: "2027-01-30" });
    expect(world.drafts[0]).toMatchObject({ kind: "check_in", extra: { renewal_on: "2027-03-01" } });
  });

  it("asks for at least one renewal date", async () => {
    const { world, data } = fakeWorld();
    const won = deal({ stage: "won", companyId: fakeId() });
    world.deals.set(won.id, won);
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.missing).toEqual(["dates"]);
  });
});

describe("personal-outreach-to-best-fit", () => {
  const recipe = RECIPES.get("personal-outreach-to-best-fit")!;

  it("picks the best fits, enriches the ones without an email, and drafts one approval batch", async () => {
    const { world, services, store, data } = fakeWorld();
    const ids = ["Acme", "Beta", "Gamma"].map((name, i) => {
      const id = fakeId();
      world.companies.set(id, { id, name, domain: `${name.toLowerCase()}.example`, website: `https://${name.toLowerCase()}.example`, category: "dentist", city: "Austin", fitScore: 90 - i * 10, enriched: i === 0, createdByRun: false });
      return id;
    });
    const person = fakeId();
    world.contacts.set(person, { id: person, email: "ann@acme.example", firstName: "Ann", role: "Owner", companyId: ids[0]! });

    const plan = await planRun(recipe, ctxOf(data), async () => ({ angle: "We build booking pages that fill empty chairs" }));
    expect(plan.params.prospects.map((p: { name: string }) => p.name)).toEqual(["Acme", "Beta", "Gamma"]);
    expect(plan.guessed).toEqual(["angle"]);
    const params = { ...plan.params, count: 2 };
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r.status).toBe("done");
    expect(world.enriched).toEqual([ids[1]]);
    const batch = [...world.batches.values()][0]!;
    expect(batch.items).toHaveLength(2);
    expect(batch.messages.size).toBe(2);
    expect([...batch.messages.values()][0]!.subject).toBe("About Acme");
    expect(world.drafts.every((d) => d.angle === "We build booking pages that fill empty chairs")).toBe(true);
    expect(r.state.steps[2]!.summary).toBe("Drafted 2 personal emails; they wait in Approvals.");
  });

  it("ranks by fit and buying intent, and shows why", async () => {
    const { world, data } = fakeWorld();
    const add = (name: string, fitScore: number, intentScore: number | null, intentReasons: string | null = null) => {
      const id = fakeId();
      world.companies.set(id, { id, name, domain: null, website: null, category: null, city: null, fitScore, intentScore, intentReasons, enriched: false });
    };
    add("Cold fit", 80, null);
    add("Hot fit", 60, 95, "Raised $5M 12 days ago");
    add("Warm fit", 70, 40);
    const plan = await planRun(recipe, ctxOf(data), async () => ({ angle: "x" }));
    expect(plan.params.prospects.map((p: { name: string }) => p.name)).toEqual(["Hot fit", "Warm fit", "Cold fit"]);
    const rows = recipe.inputs(plan.params, {} as never, []).find((i) => i.key === "include") as { rows: { label: string; detail: string }[] };
    expect(rows.rows[0]!.detail).toBe("fit 60 · intent 95 · no email yet · Raised $5M 12 days ago");
    // Stored runs from before intent still read.
    expect(recipe.params.parse({ ...plan.params, prospects: plan.params.prospects.map(({ intentScore: _i, intentReasons: _r, ...p }: Record<string, unknown>) => p) }).prospects[0].intentScore).toBeNull();
  });

  it("falls back to template emails when AI drafts fail, and says so", async () => {
    const { world, services, store } = fakeWorld({ drafting: "credits" });
    const id = fakeId();
    world.companies.set(id, { id, name: "Acme", domain: "acme.example", website: null, category: null, city: null, fitScore: 80, enriched: true });
    world.contacts.set(fakeId(), { id: "p", email: "ann@acme.example", firstName: "Ann", role: null, companyId: id });
    const params = recipe.params.parse({ count: 1, prospects: [{ companyId: id, name: "Acme", fitScore: 80, enriched: true, contactsWithEmail: 1 }], include: { [id]: "yes" } });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r.state.steps[2]!.summary).toContain("written from a template (the reserved credits ran out)");
    expect([...[...world.batches.values()][0]!.messages.values()][0]!.subject).toBe("A quick idea for Acme");
  });

  it("fails with a plain message when no mailbox is connected", async () => {
    const { world, services, store } = fakeWorld({ mailbox: null });
    const id = fakeId();
    world.companies.set(id, { id, name: "Acme", domain: "acme.example", website: null, category: null, city: null, fitScore: 80, enriched: true });
    const params = recipe.params.parse({ count: 1, prospects: [{ companyId: id, name: "Acme", enriched: true, contactsWithEmail: 1 }], include: { [id]: "yes" } });
    const r = await executeRun(recipe, params, RUN, null, { services, store });
    expect(r).toMatchObject({ status: "failed", error: "Connect your Gmail or Outlook first, then try again." });
  });
});

describe("partner-referrals", () => {
  const recipe = RECIPES.get("partner-referrals")!;

  it("finds candidates, pauses for the owner to pick, then makes partners, codes and intro drafts", async () => {
    const { world, services, store, data } = fakeWorld();
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.partnerKinds).toEqual(["web developer", "accountant", "business coach"]);
    expect(plan.params.destination).toBe("https://brightsmile.example/");
    const params = { ...plan.params, partnerKinds: ["accountant"], places: ["Austin"], maxPartners: 2 };

    const first = await executeRun(recipe, params, RUN, null, { services, store });
    expect(first.status).toBe("needs_input");
    if (first.status !== "needs_input") return;
    expect(first.waiting).toMatchObject({ key: "partners", kind: "multi", phase: "run" });
    expect(first.waiting.options).toHaveLength(3);
    expect(first.waiting.value).toHaveLength(2);
    expect(first.state.cursor).toBe(1);

    const picked = first.waiting.options!.slice(0, 1).map((o) => o.value);
    const resumed = await executeRun(recipe, params, RUN, { ...first.state, answers: { partners: picked } }, { services, store });
    expect(resumed.status).toBe("done");
    expect(world.partners.size).toBe(1);
    expect(world.links.size).toBe(1);
    expect(store.items.map((i) => i.kind)).toEqual(expect.arrayContaining(["partner", "referral_link", "outreach_batch"]));
    expect(world.drafts[0]).toMatchObject({ kind: "partner_intro" });
    expect(world.drafts[0]!.extra?.referral_link).toMatch(/^https:\/\/climbos\.app\/l\//);
    // Only the steps after the pause ran again: one search in all.
    expect(world.log.filter((l) => l.startsWith("search:"))).toHaveLength(1);
  });
});
