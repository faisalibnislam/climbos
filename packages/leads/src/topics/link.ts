import { cosine, matchTopicRules, type Topic, type TopicKind } from "../intel/topics";

// A topic group linked to the intelligence engine's topics (intent_topics:
// industries, services, products), so a group like "Dental, implants,
// hygiene" sits under Healthcare and its signals and offers line up. Rules on
// the group's terms first (the same keyword rules signals use); then e5,
// the group's raw (uncentred) centroid against each topic's description, only when one topic
// is clearly nearest.

/** The kinds a group of companies can be: what they are or sell, not a signal category, problem or competitor. */
export const GROUP_TOPIC_KINDS: readonly TopicKind[] = ["industry", "service", "product"];

/** From the quality gate (packages/leads/quality/topics.ts): centroid to topic cosine and the lead over the next topic. */
export const GROUP_TOPIC_E5 = { min: 0.82, margin: 0.01 };
/** Rules count only with two of the topic's phrases in the group's terms (one generic word like "building" misleads). */
export const GROUP_TOPIC_RULES_MIN = 0.8;

export type GroupTopicLink = { topicId: string; by: "rules" | "e5"; score: number };

export function linkGroupToTopic(
  terms: readonly string[],
  centroid: ArrayLike<number> | null,
  topics: readonly Topic[],
  topicVectors: readonly { id: string; vector: readonly number[] }[] = [],
  e5 = GROUP_TOPIC_E5,
): GroupTopicLink | null {
  const usable = topics.filter((t) => GROUP_TOPIC_KINDS.includes(t.kind));
  const text = terms.slice(0, 6).join(". ");
  const hit = text ? matchTopicRules(text, usable, "") : null;
  if (hit && hit.by === "rules" && hit.score >= GROUP_TOPIC_RULES_MIN) return { topicId: hit.topicId, by: "rules", score: hit.score };
  if (!centroid || !topicVectors.length) return null;
  const c = Array.from(centroid, Number);
  // e5 links to industries only: against services and products it picked wrong ones (quality gate, 2026-12-01).
  const allowed = new Set(usable.filter((t) => t.kind === "industry").map((t) => t.id));
  const ranked = topicVectors.filter((t) => allowed.has(t.id)).map((t) => ({ id: t.id, s: cosine(c, t.vector) })).sort((a, b) => b.s - a.s);
  const [first, second] = ranked;
  if (!first || first.s < e5.min || (second && first.s - second.s < e5.margin)) return null;
  return { topicId: first.id, by: "e5", score: Math.round(first.s * 100) / 100 };
}
