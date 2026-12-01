// The intelligence quality gate's hand labels (packages/leads/quality/intel-labels.json) stay in step with
// the saved companies and the built-in topics, and the gate reads the topics as the migrations leave them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_OFFERS, offerFits } from "../packages/leads/quality/intel";
import { seededTopics, shippedTopics } from "../packages/leads/quality/shipped-topics";

const Q = join(__dirname, "../packages/leads/quality");
const MIGRATIONS = join(__dirname, "../supabase/migrations");
const topics = shippedTopics(MIGRATIONS);
const labels = JSON.parse(readFileSync(join(Q, "intel-labels.json"), "utf8")) as Record<string, { text: string; topics: string[] }[]>;

describe("intelligence quality gate", () => {
  it("reads every built-in topic from the seed, with parents and keywords", () => {
    expect(topics.length).toBe(79);
    expect(topics.filter((t) => t.kind === "category")).toHaveLength(13);
    expect(topics.find((t) => t.slug === "tool-integration")).toMatchObject({ name: "Tools that don't work together", parentId: "technology", kind: "problem" });
    expect(topics.find((t) => t.slug === "growth")!.keywords).toContain("new office");
  });

  it("applies later keyword changes over the seed (20261207100000_topic_keywords.sql)", () => {
    const seed = seededTopics(readFileSync(join(MIGRATIONS, "20261202100000_intelligence.sql"), "utf8"));
    const before = seed.find((t) => t.slug === "energy-emissions")!.keywords;
    const after = topics.find((t) => t.slug === "energy-emissions")!.keywords;
    expect(before).not.toContain("fossil fuels");
    expect(after).toContain("fossil fuels");
    // The first keywords (what e5 reads) keep the seed's order.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(topics.map((t) => t.slug)).toEqual(seed.map((t) => t.slug));
  });

  it("labels every saved headline, in order, with known topics only", () => {
    const known = new Set(topics.map((t) => t.slug));
    for (const slug of readdirSync(join(Q, "companies"))) {
      const truth = JSON.parse(readFileSync(join(Q, "companies", slug, "truth.json"), "utf8")) as { signals?: { text: string }[] };
      const want = (truth.signals ?? []).map((s) => s.text);
      expect((labels[slug] ?? []).map((l) => l.text), slug).toEqual(want);
    }
    for (const l of Object.values(labels).flat()) for (const t of l.topics) expect(known.has(t), t).toBe(true);
  });

  it("an offer fits a headline by its kind or a labelled topic", () => {
    const expansion = FIXTURE_OFFERS.find((o) => o.id === "offer-expansion")!;
    expect(offerFits(expansion, { text: "Opens a new office", kind: "expansion", topics: [] })).toBe(true);
    expect(offerFits(expansion, { text: "Raised money", kind: "funding", topics: ["entering-new-market"] })).toBe(true);
    expect(offerFits(expansion, { text: "A blog post", kind: "other", topics: [] })).toBe(false);
  });
});
