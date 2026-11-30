// Every action in the catalog: its params are validated and clamped, and its
// estimate gives a plain line with sensible credits and time.
import { describe, expect, it } from "vitest";
import { ACTIONS, actionFor } from "./actions";
import { fixBriefMailto, fixBriefText } from "./actions/common";
import { companyKey, relationshipOf } from "./actions/leads";
import { sendDate, templateDraft } from "./actions/outreach";
import { LIMITS } from "./limits";
import { planFacts } from "./testing";

const facts = planFacts();
const est = (key: string, params: unknown) => {
  const a = actionFor(key);
  return a.estimate(a.params.parse(params), { facts });
};
const parse = (key: string, params: unknown) => actionFor(key).params.parse(params) as Record<string, unknown>;

describe("action catalog", () => {
  it("has unique keys named <module>.<verb>", () => {
    for (const key of ACTIONS.keys()) expect(key).toMatch(/^[a-z]+\.[a-z_]+$/);
    expect(() => actionFor("nope.nothing")).toThrow(/Unknown action/);
  });

  it("estimates every action from empty params without throwing", () => {
    for (const a of ACTIONS.values()) {
      const e = a.estimate(a.params.parse({}), { facts });
      expect(e.text.length).toBeGreaterThan(3);
      expect(e.credits).toBeGreaterThanOrEqual(e.aiCredits);
      expect(e.seconds).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("leads.find", () => {
  it("clamps kinds, places and counts, and drops markup", () => {
    const p = parse("leads.find", { kinds: ["Dentist", "dentist", "<b>law firm</b>", "a", "b", "c", "d", "e"], places: "Austin, Dallas", perSearch: 999, max: "5000", onlyNew: "yes" });
    expect(p.kinds).toEqual(["Dentist", "blaw firm/b", "a", "b", "c"]);
    expect(p.places).toEqual(["Austin", "Dallas"]);
    expect(p.perSearch).toBe(LIMITS.perSearch);
    expect(p.max).toBe(LIMITS.found);
    expect(p.onlyNew).toBe(true);
  });

  it("estimates searches and businesses with real numbers", () => {
    const e = est("leads.find", { kinds: ["dental clinic", "law firm"], places: ["Austin", "Dallas", "Houston"], perSearch: 25, max: 150 });
    expect(e.text).toBe("Search Find for “dental clinic”, “law firm” in Austin, Dallas and Houston (about 150 businesses)");
    expect(e.counts).toEqual({ searches: 6, found: 150 });
    expect(e.credits).toBe(0);
    expect(e.seconds).toBe(90);
  });

  it("keys the same business found twice the same way", () => {
    expect(companyKey({ domain: "www.Acme.com", name: "Acme" })).toBe(companyKey({ domain: "acme.com", name: "ACME Ltd" }));
    expect(companyKey({ domain: null, name: "Acme  Dental", city: "Austin" })).toBe("n:acme dental|austin");
  });
});

describe("other leads actions", () => {
  it("leads.save keeps at most the list limit and names the list", () => {
    expect(parse("leads.save", { keep: 400 }).keep).toBe(LIMITS.keep);
    expect(est("leads.save", { keep: 50, listName: "Agency prospects" }).text).toBe("Keep the 50 best fits as list “Agency prospects”");
  });

  it("leads.enrich caps at 50 and times by parallel batches", () => {
    expect(parse("leads.enrich", { top: 80 }).top).toBe(LIMITS.enrich);
    const e = est("leads.enrich", { top: 50 });
    expect(e.text).toBe("Enrich the top 50");
    expect(e.seconds).toBe(17 * 25);
    expect(est("leads.enrich", { top: 0 }).text).toBe("Skip enrichment");
  });

  it("leads.pipeline caps at 50", () => {
    expect(parse("leads.pipeline", { top: -3 }).top).toBe(0);
    expect(est("leads.pipeline", { top: 20 }).text).toBe("Add the top 20 to the pipeline");
  });

  it("leads.import only accepts an uploaded batch", () => {
    expect(parse("leads.import", { file: { batchId: "x" } }).file).toBeNull();
    const f = parse("leads.import", { file: { batchId: "00000000-0000-4000-8000-000000000001", filename: "crm.csv", rows: 240, columns: ["Email", "Status"] } }).file;
    expect(f).toMatchObject({ filename: "crm.csv", rows: 240 });
    expect(est("leads.import", { file: f }).text).toBe("Import 240 rows from crm.csv");
  });

  it("leads.tag reads relationship words", () => {
    expect(relationshipOf("Past client")).toBe("past_customer");
    expect(relationshipOf("customer")).toBe("past_customer");
    expect(relationshipOf("Warm lead")).toBe("warm");
    expect(relationshipOf("met at conference")).toBe("warm");
    expect(relationshipOf("cold")).toBe("cold");
    expect(relationshipOf("")).toBeNull();
    const p = parse("leads.tag", { mode: "bogus", tags: { "a@b.com": "p", "bad": "p", "c@d.com": "x" } });
    expect(p.mode).toBe("warm");
    expect(p.tags).toEqual({ "a@b.com": "p" });
  });

  it("leads.pick only keeps ids", () => {
    expect(parse("leads.pick", { companyIds: ["nope", "00000000-0000-4000-8000-000000000001"] }).companyIds).toEqual(["00000000-0000-4000-8000-000000000001"]);
  });
});

describe("outreach and pipeline actions", () => {
  it("outreach.draft costs a credit per email, caps at 25 and waits in Approvals", () => {
    const p = parse("outreach.draft", { kind: "spam", max: 100 });
    expect(p.kind).toBe("prospect");
    expect(p.max).toBe(LIMITS.emails);
    const e = est("outreach.draft", { from: "pick", max: 20 });
    expect(e).toMatchObject({ credits: 20, aiCredits: 20, approval: true, text: "Draft 20 personal emails, which wait in Approvals" });
    expect(est("outreach.draft", { kind: "check_in", targets: [{ companyId: "00000000-0000-4000-8000-000000000001" }], max: 5, daysBefore: 30 }).text).toBe(
      "Draft 1 check-in email, each sent 30 days before the renewal, which wait in Approvals",
    );
    expect(est("outreach.draft", { targets: [] }).credits).toBe(0);
  });

  it("drops targets without a company and bad extras", () => {
    const p = parse("outreach.draft", { targets: [{ companyId: "x" }, { companyId: "00000000-0000-4000-8000-000000000001", extra: { deal: "Website", "bad key": "x", n: 3 } }] });
    expect(p.targets).toEqual([{ companyId: "00000000-0000-4000-8000-000000000001", contactId: null, sendAfter: null, extra: { deal: "Website" } }]);
  });

  it("sends check-ins before the renewal, never in the past", () => {
    const today = new Date("2026-11-30T12:00:00Z");
    expect(sendDate("2027-02-01", 30, today)).toBe("2027-01-02");
    expect(sendDate("2026-12-05", 30, today)).toBe("2026-11-30");
  });

  it("writes template emails that mention the company", () => {
    const d = templateDraft({
      kind: "prospect",
      sender: { business: "Bright Smile", offerings: "booking sites", customers: "dental clinics", website: null },
      recipient: { firstName: "Ann", role: null, company: { companyId: "c", name: "Acme Dental", website: null, category: null, city: "Austin", facts: ["They open on Saturdays."] } },
      angle: "",
    });
    expect(d.ai).toBe(false);
    expect(d.body).toContain("Acme Dental");
    expect(d.body).toContain("they open on Saturdays");
    expect(d.body).not.toMatch(/\{\{/);
  });

  it("pipeline.lost takes ids only", () => {
    expect(parse("pipeline.lost", { dealIds: ["00000000-0000-4000-8000-000000000001", "oops"] }).dealIds).toHaveLength(1);
    expect(est("pipeline.lost", { dealIds: [] }).text).toBe("Don't close any deals");
  });
});

describe("partners and common actions", () => {
  it("partners.create needs a web address for its links", () => {
    expect(parse("partners.create", { destination: "javascript:alert(1)" }).destination).toBeNull();
    expect(parse("partners.create", { destination: "brightsmile.example/book" }).destination).toBe("https://brightsmile.example/book");
    expect(parse("partners.confirm", { max: 99 }).max).toBe(LIMITS.partners);
  });

  it("guide.checklist keeps safe links only", () => {
    const p = parse("guide.checklist", { steps: [{ text: "Open Measure", href: "measure" }, { text: "Evil", href: "javascript:x" }, { text: "" }] });
    expect(p.steps).toEqual([{ text: "Open Measure", href: "measure" }, { text: "Evil", href: null }]);
  });

  it("site.fix_brief is a first-class output with text and a mailto link", async () => {
    const brief = { title: "Speed up the booking page", summary: "Phones load it slowly.", items: [{ what: "Compress the hero image", where: "/book, top of the page", why: "It is 2 MB", snippet: "<img loading=\"lazy\" src=\"hero.webp\">", language: "html" }] };
    const p = parse("site.fix_brief", { brief });
    expect(p.brief).toMatchObject({ title: "Speed up the booking page" });
    expect(est("site.fix_brief", { brief }).text).toBe("Write a fix brief with 1 change for your web person");
    const text = fixBriefText(brief);
    expect(text).toContain("Where: /book, top of the page");
    expect(text).toContain('<img loading="lazy"');
    expect(fixBriefMailto(brief, "web@agency.example")).toMatch(/^mailto:web%40agency\.example\?subject=Website%20change%3A%20Speed/);
    const items: unknown[] = [];
    const r = await actionFor("site.fix_brief").run(p, { record: async (i: unknown) => void items.push(i), run: { id: "r" } } as never);
    expect(r.briefs).toHaveLength(1);
    expect(items).toHaveLength(1);
  });
});
