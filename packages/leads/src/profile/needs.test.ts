// Job posts into needs (feat/ai-profiles): extraction on recorded real posts
// (packages/leads/quality/job-posts/, recorded 2026-12-01 from public ATS
// feeds), the same post across sources once, the aggregate signals, Qwen's
// quotes, and the signals reaching the team's offers as opportunity candidates.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCandidates, relevanceToOffers, verificationOf, type Offer } from "../intel";
import { aggregateNeeds, dedupePosts, extractJobNeeds, needSignals, postKey, qwenInitiatives, ruleNeeds, titleKey, type JobNeeds, type JobPostInput, type TextModels } from ".";

type Recorded = JobPostInput & { id: string; employer: string; duplicateOf?: string };
const POSTS = JSON.parse(readFileSync(join(__dirname, "../../quality/job-posts/posts.json"), "utf8")) as Recorded[];
const post = (id: string) => POSTS.find((p) => p.id === id)!;

describe("needs from recorded real posts", () => {
  it("Wikimedia's Head of Marketing (Greenhouse): a new function, remote, the published pay, quoting the post", () => {
    const n = ruleNeeds(post("gh-wikimedia-2"), "Wikimedia Foundation");
    expect(n.initiatives.map((i) => i.what)).toEqual(["building a new team"]);
    expect(n.initiatives[0]!.quote).toContain("new function");
    expect(post("gh-wikimedia-2").text).toContain(n.initiatives[0]!.quote.replace(/…/g, "").slice(0, 40));
    expect(n.remote?.value).toBe("remote");
    expect(n.budget?.value).toBe("US$ 143,478 to US$ 217,585");
    expect(n.department?.value).toBe("marketing");
    expect(n.seniority?.value).toBe("head");
    expect(n.url).toMatch(/^https:\/\/job-boards\.greenhouse\.io\//);
  });

  it("names tools from the tech list and never the employer's own product", () => {
    const withTools = POSTS.filter((p) => !p.duplicateOf).map((p) => ({ p, n: ruleNeeds(p, p.employer) })).filter((x) => x.n.tools.length);
    expect(withTools.length).toBeGreaterThan(15);
    for (const { p, n } of withTools) {
      expect(n.tools.some((t) => t.name.toLowerCase() === p.employer.toLowerCase())).toBe(false);
      for (const t of n.tools) expect(t.quote.length).toBeGreaterThan(0);
    }
  });

  it("reads German, French and Spanish titles for the team and level", () => {
    expect(ruleNeeds({ title: "Finanz- und Konzernbuchhalter (m/w/d)", url: "https://x.test/1", source: "personio" }).department?.value).toBe("finance");
    expect(ruleNeeds({ title: "Berufskraftfahrer (m/w/d) – Nahverkehr NRW", url: "https://x.test/2", source: "personio" }).department?.value).toBe("operations");
    expect(ruleNeeds({ title: "Practicante de Ingeniería Industrial", url: "https://x.test/3", source: "smartrecruiters" }).seniority?.value).toBe("intern");
    expect(ruleNeeds({ title: "Responsable négociations collectives - H/F/NB", url: "https://x.test/4", source: "smartrecruiters" }).seniority?.value).toBe("manager");
  });
});

describe("the same post across sources", () => {
  it("folds the three recorded career-page copies into their ATS posts, and nothing else", () => {
    const out = dedupePosts(POSTS);
    expect(POSTS.length - out.length).toBe(3);
    for (const dup of POSTS.filter((p) => p.duplicateOf)) {
      const first = out.find((o) => o.url === post(dup.duplicateOf!).url)!;
      expect(first.sources).toEqual([post(dup.duplicateOf!).source, "careers_page"]);
    }
  });

  it("matches titles across gender markers and remote tags, but keeps one title in two cities apart", () => {
    expect(titleKey("Senior Data Engineer (m/w/d)")).toBe(titleKey("Senior Data Engineer - Remote"));
    const two = dedupePosts([
      { title: "Warehouse Associate", location: "Leeds, UK", url: "https://a.test/1", source: "greenhouse" },
      { title: "Warehouse Associate", location: "Bristol", url: "https://a.test/2", source: "greenhouse" },
      { title: "Warehouse Associate (m/f/d)", location: "Leeds", url: "https://b.test/9", source: "website" },
    ]);
    expect(two.map((p) => p.sources)).toEqual([["greenhouse", "website"], ["greenhouse"]]);
    expect(postKey({ title: "Warehouse Associate", location: "Leeds, UK" })).toBe("warehouse associate|leeds");
  });
});

const need = (title: string, tools: string[], extra: Partial<JobNeeds> = {}): JobNeeds => ({
  key: title,
  title,
  url: `https://jobs.acme.test/${encodeURIComponent(title)}`,
  sources: ["greenhouse"],
  tools: tools.map((name) => ({ name, area: name === "Salesforce" ? "crm" : name === "Slack" ? "collaboration" : "cloud", quote: `Experience with ${name} is a must` })),
  initiatives: [],
  department: { value: "engineering", quote: title, method: "rules" },
  seniority: { value: "senior", quote: title, method: "rules" },
  location: null,
  remote: null,
  budget: null,
  posted: null,
  ...extra,
});

describe("aggregates", () => {
  it("five engineers mentioning Salesforce: a CRM investment, AI-inferred, citing the posts", () => {
    const needs = ["Backend Engineer", "Data Engineer", "Platform Engineer", "Integration Engineer", "QA Engineer"].map((t) => need(t, ["Salesforce", "Slack"]));
    const [s, ...rest] = needSignals(needs, { at: "2026-12-01T10:00:00Z" });
    expect(s).toMatchObject({ kind: "tool_change", title: "Hiring 5 engineers mentioning Salesforce: CRM investment likely", source: "job_needs", dedupeKey: "job_need:tool:salesforce:2026-12" });
    expect(s!.detail).toMatchObject({ change: "hiring_need", classified_by: "model", roles: 5, tool: "Salesforce" });
    expect((s!.detail.posts as unknown[]).length).toBe(5);
    expect(verificationOf(s!.source ?? null, s!.kind, s!.detail, s!.reason ?? null)).toBe("inferred");
    // Workplace tools (Slack) say nothing about a need.
    expect(rest).toEqual([]);
  });

  it("one post naming a tool only in its text is not enough; in its title it is", () => {
    expect(aggregateNeeds([need("Backend Engineer", ["AWS"])])).toEqual([]);
    expect(aggregateNeeds([need("AWS Cloud Engineer", ["AWS"])]).map((a) => a.need)).toEqual(["Cloud investment likely"]);
  });

  it("initiatives are held back from signals by default (they didn't pass the gate)", () => {
    expect(needSignals([need("Site Manager", [], { initiatives: [{ what: "a new site", area: "operations", quote: "We are opening a new warehouse in Leeds", method: "rules" }] })], { at: "2026-12-01T10:00:00Z" })).toEqual([]);
  });

  it("initiatives become signals of their area: a new site is growth, a migration technology", () => {
    const s = needSignals(
      [
        need("Site Manager", [], { initiatives: [{ what: "a new site", area: "operations", quote: "We are opening a new warehouse in Leeds", method: "rules" }] }),
        need("SAP Consultant", [], { initiatives: [{ what: "an ERP project", area: "technology", quote: "migrating from SAP R/3 to S/4HANA", method: "rules" }] }),
      ],
      { at: "2026-12-01T10:00:00Z", gate: { tools: true, initiatives: true } },
    );
    expect(s.map((x) => [x.kind, x.title])).toEqual([
      ["expansion", "A new site: stated in a job post (Site Manager)"],
      ["tool_change", "An ERP project: stated in a job post (SAP Consultant)"],
    ]);
  });
});

describe("needs reach the team's offers", () => {
  it("a CRM need is relevant to a CRM offer and becomes an opportunity candidate", () => {
    const offer: Offer = { id: "o1", name: "Salesforce implementation", problems: ["CRM investment"], industries: [], signals: ["tool_change"], buyerTitles: ["Head of Sales"] };
    const needs = ["Backend Engineer", "Data Engineer", "Platform Engineer"].map((t) => need(t, ["Salesforce"]));
    const [s] = needSignals(needs, { at: "2026-12-01T10:00:00Z" });
    const text = `${s!.title}. ${s!.reason}`;
    const rel = relevanceToOffers([offer], { id: "s1", kind: s!.kind, text, topicId: null }, new Map());
    expect(rel.value).toBeGreaterThan(0);
    const cands = buildCandidates(
      {
        company: { name: "Acme", category: null, city: null, industryText: "" },
        evidence: [{ id: "s1", kind: s!.kind, text, verification: "inferred", confidence: 0.5, at: "2026-12-01T10:00:00Z", url: s!.sourceUrl ?? null, topicId: null, weight: 0.5 }],
        offers: [offer],
        topicsById: new Map(),
        contacts: [],
      },
      new Date("2026-12-02T00:00:00Z"),
    );
    expect(cands.map((c) => c.offerId)).toEqual(["o1"]);
    expect(cands[0]!.evidenceIds).toEqual(["s1"]);
  });
});

describe("Qwen's initiatives", () => {
  const models = (answer: unknown): TextModels => ({
    tier: "16gb",
    versions: { llm: "qwen3-1.7b" },
    has: { embed: false, entities: false, llm: true },
    embed: async () => [],
    extractEntities: async () => [],
    generateJson: async <T,>() => answer as T,
  });
  const p: JobPostInput = { title: "Finance Systems Lead", url: "https://x.test/9", source: "lever", text: `${"We are a fast-growing retailer with stores across the UK and a busy online shop. ".repeat(3)}This year we are replacing our accounting system with NetSuite across all entities. You will manage the month-end close.` };

  it("keeps initiatives whose quote is in the post, drops invented ones and everyday duties", async () => {
    const out = await qwenInitiatives(
      models({
        initiatives: [
          { what: "replacing the accounting system", area: "technology", quote: "we are replacing our accounting system with NetSuite" },
          { what: "opening ten stores", area: "operations", quote: "we will open ten new stores in France next spring" },
          { what: "manage the month-end close", area: "operations", quote: "You will manage the month-end close" },
        ],
      }),
      p,
    );
    expect(out).toEqual([{ what: "replacing the accounting system", area: "technology", quote: expect.stringContaining("replacing our accounting system with NetSuite"), method: "qwen" }]);
  });

  it("answers nothing for a refusal or a broken answer", async () => {
    expect(await qwenInitiatives(models(null), p)).toEqual([]);
    expect(await qwenInitiatives(models({ initiatives: "none" }), p)).toEqual([]);
  });

  it("extractJobNeeds dedupes, then lets Qwen add only what the rules missed, and stops when cancelled", async () => {
    const ac = new AbortController();
    ac.abort();
    const out = await extractJobNeeds([p, { ...p, source: "website", url: "https://x.test/careers" }], { models: models({ initiatives: [] }), steps: { qwen: true }, signal: ac.signal });
    expect(out).toHaveLength(1);
    expect(out[0]!.sources).toEqual(["lever", "website"]);
    expect(out[0]!.tools.map((t) => t.name)).toContain("Oracle NetSuite");
  });
});
