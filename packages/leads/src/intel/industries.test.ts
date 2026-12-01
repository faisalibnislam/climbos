// The whole rules pipeline (evidence → topics → scores → opportunity
// candidates) on one fictional company per industry, plus a German and a
// Spanish company page, against the built-in topics as the migration seeds
// them. The seller is a fixture marketing and IT services agency selling to
// every industry. Checks that topics and problems fit the industry and that
// software-only topics and problems don't appear where nothing says software.
// Every company, person and link is a fixture; none is real.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_STRENGTH, isSignalKind } from "../intent/kinds";
import {
  buildCandidates,
  DEFAULT_SETTINGS,
  matchTopicRules,
  nearestTopic,
  profileFor,
  relevanceToOffers,
  scoreCompany,
  signalFreshness,
  type Candidate,
  type CompanyScores,
  type ContactLite,
  type Evidence,
  type Offer,
  type OppEvidence,
  type Topic,
  type TopicKind,
} from "./index";

const NOW = new Date("2026-12-02T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

// ---------------------------------------------------------------------------
// The built-in topics, read from the migration that seeds them (the worker
// loads the same rows from public.intent_topics; there is no TS copy).
// ---------------------------------------------------------------------------

function seededTopics(): Topic[] {
  const sql = readFileSync(new URL("../../../../supabase/migrations/20261202100000_intelligence.sql", import.meta.url), "utf8");
  const start = sql.indexOf("with seed(slug, parent, kind, name, description, keywords) as (values");
  const body = sql.slice(start, sql.indexOf("\n),\ntop as (", start));
  const row = /^\s*\('([^']+)',\s*(null|'[^']+'),\s*'(\w+)',\s*'((?:[^']|'')+)',\s*(?:null|'(?:[^']|'')*'),\s*array\[(.*)\]\),?\s*$/;
  const unquote = (s: string) => s.replace(/''/g, "'");
  return body.split("\n").flatMap((line) => {
    const m = row.exec(line);
    if (!m) return [];
    const [, slug, parent, kind, name, keywords] = m;
    return [
      {
        id: `seed-${slug}`,
        parentId: parent === "null" ? null : `seed-${parent!.slice(1, -1)}`,
        kind: kind as TopicKind,
        slug: slug!,
        name: unquote(name!),
        keywords: [...keywords!.matchAll(/'((?:[^']|'')*)'/g)].map((k) => unquote(k[1]!)),
        workspaceId: null,
      },
    ];
  });
}
const TOPICS = seededTopics();
const byId = new Map(TOPICS.map((t) => [t.id, t]));
const slugOf = (id: string | null | undefined) => (id ? (byId.get(id)?.slug ?? id) : null);

/** Topics and problems about software, systems and IT: right for a software company, wrong for a builder's hiring. */
const SOFTWARE_TOPICS = ["technology", "technology-industry", "replacing-legacy-system", "data-reporting-gaps", "tool-integration", "it-support", "cloud-migration", "tech-scaling", "tech-security-compliance", "tech-dev-hiring"];
const SOFTWARE_PROBLEMS = TOPICS.filter((t) => SOFTWARE_TOPICS.includes(t.slug)).map((t) => t.name);

// ---------------------------------------------------------------------------
// The seller: fixture-seller, a marketing and IT services agency.
// ---------------------------------------------------------------------------

