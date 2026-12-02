// The smart-search rules' readings of a broad set of queries on every page, written to
// src-tauri/src/search/data/parse-golden.json. The Rust parser (src-tauri/src/search/parse.rs) reads the same file
// and must give identical JSON, so the two can't drift apart.
//
// This test fails when the file is out of date. Rewrite it with:
//   UPDATE_SEARCH_GOLDEN=1 pnpm vitest run apps/mac/src/engine/search/parse-golden.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPlaces } from "@climbos/leads/directory-fields";
import { modelAsk, parseQuery, readModelAnswer, type DynamicVocab, type PageId } from "@climbos/leads/search";

const FILE = join(__dirname, "../../../src-tauri/src/search/data/parse-golden.json");

const NOWS: Record<string, string> = {
  main: "2026-12-01T12:00:00Z",
  monthEnd: "2026-03-31T12:00:00Z",
  leap: "2028-02-29T08:00:00Z",
};
const VOCABS: Record<string, DynamicVocab> = {
  ws: {
    topics: [
      { id: "t1", name: "Payments" },
      { id: "t2", name: "Cloud security" },
      { id: "t3", name: "Data Privacy" },
    ],
    technologies: ["Shopify", "HubSpot", " Klaviyo ", "Square", "Acme Engine", "notion"],
  },
};

type Case = { q: string; page: PageId; unit?: "km" | "mi"; vocab?: string; now?: string };

// From packages/leads/src/search/search.test.ts, role-near.test.ts and apps/mac/src/engine/search/search.test.ts.
const FROM_TESTS: [string, PageId?][] = [
  ["around 50 employees"], ["CEOs in role for more than 5 years"], ["companies founded in 2015"], ["CTOs who started this year"], ["CTOs within 50 miles of Austin"],
  ["engineers near New York"], ["engineers who started in 2024"], ["founders who started recently"], ["founders within 25 km of Toronto with verified emails"],
  ["marketing directors who joined last year"], ["near Chicago"], ["near Xyzzyville"], ["new CEO appointments this week"], ["new CFOs"], ["newly appointed CMOs in Texas"],
  ["sales managers near Chicago"], ["startups in New York"], ["500+ employees"], ["companies in Jordan"], ["companies on Square", "companies"],
  ["companies using Shopify or WooCommerce", "companies"], ["companies with 50-200 employees"], ["CTOs at fintech startups in Berlin"], ["CTOs with verified emails", "people"],
  ["directeurs commerciaux en France"], ["directors in France"], ["Einkaufsleiter at Siemens"], ["engineers at stripe.com"], ["founded after 2015"], ["founded in the last 5 years"],
  ["funding in the last 90 days at Acme", "signals"], ["funding rounds in the last 90 days about payments", "signals"], ["funding", "signals"],
  ["gerentes de ventas en España con más de 100 empleados"], ["Geschäftsführer von Softwarefirmen in München"], ["hiring this month", "find"], ["hiring this month", "signals"],
  ["hiring this week", "signals"], ["John Smith at Acme Corp"], ["Jordan Peterson"], ["klempner"], ["logistics companies", "companies"], ["logistics", "companies"], ["lost deals", "find"],
  ["marketing agencies"], ["marketing managers with more than 50 employees"], ["marketing managers"], ["marketing"], ["open tenders on TED for cleaning", "tenders"],
  ["open tenders on TED", "tenders"], ["people who run IT in Austria"], ["revenue over $10M"], ["rising intent", "intent"], ["saved opportunities with score above 70", "opportunities"],
  ["Shopify stores without Klaviyo in London", "companies"], ["Signale diesen Monat", "signals"], ["small businesses in Ohio"], ["square footage", "companies"], ["under 10 employees"],
  ["very high intent rising", "intent"], ["VPs of sales in Germany with more than 50 employees"], ["VPs of sales in Germany"], ["warm up"], ["Zahnärzte in Hamburg"], ["VPs in Germany"],
  ["CTOs who started this year", "people"], ["new companies"], ["new VPs of sales in the last 6 months"], ["VPs near Boston", "people"], ["payments Finanzierungsrunden", "signals"],
  ["Einkaufsleiter"], ["information director"],
];

