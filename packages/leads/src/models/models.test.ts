import { describe, expect, it } from "vitest";
import { enrichCompanyPeople } from "../people";
import { planEnrichmentWrite } from "../persist";
import {
  combinedSignal,
  companySummary,
  duplicateCandidates,
  duplicateScore,
  findPeopleWithModels,
  Int8VectorIndex,
  labelledTitles,
  learnedScore,
  MODELS,
  modelFilePath,
  modelFileUrl,
  modelsForTier,
  llmsWithin,
  nameLikeCount,
  nearest,
  pageText,
  pairTitles,
  parseSwitches,
  peoplePageKind,
  rulesSignal,
  TitleClassifier,
  trainLeadModel,
  DEFAULT_SWITCHES,
  type Entity,
  type LocalModels,
} from "./index";
import type { ScoreInput } from "../score";

/** Bag-of-words vectors: texts sharing words are near, so nearest-neighbour logic can be tested without a model. */
function bow(text: string): number[] {
  const v = new Array(128).fill(0);
  for (const w of text.toLowerCase().replace(/^(query|passage): /, "").split(/[^a-z]+/).filter(Boolean)) {
    let h = 0;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % 128] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function fakeModels(over: Partial<LocalModels> = {}): LocalModels {
  return {
    has: { embed: true, entities: true, llm: false },
    embed: async (texts) => texts.map(bow),
    extractEntities: async () => [],
    generateJson: async () => null,
    ...over,
  };
}

describe("manifest", () => {
  it("gives every tier embeddings and GLiNER, and one Qwen by memory", () => {
    expect(modelsForTier("8gb").map((m) => m.name)).toEqual(["e5-small", "gliner-multi"]);
    expect(modelsForTier("16gb").map((m) => m.name)).toEqual(["e5-small", "gliner-multi", "qwen3-1.7b"]);
    expect(modelsForTier("24gb").map((m) => m.name)).toEqual(["e5-small", "gliner-multi", "qwen3-4b"]);
    expect(modelsForTier("32gb").map((m) => m.name)).toEqual(["e5-small", "gliner-multi", "qwen3-4b"]);
  });
  it("lets each tier load language models up to its ceiling only, smallest first", () => {
    expect(llmsWithin("8gb")).toEqual([]);
    expect(llmsWithin("16gb").map((m) => m.name)).toEqual(["qwen3-1.7b", "qwen3.5-2b", "qwen3-4b", "qwen3.5-4b"]);
    expect(llmsWithin("24gb").map((m) => m.name)).toEqual(["qwen3-1.7b", "qwen3.5-2b", "qwen3-4b", "qwen3.5-4b", "qwen3.5-9b"]);
    expect(llmsWithin("32gb").at(-1)!.name).toBe("qwen3.6-35b-a3b");
    const moe = MODELS.find((m) => m.name === "qwen3.6-35b-a3b")!;
    expect(moe.activeParams).toBeLessThan(moe.params / 10);
  });
  it("pins every file to a Hugging Face commit with its size and checksum", () => {
    for (const m of MODELS) {
      expect(m.source).toContain(m.files[0]!.hf.revision);
      for (const f of m.files) {
        expect(f.hf.revision).toMatch(/^[0-9a-f]{40}$/);
        // Model weights are big; the speech model also has a small preprocessor graph and a vocabulary.
        expect(f.size).toBeGreaterThan(m.kind === "speech" && /^(preprocessor|vocab)/.test(f.path) ? 50_000 : 1_000_000);
        expect(modelFileUrl("https://huggingface.co", m, f)).toBe(`https://huggingface.co/${f.hf.repo}/resolve/${f.hf.revision}/${f.hf.file}`);
      }
    }
    const moe = MODELS.find((m) => m.name === "qwen3.6-35b-a3b")!.files[0]!;
    expect([moe.sha256, moe.size]).toEqual(["f4ffe03c9139e6a905a5d346f77d9fabdd179367c3280dfd005d1e75ca5ed8c8", 20_542_732_576]);
  });
  it("addresses files by model and checksum, and only uses MIT or Apache-2.0 models (the speech model is CC-BY-4.0, credited in NOTICE)", () => {
    const e5 = MODELS[0]!;
    expect(modelFileUrl("https://updates.climbos.app/models/", e5, e5.files[0]!)).toBe(`https://updates.climbos.app/models/e5-small/${e5.files[0]!.sha256}/model.onnx`);
    expect(modelFilePath(e5, e5.files[1]!)).toBe(`models/e5-small/${e5.files[1]!.sha256}/tokenizer.json`);
    for (const m of MODELS) {
      expect(m.kind === "speech" ? ["CC-BY-4.0"] : ["MIT", "Apache-2.0"]).toContain(m.licence);
      for (const f of m.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("vectors", () => {
  it("finds the nearest rows and round-trips the int8 index", () => {
    const rows = [bow("chief executive officer"), bow("dental hygienist"), bow("software engineer")];
    expect(nearest(bow("executive officer"), rows, 2).map((n) => n.index)[0]).toBe(0);
    const index = new Int8VectorIndex(128, 1);
    ["a", "b", "c"].forEach((id, i) => index.add(id, rows[i]!));
    expect(index.search(bow("hygienist"), 1)[0]!.id).toBe("b");
    expect(index.search(bow("hygienist"), 1, (id) => id !== "b")[0]!.id).not.toBe("b");
    const copy = Int8VectorIndex.load(index.save());
    expect(copy.size).toBe(3);
    expect(copy.search(bow("software"), 1)[0]).toMatchObject({ id: "c" });
    expect(copy.remove("a")).toBe(true);
    expect(copy.size).toBe(2);
    expect(copy.search(bow("software"), 1)[0]!.score).toBeGreaterThan(0.5);
  });
});

describe("titles", () => {
  it("builds a labelled set of thousands of titles from the rules' vocabulary", () => {
    const labels = labelledTitles();
    expect(labels.length).toBeGreaterThan(2500);
    expect(labels.length).toBeLessThan(5000);
    expect(labels).toContainEqual({ title: "Head of Customer Success", seniority: "head", department: "customer_success" });
    expect(labels).toContainEqual({ title: "Geschäftsführer", seniority: "c_suite", department: "executive" });
  });
  it("keeps the rules' answer and sends only unmatched titles to the nearest labelled title", async () => {
    const asked: string[][] = [];
    const models = fakeModels({ embed: async (t) => (asked.push(t), t.map(bow)) });
    const tc = new TitleClassifier(models, 0.95);
    const [ceo, hygienist, odd] = await tc.classify(["Chief Executive Officer", "Senior Dental Hygienist", "Zzqx Wibble Frobnicator Quux"]);
    expect(ceo).toMatchObject({ seniority: "c_suite", department: "executive", source: "rules" });
    expect(hygienist!.source).toBe("rules");
    expect(odd).toMatchObject({ source: "rules", department: null });
    // Only the label set and the unmatched title were embedded.
    expect(asked.at(-1)).toEqual(["query: Zzqx Wibble Frobnicator Quux"]);
  });
  it("leaves titles alone when the embedding model isn't installed", async () => {
    const tc = new TitleClassifier(fakeModels({ has: { embed: false, entities: false, llm: false } }));
    expect((await tc.classify(["Wizard"]))[0]).toMatchObject({ source: "rules" });
  });
});

const TEAM = `<html><body><nav><a href="/">Home</a><h3>Jane Navbar</h3></nav><main>
<h2>Our team</h2>
<h3>Bradford Dockser</h3><p>Chief Executive Officer</p>
<h3>Mandy Lam</h3><p>Chief Financial Officer</p>
<h3>Mark Krog</h3><p>Vice President, Public Sector</p>
<p>“They changed how we run our buildings, honestly the best partner we have had in years.”</p><p>— Oscar Wilde</p>
<h4>Debra Elwell</h4><p>2 weeks ago</p><p>Great service!</p>
</main></body></html>`;

function span(text: string, s: string, label: string, score = 0.9): Entity {
  const start = text.indexOf(s);
  return { text: s, label, score, start, end: start + s.length };
}

describe("people on thin pages", () => {
  it("reads only team and about pages", () => {
    expect(peoplePageKind("https://greengen.com/leadership/")).toBe("team");
    expect(peoplePageKind("https://x.de/ueber-uns")).toBe("team");
    expect(peoplePageKind("https://x.com/about-us")).toBe("about");
    expect(peoplePageKind("https://x.com/products/widget")).toBeNull();
  });
  it("counts name-like headings and lines, not navigation", () => {
    // The four names in headings; "— Oscar Wilde" isn't a name line.
    expect(nameLikeCount(TEAM)).toBe(4);
    expect(pageText(TEAM).lines).not.toContain("Jane Navbar");
  });
  it("pairs each person with the title next to them", () => {
    const t = "Mandy Lam\nChief Financial Officer\nMark Krog\nVice President";
    const pairs = pairTitles([span(t, "Mandy Lam", "person"), span(t, "Chief Financial Officer", "job title"), span(t, "Mark Krog", "person"), span(t, "Vice President", "job title")]);
    expect(pairs.map((p) => [p.person.text, p.title?.text])).toEqual([
      ["Mandy Lam", "Chief Financial Officer"],
      ["Mark Krog", "Vice President"],
    ]);
  });
  it("adds the people the rules missed, with source and confidence, and drops quote and review authors", async () => {
    const models = fakeModels({
      extractEntities: async (text) =>
        ["Bradford Dockser", "Mandy Lam", "Mark Krog", "Oscar Wilde", "Debra Elwell"].map((n) => span(text, n, "person", 0.8)).concat([span(text, "Chief Financial Officer", "job title"), span(text, "Vice President, Public Sector", "job title")]),
    });
    const out = await findPeopleWithModels(models, [{ url: "https://greengen.com/leadership/", html: TEAM }], [{ name: "Bradford Dockser", role: "Chief Executive Officer", foundOn: "https://greengen.com/leadership/" }]);
    expect(out.added.map((p) => [p.name, p.role, p.source])).toEqual([
      ["Mandy Lam", "Chief Financial Officer", "gliner"],
      ["Mark Krog", "Vice President, Public Sector", "gliner"],
    ]);
    expect(out.added[0]!.confidence).toBe(0.8);
    expect(out.read[0]).toMatchObject({ gliner: true, qwen: false });
  });
  it("never adds a name that isn't in the page, and asks Qwen only when GLiNER is still thin", async () => {
    let asked = 0;
    const models = fakeModels({
      has: { embed: true, entities: true, llm: true },
      generateJson: async <T,>() => {
        asked++;
        return { people: [{ name: "Mandy Lam", title: "CFO" }, { name: "Invented Person", title: "CEO" }] } as T;
      },
    });
    const out = await findPeopleWithModels(models, [{ url: "https://greengen.com/team", html: TEAM }], [], { useLlm: true });
    expect(asked).toBe(1);
    expect(out.added.map((p) => p.name)).toEqual(["Mandy Lam"]);
    expect(out.added[0]).toMatchObject({ source: "qwen", role: "CFO" });
  });
  it("skips pages where the rules already found everyone", async () => {
    let called = false;
    const models = fakeModels({ extractEntities: async () => ((called = true), []) });
    const rules = ["Bradford Dockser", "Mandy Lam", "Mark Krog", "Debra Elwell"].map((name) => ({ name, role: null, foundOn: "https://g.com/team" }));
    await findPeopleWithModels(models, [{ url: "https://g.com/team", html: TEAM }], rules);
    expect(called).toBe(false);
  });
});

describe("enrichment hook", () => {
  it("passes the kept pages to the local models and keeps their people's source", async () => {
    let pages = 0;
    const r = await enrichCompanyPeople(
      { name: "GreenGen", website: "https://greengen.com" },
      {
        crawl: async () => ({
          url: "https://greengen.com/",
          title: "GreenGen",
          description: null,
          emails: [],
          phones: [],
          socials: [],
          people: [{ name: "Bradford Dockser", role: "Chief Executive Officer", foundOn: "https://greengen.com/leadership/", email: null, linkedin: null }],
          tech: [],
          contactPage: null,
          address: null,
          pages: [{ url: "https://greengen.com/leadership/", html: TEAM }],
        }),
        resolveMx: async () => [],
        refineFacts: async (facts) => {
          pages = facts.pages?.length ?? 0;
          facts.people.push({ name: "Mandy Lam", role: "Finanzchefin", foundOn: "https://greengen.com/leadership/", email: null, linkedin: null, source: "gliner", confidence: 0.8, seniority: "director", department: "finance", titleConfidence: 0.91 });
          return [{ source: "local_models", ok: true, fields: ["people"], confidence: 0.8, costCredits: 0, ms: 1, note: "1 person" }];
        },
      },
    );
    expect(pages).toBe(1);
    expect(r.facts?.pages).toBeUndefined();
    expect(r.log.some((l) => l.source === "local_models")).toBe(true);
    const mandy = r.people.find((p) => p.name === "Mandy Lam");
    expect(mandy).toMatchObject({ source: "gliner", sourceConfidence: 0.8, seniority: "director", department: "finance", titleConfidence: 0.91 });
  });
});

describe("saving what the models found", () => {
  it("fills an empty category from the top industry and keeps the top 3, the summary and their sources", () => {
    const facts = { url: "https://greengen.com/", title: "GreenGen", description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null, model: { industries: [{ name: "Environmental Services", score: 0.83 }, { name: "Real Estate", score: 0.81 }], summary: "Energy projects for real estate owners.", summarySource: "qwen3-4b" } };
    const company = { name: "GreenGen", website: "https://greengen.com", domain: "greengen.com", email: null, phone: null, address: null, city: null, country: "US", category: null, enrichment: null };
    const plan = planEnrichmentWrite({ company, outcome: { facts, pattern: null, companyEmail: null, people: [], log: [], costCredits: 0 }, existingContacts: [], profile: { categories: ["Environmental Services"], locations: [], tech: [] }, at: "2026-12-01T00:00:00.000Z" });
    expect(plan.companyPatch).toMatchObject({ category: "Environmental Services", enrichment: { category: { source: "e5", confidence: 0.83 }, industries: { source: "e5" }, summary: { source: "qwen3-4b", value: "Energy projects for real estate owners." } } });
    // The category counts in the score at once.
    expect(plan.companyPatch.score_reasons).toEqual(expect.arrayContaining([expect.objectContaining({ factor: "category", points: 25 })]));
    const kept = planEnrichmentWrite({ company: { ...company, category: "Consulting" }, outcome: { facts, pattern: null, companyEmail: null, people: [], log: [], costCredits: 0 }, existingContacts: [], profile: { categories: [], locations: [], tech: [] }, at: "2026-12-01T00:00:00.000Z" });
    expect(kept.companyPatch.category).toBeUndefined();
  });
});

describe("signals, duplicates, summaries, scoring, switches", () => {
  it("keeps the rules' kind and lets the model fill only what the rules missed", () => {
    expect(rulesSignal("Acme raises $10M Series A").kind).toBe("funding");
    expect(combinedSignal(rulesSignal("Acme raises $10M Series A"), { kind: "launch", score: 0.9, margin: 0.1, source: "e5" }).kind).toBe("funding");
    expect(combinedSignal(rulesSignal("Hello world"), { kind: "launch", score: 0.9, margin: 0.1, source: "e5" })).toMatchObject({ kind: "launch", source: "e5" });
  });
  it("suggests look-alike companies as duplicates and never more", async () => {
    expect(duplicateScore(0.7)).toBe(0);
    expect(duplicateScore(1)).toBe(1);
    const pairs = await duplicateCandidates(fakeModels({ embed: async (t) => t.map((x) => bow(x.replace(/ltd/i, ""))) }), [
      { id: "a", name: "Bright Smile Dental", city: "Bristol", domain: "brightsmile.co.uk" },
      { id: "b", name: "Bright Smile Dental Ltd", city: "Bristol", domain: "brightsmile.co.uk" },
      { id: "c", name: "Harbour Logistics", city: "Leeds", domain: "harbour.co.uk" },
    ]);
    expect(pairs.map((p) => [p.a, p.b])).toEqual([["a", "b"]]);
  });
  it("writes a summary only with a language model", async () => {
    expect(await companySummary(fakeModels(), { name: "X", text: "We fix roofs in Austin for homeowners and businesses alike." })).toBeNull();
    const s = await companySummary(fakeModels({ has: { embed: true, entities: true, llm: true }, generateJson: async <T,>() => ({ summary: " Fixes roofs in Austin. " }) as T }), { name: "X", text: "We fix roofs in Austin for homeowners and businesses alike." });
    expect(s).toBe("Fixes roofs in Austin.");
  });
  it("learns lead weights only from enough outcomes", () => {
    const base: ScoreInput = { category: "Dentists", city: "Bristol", country: "GB", address: null, website: "x.com", email: null, phone: null, tech: [], peopleCount: 1, bestEmailStatus: null };
    const profile = { categories: ["Dentists"], locations: ["Bristol"], tech: [] };
    const outcomes = Array.from({ length: 200 }, (_, i) => {
      const hasEmail = i % 2 === 0;
      return { input: { ...base, email: hasEmail ? "a@x.com" : null, bestEmailStatus: hasEmail ? ("valid" as const) : null }, won: hasEmail ? i % 10 !== 0 : i % 10 === 1 };
    });
    expect(trainLeadModel(outcomes.slice(0, 40), profile)).toBeNull();
    const model = trainLeadModel(outcomes, profile)!;
    expect(model.positives).toBeGreaterThanOrEqual(50);
    const withEmail = learnedScore(model, { ...base, email: "a@x.com", bestEmailStatus: "valid" }, profile);
    const without = learnedScore(model, base, profile);
    expect(withEmail.score).toBeGreaterThan(without.score);
    expect(withEmail.reasons[0]!.factor).toBe("email");
  });
  it("reads the switches, falling back to the gate's defaults", () => {
    expect(parseSwitches(null)).toEqual(DEFAULT_SWITCHES);
    expect(parseSwitches({ people: !DEFAULT_SWITCHES.people, nonsense: true }).people).toBe(!DEFAULT_SWITCHES.people);
  });
});