const OFFERS: Offer[] = [
  {
    id: "fixture-offer-leads",
    name: "Lead generation campaigns",
    problems: ["Generating more leads", "Growing online sales", "Bookings and occupancy", "Enrolment and admissions"],
    industries: [],
    signals: ["more-leads", "retail-online", "hosp-bookings", "edu-enrolment", "advertising"],
    buyerTitles: ["Marketing Director", "Head of Marketing", "Marketing Manager"],
  },
  { id: "fixture-offer-website", name: "Website design and rebuild", problems: ["Rebrand or new website"], industries: [], signals: ["rebrand-website", "website_change"], buyerTitles: ["Marketing Manager", "Managing Director"] },
  {
    id: "fixture-offer-recruit",
    name: "Recruitment marketing",
    problems: ["Recruiting at volume", "Seasonal staffing", "Staffing shortages", "Store staffing", "Skills gap", "Developer hiring"],
    industries: [],
    signals: ["hiring", "recruiting-at-volume", "hosp-staffing", "health-staffing", "retail-staffing", "skills-gap", "tech-dev-hiring"],
    buyerTitles: ["HR Director", "Head of People", "HR Manager"],
  },
  {
    id: "fixture-offer-it",
    name: "Managed IT and cyber security",
    problems: ["Protecting against cyber threats", "Preparing for an audit or certification"],
    industries: [],
    signals: ["cyber-threats", "audit-certification", "security", "it-support"],
    buyerTitles: ["IT Manager", "Head of IT", "Operations Director"],
  },
  // The software-shaped offer: sold to anyone, so only evidence about systems may raise it.
  {
    id: "fixture-offer-integrate",
    name: "Systems integration and automation",
    problems: ["Tools that don't work together", "Replacing a legacy system", "Data and reporting gaps"],
    industries: [],
    signals: ["tool-integration", "replacing-legacy-system", "data-reporting-gaps", "tool_change"],
    buyerTitles: ["Operations Director", "Finance Director", "IT Manager"],
  },
];
const OFFER_NAME = new Map(OFFERS.map((o) => [o.id, o.name]));

// ---------------------------------------------------------------------------
// The pipeline, as apps/worker/src/tasks/intel.ts runs it (rules only; e5 is
// the Mac's optional step and is stubbed separately below).
// ---------------------------------------------------------------------------

type Sig = { kind: string; title: string; reason?: string; days?: number; source?: string };
type Fixture = { slug: string; name: string; industryText: string; signals: Sig[]; contacts?: ContactLite[] };
type Run = { topics: (string | null)[]; scores: CompanyScores; candidates: Candidate[]; problems: string[]; offers: string[] };