// More of each kind, per page.
const MORE: string[] = [
  "heads of marketing at SaaS companies in the UK", "c-suite at law firms in California", "CFOs and COOs at nursing homes in Florida", "IT managers in Washington",
  "people who manage payroll", "who is in charge of procurement at Siemens", "folks who look after customer success in Paris", "those who lead engineering",
  "between 10 and 50 employees", "more than 1,000 employees", "1 000 employees", "with fewer than 5k staff", "employees over 200", "headcount under 30", "5000 employees",
  "revenue between 1m and 10m", "making over 5 million in revenue", "with more than 2.5 million", "over 3bn revenue", "under $500k turnover", "10m+ revenue", "revenue of 1.5m to 2.3m",
  "founded before 2000", "founded since 1999", "established in 2010", "gegrundet nach 2018", "fundada desde 2012", "recently founded startups", "young companies in Spain",
  "today", "yesterday's funding", "last quarter", "this year", "in the past 3 weeks", "previous 45 days", "letzten 2 Wochen", "ultimos 6 meses", "senaste 3 veckor", "recently",
  "score above 80", "fit score of at least 101", "intent score over 60", "strength above 40", "stronger than 70",
  "with an email", "having phone numbers", "on LinkedIn", "linkedin profiles", "verified email addresses", "not enriched", "enriched companies", "still open", "including closed",
  "very hot companies", "hot leads", "warm accounts", "cold", "spiking", "cooling off", "heating up",
  "dismissed", "won", "reviewed tenders", "bookmarked", "SAM.gov tenders", "sam gov", "find a tender", "contracts finder", "tenders electronic daily",
  "using HubSpot and Salesforce", "not using Shopify", "doesn't use Klaviyo", "built on WordPress", "powered by Stripe", "ohne Shopify", "sans HubSpot", "uses Notion or Slack",
  "Notion", "zoom", "React developers", "slack", "Acme Engine users", "data privacy companies", "cloud security", "Payments",
  "US companies", "U.S. based", "companies in the us", "IT directors", "it consultants", "German companies", "Brazilian startups", "Georgia", "in Georgia", "Chad",
  "Kenya", "jersey", "New York", "new york", "Washington state", "cities like Munich", "in München", "Zürich", "São Paulo", "Montréal",
  "agencies", "stores", "hotels in Lisbon", "dentists", "banks in Frankfurt", "the logistics industry", "fintech", "e-commerce brands", "SaaS", "insurtech startups",
  "Logistikunternehmen", "Softwarefirma", "at Logistikunternehmen", "at SaaS companies", "agency partners", "senior engineers", "partners at law firms", "decision makers",
  "news", "press mentions", "ads", "hiring", "leadership changes", "funding rounds",
  "small businesses", "mid-sized companies", "enterprises", "fortune 500", "smbs in texas", "scale ups", "start ups", "scaleups",
  "CTOs who joined in the last 2 years", "VPs who started last month", "managers started in a new role in 2025", "directors over 3 years in role",
  "engineers in their role for more than 2 years", "less than a year in role", "new in role CFOs", "recently hired designers", "new head of sales this quarter", "new york engineers",
  "new business owners", "new ads", "new adventures", "new hire at Acme", "CEOs within 100 km of Paris", "CEOs within 10 mi of san francisco and verified emails",
  "designers close to Berlin", "accountants around Lyon", "lawyers nearby Seattle", "within 30 miles of Portland Maine", "near New York City", "near nyc", "near St. Louis",
  "VPs and directors", "Germany or Austria", "sales and marketing", "Berlin or Munich", "Shopify or WooCommerce stores",
  "Acme", "john", "plumbers", "plumbers in Ohio", "the best", "3d printing companies", "a b c d e", "x".repeat(320), "", "   ", "🚀 founders in Berlin 🚀", "C++ developers", "node.js engineers",
  "AI startups", "ai companies", "HR managers", "hr", "PR agencies", "R&D directors", "Head of R&D", "chief technology officers", "ceo", "CEO's assistant",
  "Inhaber von Zahnarztpraxen", "propriétaires de restaurants à Lyon", "dueños de restaurantes en Madrid", "titolari di ristoranti a Milano", "eigenaren van restaurants in Amsterdam",
  "people who work in finance", "people who own restaurants", "people who handle IT", "folks who oversee security",
];

