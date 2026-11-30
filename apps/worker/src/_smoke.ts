import { detectSecSignals, detectNews, fetchJobs, detectNpiExpansion, type AtsBoard } from "@climbos/leads";
const UA = "climbOS signals check admin@climbos.app";
let last = 0; const pace = async () => { const w = last + 200 - Date.now(); if (w > 0) await new Promise((r) => setTimeout(r, w)); last = Date.now(); };
const show = (label: string, s: { kind: string; reason?: string; eventAt?: string | null; sourceUrl?: string | null }[]) => console.log(label, s.length, s.map((x) => `${x.kind}|${x.reason}|${x.eventAt?.slice(0, 10)}|${x.sourceUrl?.slice(0, 80)}`));
for (const c of [
  { name: "Anthropic", domain: "anthropic.com", city: "San Francisco", address: "548 Market St, San Francisco, CA 94104", country: "US" },
  { name: "Apple Inc.", domain: "apple.com", cik: "0000320193" },
  { name: "Figure AI", domain: "figure.ai", city: "Sunnyvale", address: "Sunnyvale, CA 94089" },
  { name: "Joe's Pizza", domain: null, city: null },
]) {
  try { const r = await detectSecSignals(c, { userAgent: UA, pace }); show(`SEC ${c.name} cik=${r.cik}`, r.signals); } catch (e) { console.log("SEC", c.name, "ERR", (e as Error).message); }
}
let gl = 0; const gpace = async () => { const w = gl + 5500 - Date.now(); if (w > 0) await new Promise((r) => setTimeout(r, w)); gl = Date.now(); };
for (const c of [{ name: "Anthropic", domain: "anthropic.com", city: "San Francisco" }, { name: "Notion", domain: "notion.so", city: "San Francisco", category: "software" }, { name: "Figure AI", domain: "figure.ai" }]) {
  try { show(`GDELT ${c.name}`, await detectNews(c, { pace: gpace })); } catch (e) { console.log("GDELT", c.name, "ERR", (e as Error).message); }
}
const boards: AtsBoard[] = [
  { provider: "smartrecruiters", token: "BoschGroup", url: "" },
  { provider: "recruitee", token: "bunq", url: "" },
  { provider: "personio", token: "personio", url: "", tld: "de" },
  { provider: "teamtailor", token: "career", url: "" },
  { provider: "greenhouse", token: "anthropic", url: "" },
  { provider: "lever", token: "palantir", url: "" },
];
for (const b of boards) {
  try { const r = await fetchJobs(b); console.log("ATS", b.provider, b.token, r ? `${r.jobs.length} roles more=${r.more} e.g. ${r.jobs.slice(0, 2).map((j) => `${j.title} @ ${j.location} [${j.department}] text=${(j.text ?? "").length}`).join("; ")}` : "null (no board or robots says no)"); } catch (e) { console.log("ATS", b.provider, "ERR", (e as Error).message); }
}
try { show("NPI Kaiser", await detectNpiExpansion({ name: "One Medical", city: "San Francisco" }, [], {})); } catch (e) { console.log("NPI ERR", (e as Error).message); }