function runPipeline(f: Fixture): Run {
  const placed = f.signals.map((s, i) => {
    const id = `${f.slug}-signal-${i + 1}`;
    const text = [s.title, s.reason].filter(Boolean).join(". ");
    const topicId = matchTopicRules(text, TOPICS, s.kind)?.topicId ?? null;
    const relevance = relevanceToOffers(OFFERS, { id, kind: s.kind, text, topicId }, byId).value;
    return { s, id, topicId, relevance, at: daysAgo(s.days ?? 5) };
  });
  const evidence: Evidence[] = placed.map(({ s, id, topicId, relevance, at }) => ({
    id,
    kind: s.kind,
    title: s.title,
    reason: s.reason ?? null,
    strength: null,
    confidence: null,
    relevance,
    verification: s.source === "news" ? "reported" : "verified",
    status: "active",
    eventAt: at,
    detectedAt: at,
    sourceUrl: `https://${f.slug}.example.test/evidence/${id}`,
    topicId,
  }));
  const scores = scoreCompany({ fit: null, evidence, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
  const opp: OppEvidence[] = placed
    .map(({ s, id, topicId, at }) => ({
      id,
      kind: s.kind,
      text: (s.reason?.trim() || s.title).trim(),
      verification: s.source === "news" ? "reported" : "verified",
      confidence: s.source === "news" ? 0.7 : 0.9,
      at,
      url: `https://${f.slug}.example.test/evidence/${id}`,
      topicId,
      weight: (isSignalKind(s.kind) ? DEFAULT_STRENGTH[s.kind] : 0.5) * signalFreshness(at, NOW, profileFor(s.kind, {})),
    }))
    .sort((a, b) => b.weight - a.weight);
  const candidates = buildCandidates({ company: { name: f.name, category: f.industryText, city: null, industryText: f.industryText }, evidence: opp, offers: OFFERS, topicsById: byId, contacts: f.contacts ?? [] }, NOW);
  return {
    topics: placed.map((p) => slugOf(p.topicId)),
    scores,
    candidates,
    problems: candidates.map((c) => c.problem),
    offers: candidates.map((c) => OFFER_NAME.get(c.offerId!) ?? String(c.offerId)),
  };
}

const person = (slug: string, n: number, role: string, seniority: string): ContactLite => ({ id: `${slug}-person-${n}`, name: `Fixture Person ${n}`, role, seniority, email: `person${n}@${slug}.example.test`, emailStatus: "valid" });

// ---------------------------------------------------------------------------
// One company per industry. `topics` is where each signal should land;
// `problems` the candidate problems; `noOffers` offers that must not come up.
// ---------------------------------------------------------------------------

type Case = Fixture & { topics: (string | null)[]; problems: string[]; noOffers?: string[]; softwareOk?: boolean };

const CASES: Case[] = [
  {
    slug: "fixture-manufacturing-precision-castings",
    name: "Fixture Precision Castings Ltd",
    industryText: "Manufacturing foundry",
    signals: [
      { kind: "hiring", title: "Maintenance Engineer (shifts)", reason: "Hiring a Maintenance Engineer to cut downtime on our CNC production line" },
      { kind: "expansion", title: "Fixture Precision Castings invests £2M in robotics and automation at its plant", source: "news" },
      { kind: "compliance", title: "Achieved ISO 9001 recertification after a quality audit", days: 20 },
    ],
    topics: ["mfg-downtime", "mfg-automation", "audit-certification"],
    problems: ["Preparing for an audit or certification", "A possible need for Recruitment marketing"],
    noOffers: ["Systems integration and automation"],
  },
  {
    slug: "fixture-retail-home-garden",
    name: "Fixture Home & Garden Stores Ltd",
    industryText: "Retail garden centre stores",
    signals: [
      { kind: "hiring", title: "Seasonal sales assistants wanted for Christmas across 12 stores" },
      { kind: "launch", title: "Launches a new online store with click and collect", source: "news" },
      { kind: "advertising", title: "Started running Google Ads and Meta Ads for spring bedding plants", days: 12 },
    ],
    topics: ["retail-staffing", "retail-online", "more-leads"],
    problems: ["Generating more leads", "Store staffing"],
    noOffers: ["Systems integration and automation"],
  },
  {
    slug: "fixture-professional-services-solicitors",
    name: "Fixture & Partners Solicitors LLP",
    industryText: "Law firm solicitors",
    signals: [
      { kind: "hiring", title: "Practice Manager", reason: "Hiring a Practice Manager to improve time recording and billing across 4 offices" },
      { kind: "news", title: "Fixture & Partners Solicitors merges with a regional law firm, adding 40 fee earners", days: 25, source: "news" },
      { kind: "news", title: "Post-merger integration of the two firms' teams under way", days: 20, source: "news" },
      { kind: "compliance", title: "Updated AML and KYC client onboarding checks", days: 30 },
    ],
    // "Post-merger integration" is people and offices, not tools that don't work together.
    topics: ["recruiting-at-volume", "professional-services", null, "ps-client-onboarding"],
    problems: ["Recruiting at volume"],
    noOffers: ["Systems integration and automation"],
  },
  {
    slug: "fixture-healthcare-dental",
    name: "Fixture Family Dental Practice",
    industryText: "Dental practice clinic",
    signals: [
      { kind: "hiring", title: "Recruiting two dental nurses and a locum dentist" },
      { kind: "website_change", title: "Added online booking for appointments to the website" },
      { kind: "compliance", title: "CQC inspection report published: rated Good", days: 40 },
      { kind: "news", title: "Patient data now kept in the practice's new records room", days: 50, source: "news" },
    ],
    topics: ["health-staffing", "health-scheduling", "health-compliance", "health-scheduling"],
    problems: ["Staffing shortages", "A possible need for Website design and rebuild"],
    noOffers: ["Systems integration and automation"],
  },
  {
    slug: "fixture-finance-mutual-insurer",
    name: "Fixture Mutual Insurance Society",
    industryText: "Insurance financial services",
    signals: [
      { kind: "hiring", title: "Financial Crime Analyst", reason: "Hiring a Financial Crime Analyst to strengthen AML and fraud monitoring" },
      { kind: "news", title: "Fixture Mutual fined by the FCA over late regulatory reporting", days: 15, source: "news" },
      { kind: "launch", title: "Launches a mobile app with identity verification for new policyholders" },
    ],
    topics: ["fin-fraud", "fin-reporting", "fin-digital-onboarding"],
    // Recruitment marketing doesn't solve fraud: the hiring signal raises it without borrowing "Fraud and risk".
    problems: ["A possible need for Recruitment marketing", "Regulatory reporting"],
  },
  {
    slug: "fixture-logistics-freight",
    name: "Fixture Freight & Haulage Ltd",
    industryText: "Logistics haulage freight",
    signals: [
      { kind: "hiring", title: "Hiring 15 HGV Class 1 drivers for our night trunking fleet" },
      { kind: "expansion", title: "Opens a 120,000 sq ft distribution centre near the M1", source: "news" },
      { kind: "tool_change", title: "Rolled out telematics and proof of delivery tracking across the fleet", days: 20 },
    ],
    topics: ["log-fleet", "log-warehouse", "log-fleet"],
    problems: ["A possible need for Recruitment marketing", "A possible need for Systems integration and automation"],
  },
  {
    slug: "fixture-construction-build",
    name: "Fixture Build Contractors Ltd",
    industryText: "Construction contractor housing",
    signals: [
      { kind: "hiring", title: "Hiring Site Managers and a Quantity Surveyor for new housing developments" },
      { kind: "budget", title: "Awarded a £4.2M council framework for school refurbishments", days: 10 },
      { kind: "news", title: "Replacing windows and roofs across 300 council homes", days: 18, source: "news" },
      { kind: "compliance", title: "Site safety: all operatives now hold CSCS cards", days: 35 },
    ],
    contacts: [person("fixture-construction-build", 1, "Contracts Manager", "manager"), person("fixture-construction-build", 2, "HR Manager", "manager")],
    // Site managers are not "a new site"; replacing windows is not a legacy system.
    topics: ["recruiting-at-volume", "winning-contracts", null, "con-safety"],
    problems: ["Recruiting at volume"],
    noOffers: ["Systems integration and automation"],
  },
  {
    slug: "fixture-hospitality-harbour-hotel",
    name: "Fixture Harbour Hotel & Restaurant",
    industryText: "Hotel restaurant hospitality",
    signals: [
      { kind: "hiring", title: "Hiring chefs, kitchen porters and front of house staff for the summer season" },
      { kind: "website_change", title: "Added direct booking to the website; new reservations page" },
      { kind: "mention", title: "Guests praise the sea views in Tripadvisor reviews", days: 9, source: "news" },
      { kind: "expansion", title: "Opening a second restaurant on the quay", days: 30, source: "news" },
    ],
    contacts: [person("fixture-hospitality-harbour-hotel", 1, "General Manager", "owner"), person("fixture-hospitality-harbour-hotel", 2, "Head of Marketing", "director")],
    topics: ["hosp-staffing", "hosp-bookings", "hosp-reviews", "scaling-new-site"],
    problems: ["Bookings and occupancy", "Seasonal staffing", "A possible need for Website design and rebuild"],
    noOffers: ["Systems integration and automation", "Managed IT and cyber security"],
  },
  {
    slug: "fixture-technology-saas",
    name: "Fixture Cloudworks Ltd",
    industryText: "Software SaaS technology company",
    signals: [
      { kind: "hiring", title: "Hiring senior backend developers and a DevOps engineer (Kubernetes)" },
      { kind: "compliance", title: "Working towards SOC 2 Type II", days: 14 },
      { kind: "funding", title: "Raised $8M Series A to scale the platform", days: 20, source: "news" },
      // The shape the tool detector writes (packages/leads/src/tools.ts).
      { kind: "tool_change", title: "Replaced Fixture Billing Classic with Fixture Billing Cloud (Payments)", reason: "Switched Payments: Fixture Billing Classic to Fixture Billing Cloud", days: 25 },
    ],
    topics: ["tech-dev-hiring", "audit-certification", "funding", "replacing-legacy-system"],
    problems: ["Developer hiring", "Preparing for an audit or certification", "Replacing a legacy system"],
    softwareOk: true,
  },
  {
    slug: "fixture-education-academy-trust",
    name: "Fixture Valley Academy Trust",
    industryText: "Education academy trust schools",
    signals: [
      { kind: "news", title: "Open day for 2027 admissions announced", days: 8, source: "news" },
      { kind: "tender", title: "Invites tenders for a learning platform (LMS) across five schools" },
      { kind: "hiring", title: "Hiring a School Business Manager" },
      { kind: "funding", title: "Fixture Valley Academy Trust awarded a condition improvement fund grant for roof repairs", days: 40 },
    ],
    topics: ["edu-enrolment", "edu-learning-platforms", "recruiting-at-volume", "edu-funding"],
    problems: ["Enrolment and admissions", "Recruiting at volume"],
    noOffers: ["Systems integration and automation"],
  },
  {
    // A German Mittelstand engineering firm's careers and news pages.
    slug: "fixture-manufacturing-de-maschinenbau",
    name: "Fixture Maschinenbau GmbH",
    industryText: "Maschinenbau Manufacturing",
    signals: [
      {
        kind: "hiring",
        title: "Wir suchen einen Instandhaltungsleiter (m/w/d) für unser Werk",
        reason: "Instandhaltungsleiter (m/w/d): Reduzierung von Stillstandzeiten der Produktionslinien im Dreischichtbetrieb",
      },
      { kind: "expansion", title: "Neue Produktionshalle in Fixturestadt in Betrieb genommen", days: 30, source: "news" },
      { kind: "compliance", title: "Zertifiziert nach ISO 9001 und ISO 14001", days: 60 },
    ],
    // The English keyword rules only reach the categories (and ISO numbers); e5 is what places German text.
    topics: ["hiring", "growth", "audit-certification"],
    problems: ["A possible need for Recruitment marketing", "Preparing for an audit or certification"],
    noOffers: ["Systems integration and automation"],
  },
  {
    // A Spanish dental clinic's site.
    slug: "fixture-healthcare-es-clinica",
    name: "Clínica Dental Fixture S.L.",
    industryText: "Clínica dental healthcare",
    signals: [
      { kind: "hiring", title: "Buscamos higienista dental y auxiliar de clínica para nuestra nueva sede" },
      { kind: "website_change", title: "Nueva cita online: pide tu cita en nuestra web" },
      { kind: "expansion", title: "Abrimos una nueva clínica en Fixtureville", days: 20 },
    ],
    topics: ["healthcare", null, "growth"],
    problems: ["A possible need for Website design and rebuild", "A possible need for Recruitment marketing"],
    noOffers: ["Systems integration and automation"],
  },
];

describe("the seeded topics", () => {
  it("are read from the migration: 13 categories, 10 industries, their problems and services", () => {
    expect(TOPICS).toHaveLength(79);
    expect(TOPICS.filter((t) => t.kind === "category")).toHaveLength(13);
    expect(TOPICS.filter((t) => t.kind === "industry").map((t) => t.slug)).toEqual([
      "manufacturing",
      "retail",
      "professional-services",
      "healthcare",
      "finance",
      "logistics",
      "construction",
      "hospitality",
      "technology-industry",
      "education",
    ]);
    for (const t of TOPICS) if (t.parentId) expect(byId.has(t.parentId)).toBe(true);
  });
});

describe.each(CASES)("$slug", (c) => {
  const run = runPipeline(c);

  it("places each signal under a topic that fits the industry", () => {
    expect(run.topics).toEqual(c.topics);
  });

  it("scores it: signal, intent and opportunity, all explained", () => {
    expect(run.scores.signal).toBeGreaterThan(50);
    expect(run.scores.intent).toBeGreaterThan(30);
    expect(run.scores.opportunity).not.toBeNull();
    expect(run.scores.explanation.opportunity.factors.map((f) => f.key)).toEqual(["fit", "intent", "signal", "timing"]);
  });

  it("raises candidate problems that fit, each citing its evidence", () => {
    expect([...run.problems].sort()).toEqual([...c.problems].sort());
    for (const k of run.candidates) {
      expect(k.evidenceIds.length).toBeGreaterThan(0);
      expect(k.details.evidence.every((e) => e.evidence_ids.length === 1)).toBe(true);
      expect(k.details.evidence_urls.every((u) => u.startsWith(`https://${c.slug}.example.test/`))).toBe(true);
    }
    for (const o of c.noOffers ?? []) expect(run.offers).not.toContain(o);
  });

  it.skipIf(c.softwareOk)("doesn't read software problems into a company that never mentioned software", () => {
    for (const t of run.topics) expect(SOFTWARE_TOPICS).not.toContain(t);
    for (const p of run.problems) expect(SOFTWARE_PROBLEMS).not.toContain(p);
  });
});

describe("decision-makers by industry", () => {
  const hotel = () => new Map(runPipeline(CASES.find((c) => c.slug === "fixture-hospitality-harbour-hotel")!).candidates.map((k) => [OFFER_NAME.get(k.offerId!), k.contact?.role]));
  it("a hotel's lead-generation opportunity goes to its Head of Marketing", () => {
    expect(hotel().get("Lead generation campaigns")).toBe("Head of Marketing");
  });
  // Known defect (offers.ts, not changed here): the offer matcher's stop list drops "people" from the buyer
  // title "Head of People", leaving "head", which matches every "Head of …". Remove `.fails` once fixed.
  it.fails("a hotel's recruitment opportunity goes to the General Manager, not the Head of Marketing", () => {
    expect(hotel().get("Recruitment marketing")).toBe("General Manager");
  });
  it("a builder's recruitment opportunity goes to the HR Manager", () => {
    const run = runPipeline(CASES.find((c) => c.slug === "fixture-construction-build")!);
    expect(run.candidates[0]?.contact).toMatchObject({ role: "HR Manager", why: expect.stringContaining("HR Manager") });
  });
});

describe("keyword rules on the seeded topics", () => {
  const place = (text: string, kind: string) => slugOf(matchTopicRules(text, TOPICS, kind)?.topicId);

  it("keeps the words that make a phrase specific ('new site', 'online store', 'help desk', 'it support')", () => {
    expect(place("Site Managers wanted", "hiring")).toBe("hiring");
    expect(place("Fixture Freight opens a new site in Daventry", "expansion")).toBe("scaling-new-site");
    expect(place("Our store team is growing", "hiring")).toBe("retail");
    expect(place("Finance Director, based in Leeds", "hiring")).toBe("hiring");
    expect(place("Fixture Mutual appoints a new director of finance", "leadership")).toBe("leadership");
    expect(place("Front desk receptionist", "hiring")).toBe("hiring");
    expect(place("IT support engineer, 1st line help desk", "hiring")).toBe("it-support");
  });

  it("needs a phrase's words close together", () => {
    expect(place("Hiring Site Managers and a Quantity Surveyor for new housing developments", "hiring")).toBe("recruiting-at-volume");
    expect(place("Awarded a contract by the council", "tender")).toBe("winning-contracts");
  });

  it("lets general words place a technology topic only for a tool change", () => {
    expect(place("Replacing windows and roofs across 300 council homes", "news")).toBeNull();
    expect(place("Switch to LED lighting in all stores", "news")).toBe("retail");
    expect(place("Patient data protection training for all staff", "news")).toBe("onboarding-staff");
    expect(place("Post-merger integration of the two firms", "news")).toBeNull();
    expect(place("Replaced Fixture CRM Classic with Fixture CRM Cloud (CRM)", "tool_change")).toBe("replacing-legacy-system");
    expect(place("Switched Live chat: Fixture Chat A to Fixture Chat B", "tool_change")).toBe("replacing-legacy-system");
    expect(place("Data warehouse and reporting dashboards for the board", "news")).toBe("data-reporting-gaps");
  });

  it("prefers an industry's own problem when the text names the industry", () => {
    expect(place("Fixture Valley Academy Trust awarded a grant", "funding")).toBe("edu-funding");
    expect(place("Launches a new online store", "launch")).toBe("retail-online");
  });
});

describe("e5 for pages the English rules can't read", () => {
  it("refines a category-only placement when e5 is on (stubbed vectors), as the worker does", () => {
    const german = CASES.find((c) => c.slug === "fixture-manufacturing-de-maschinenbau")!.signals[0]!;
    const m = matchTopicRules([german.title, german.reason].join(". "), TOPICS, german.kind);
    expect(m?.by).toBe("kind");
    // The worker embeds the non-category topics and the signal; a stub stands in for multilingual-e5.
    const specific = TOPICS.filter((t) => t.kind !== "category");
    const vectors = specific.map((t, i) => ({ id: t.id, vector: specific.map((_, j) => (i === j ? 1 : 0)) }));
    const downtime = specific.findIndex((t) => t.slug === "mfg-downtime");
    const signalVector = specific.map((_, j) => (j === downtime ? 0.95 : j === downtime + 1 ? 0.2 : 0));
    expect(slugOf(nearestTopic(signalVector, vectors)?.topicId)).toBe("mfg-downtime");
  });
});