const PAGES: PageId[] = ["find", "companies", "people", "lists", "signals", "intent", "opportunities", "tenders"];

function cases(): Case[] {
  const out: Case[] = [];
  for (const [q, page] of FROM_TESTS) out.push({ q, page: page ?? "find" });
  for (const q of MORE) for (const page of PAGES) out.push({ q, page });
  // Units, the workspace's words and other days.
  for (const q of ["near Chicago", "CTOs within 50 miles of Austin", "engineers near London", "founders within 25 km of Toronto"]) out.push({ q, page: "find", unit: "mi" }, { q, page: "people", unit: "mi" });
  for (const q of ["Shopify stores without Klaviyo", "companies using Acme Engine", "payments companies", "cloud security", "Data Privacy funding", "notion users", "square"])
    for (const page of PAGES) out.push({ q, page, vocab: "ws" });
  for (const now of ["monthEnd", "leap"])
    for (const q of ["CTOs who started last month", "VPs who started this quarter", "directors in role for more than 1 year", "engineers who joined in the last 18 months", "founded in the last 5 years", "startups", "new companies", "this month"])
      out.push({ q, page: "find", now }, { q, page: "companies", now });
  return out;
}

// The model's call for leftover words, and its answers read back (llm.ts).
const LEFTOVERS = ["Finanzierungsrunden Zahnärzte", "ab", "payments 🚀"];
const ANSWERS: { q: string; page: PageId; vocab?: string; answer: unknown }[] = [
  { q: "payments Finanzierungsrunden", page: "signals", answer: { filters: [{ field: "signal_kind", value: "funding", words: "Finanzierungsrunden" }, { field: "signal_kind", value: "nope", words: "payments" }] } },
  { q: "Einkaufsleiter in Bayern", page: "find", answer: { filters: [{ field: "department", value: "operations", words: "Einkaufsleiter" }, { field: "seniority", value: "head", words: "einkaufsleiter" }, { field: "country", value: "DE", words: "Bayern" }, { field: "industry", value: "x", words: "Bayern" }] } },
  { q: "Datenschutz Firmen", page: "companies", vocab: "ws", answer: { filters: [{ field: "topic", value: "Data Privacy", words: "Datenschutz" }, { field: "topic", value: "Nope", words: "Firmen" }] } },
  { q: "Klempner", page: "people", answer: { filters: [{ field: 5, value: null, words: ["Klempner"] }, "x"] } },
  { q: "VPs in Germany", page: "find", answer: { filters: [{ field: "country", value: "DE", words: "Germany" }] } },
  { q: "zahnarzte", page: "find", answer: null },
];

export function goldenJson(): string {
  const now = new Date(NOWS.main!);
  const all = cases().map((c) => {
    const r = parseQuery(c.q, { page: c.page, now: new Date(NOWS[c.now ?? "main"]!), unit: c.unit, vocab: c.vocab ? VOCABS[c.vocab] : undefined });
    return { ...c, result: { ...r, ms: 0 } };
  });
  const asks = PAGES.flatMap((page) => LEFTOVERS.flatMap((leftover) => [undefined, "ws"].map((vocab) => ({ page, leftover, vocab, ask: modelAsk(page, leftover, vocab ? VOCABS[vocab] : undefined) }))));
  const answers = ANSWERS.map((a) => {
    const vocab = a.vocab ? VOCABS[a.vocab] : undefined;
    return { ...a, asks: readModelAnswer(parseQuery(a.q, { page: a.page, now, vocab }), a.answer, vocab) };
  });
  return `${JSON.stringify({ note: "Generated by apps/mac/src/engine/search/parse-golden.test.ts. Don't edit by hand.", nows: Object.fromEntries(Object.entries(NOWS).map(([k, v]) => [k, Date.parse(v)])), vocabs: VOCABS, cases: all, asks, answers }, null, 0)}\n`;
}

describe("the smart-search rules' golden readings for the Rust side", () => {
  it("are up to date with the TypeScript", async () => {
    await loadPlaces();
    const fresh = goldenJson();
    if (process.env.UPDATE_SEARCH_GOLDEN) writeFileSync(FILE, fresh);
    expect(readFileSync(FILE, "utf8") === fresh, "parse-golden.json is stale: run with UPDATE_SEARCH_GOLDEN=1 to rewrite it").toBe(true);
  });
});
