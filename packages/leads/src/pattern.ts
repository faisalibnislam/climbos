// Email pattern inference: from the work emails a company publishes, work
// out how it builds addresses ("first.last", "flast", ...), then apply that
// to the other people it lists. The result is a guess with a confidence; it
// must be verified (Reacher or a paid lookup) before anyone is emailed.

import { PATTERNS, classifyEmail, normaliseNamePart, shapesFor, type PatternId } from "./emails";
import { splitName } from "./names";

export type InferredPattern = {
  pattern: PatternId;
  /** 0 to 1. */
  confidence: number;
  /** Addresses that support the pattern. */
  examples: string[];
  /** How many addresses were looked at, and how many disagreed. */
  evidence: number;
  conflicts: number;
};

export function hostOf(domain: string): string {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/:].*$/, "");
}

/** Builds an address from a pattern, or null when the name doesn't allow it. */
export function buildEmail(pattern: PatternId, name: { first: string; last: string | null }, domain: string): string | null {
  const f = normaliseNamePart(name.first);
  const l = name.last ? normaliseNamePart(name.last) : "";
  const host = hostOf(domain);
  if (!f || !host.includes(".")) return null;
  if (!l && pattern !== "first") return null;
  const p = PATTERNS.find((x) => x.id === pattern)!;
  return `${p.build(f, l)}@${host}`;
}

/** Every pattern that would produce this address for this name. */
export function patternsMatching(name: { first: string; last: string | null }, email: string): PatternId[] {
  const at = email.lastIndexOf("@");
  if (at < 1) return [];
  const domain = email.slice(at + 1);
  const target = email.toLowerCase();
  return PATTERNS.filter((p) => buildEmail(p.id, name, domain) === target).map((p) => p.id);
}

/**
 * Infers the company's pattern. Named pairs (a listed person and the email
 * shown next to them) are strong evidence; loose personal addresses without
 * a name count half, read from their shape.
 */
/** An address at the company's domain or a parent of it ("@nyu.edu" for sps.nyu.edu): its people's mail often lives there. */
const atCompany = (email: string, host: string) => {
  const d = email.slice(email.lastIndexOf("@") + 1);
  return d === host || (d.includes(".") && host.endsWith(`.${d}`));
};

export function inferEmailPattern(
  pairs: { name: string; email: string }[],
  domain: string,
  looseEmails: string[] = [],
): InferredPattern | null {
  const host = hostOf(domain);
  const votes = new Map<PatternId, number>();
  const examples = new Map<PatternId, string[]>();
  let evidence = 0;
  const seen = new Set<string>();
  const vote = (ids: PatternId[], weight: number, email: string) => {
    if (!ids.length) return;
    evidence++;
    for (const id of ids) {
      votes.set(id, (votes.get(id) ?? 0) + weight / ids.length);
      examples.set(id, [...(examples.get(id) ?? []), email]);
    }
  };
  for (const pair of pairs) {
    const email = pair.email.trim().toLowerCase();
    if (!atCompany(email, host) || classifyEmail(email) === "generic" || seen.has(email)) continue;
    const name = splitName(pair.name);
    if (!name) continue;
    seen.add(email);
    vote(patternsMatching(name, email), 1, email);
  }
  for (const raw of looseEmails) {
    const email = raw.trim().toLowerCase();
    if (!atCompany(email, host) || classifyEmail(email) === "generic" || seen.has(email)) continue;
    seen.add(email);
    vote(shapesFor(email.slice(0, email.lastIndexOf("@"))), 0.5, email);
  }
  let best: PatternId | null = null;
  let bestVotes = 0;
  let total = 0;
  for (const [id, v] of votes) {
    total += v;
    if (v > bestVotes || (v === bestVotes && best && prior(id) > prior(best))) {
      best = id;
      bestVotes = v;
    }
  }
  if (!best) return null;
  const share = bestVotes / total;
  // One clean named example gives 0.7; each more adds 0.1, up to 0.9. Disagreement scales it down.
  const confidence = Math.round(share * Math.min(0.9, 0.6 + 0.1 * bestVotes) * 100) / 100;
  const support = examples.get(best) ?? [];
  return { pattern: best, confidence, examples: support, evidence, conflicts: evidence - support.length };
}

function prior(id: PatternId): number {
  return PATTERNS.find((p) => p.id === id)!.prior;
}

/**
 * Candidate addresses for one person, best first: the inferred pattern
 * (if any), then the most common patterns in general.
 */
export function candidateEmails(
  name: { first: string; last: string | null },
  domain: string,
  inferred: InferredPattern | null,
  max = 3,
): { address: string; pattern: PatternId; confidence: number }[] {
  const out: { address: string; pattern: PatternId; confidence: number }[] = [];
  const seen = new Set<string>();
  const push = (pattern: PatternId, confidence: number) => {
    const address = buildEmail(pattern, name, domain);
    if (!address || seen.has(address)) return;
    seen.add(address);
    out.push({ address, pattern, confidence });
  };
  if (inferred) push(inferred.pattern, Math.round(inferred.confidence * 0.85 * 100) / 100);
  // General priors: roughly how common each pattern is at small businesses.
  for (const p of [...PATTERNS].sort((a, b) => b.prior - a.prior)) push(p.id, Math.round((p.prior / 10) * 0.35 * 100) / 100);
  return out.slice(0, max);
}
