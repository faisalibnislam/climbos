// The enrichment waterfall: try sources cheapest first, record what each one
// returned (fields, confidence, cost), and stop as soon as the answer is good
// enough. Free sources (the company's website, pattern inference, our own
// checks, a self-hosted Reacher) always run before paid ones, and paid ones
// only run when allowed and within budget.

import type { BetterContactInput, BetterContactResult } from "./bettercontact";
import type { PatternId } from "./emails";
import { PATTERNS } from "./emails";
import { candidateEmails, type InferredPattern } from "./pattern";
import type { ReacherVerdict } from "./reacher";
import { checkEmail, mailDomainFor, type EmailCheck, type MxRecord, type MxResolver } from "./verify";

export type StepLog = {
  source: string;
  ok: boolean;
  /** Fields the step filled or confirmed. */
  fields: string[];
  /** 0 to 1, for what this step produced. */
  confidence: number | null;
  costCredits: number;
  ms: number;
  note?: string;
  error?: string;
};

export type WaterfallStep<S> = {
  source: string;
  /** Credits this step costs when it runs (0 for free steps). */
  costCredits: number;
  /** Skip the step (no log entry) when this says no. */
  when?: (state: S) => boolean;
  run: (state: S) => Promise<Omit<StepLog, "source" | "costCredits" | "ms"> & { costCredits?: number }>;
};

/**
 * Runs steps in order until `done(state)` is true. Steps change `state`
 * themselves; the log records each one. A step that throws is logged and
 * the waterfall moves on. Paid steps are skipped once `budgetCredits` is
 * used up.
 */
export async function runWaterfall<S>(
  state: S,
  steps: WaterfallStep<S>[],
  opts: { done: (state: S) => boolean; budgetCredits?: number; now?: () => number },
): Promise<{ state: S; log: StepLog[]; costCredits: number }> {
  const now = opts.now ?? Date.now;
  const log: StepLog[] = [];
  let spent = 0;
  for (const step of steps) {
    if (opts.done(state)) break;
    if (step.when && !step.when(state)) continue;
    if (step.costCredits > 0 && spent + step.costCredits > (opts.budgetCredits ?? 0)) {
      log.push({ source: step.source, ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: "Skipped: no paid credits left for lookups." });
      continue;
    }
    const t = now();
    try {
      const out = await step.run(state);
      const cost = out.costCredits ?? step.costCredits;
      spent += cost;
      log.push({ ...out, source: step.source, costCredits: cost, ms: now() - t });
    } catch (e) {
      // A paid step that failed may still have been charged; count the stated cost to stay on the safe side.
      spent += step.costCredits;
      log.push({
        source: step.source,
        ok: false,
        fields: [],
        confidence: null,
        costCredits: step.costCredits,
        ms: now() - t,
        error: e instanceof Error ? e.message.slice(0, 300) : "Unknown error",
      });
    }
  }
  return { state, log, costCredits: spent };
}

// ---------- one person's work email ----------

export type EmailFinding = {
  address: string;
  /** contacts.email_status words. */
  status: "valid" | "risky" | "invalid" | "unverified";
  source: "website" | "pattern" | "reacher" | "hunter" | "bettercontact" | EmailProvider;
  confidence: number;
  pattern?: PatternId;
  checks?: EmailCheck["checks"];
  catchAll?: boolean | null;
};

/** The pay-per-use finders after Hunter (1.1.02), in waterfall order. */
export type EmailProvider = "tomba" | "snov" | "pdl";

/**
 * One finder after Hunter: its name for the log, a finder and (optionally) a verifier.
 * Each returns null when its monthly cap has no room or it refused (no answer, no charge).
 */
export type EmailProviderStep = {
  source: EmailProvider;
  name: string;
  find: (input: { domain: string; first: string; last: string | null; fullName: string; companyName: string | null }) => Promise<EmailFinding | null>;
  verify?: (email: string) => Promise<EmailFinding | null>;
};

export type PersonEmailInput = {
  name: { first: string; last: string | null };
  fullName: string;
  /** The email the company's site shows next to this person, if any. */
  websiteEmail: string | null;
  linkedin: string | null;
  companyName: string | null;
  domain: string | null;
};

export type PersonEmailDeps = {
  pattern: InferredPattern | null;
  resolveMx?: MxResolver;
  mxCache?: Map<string, Promise<MxRecord[] | null | false>>;
  /** Self-hosted Reacher (free); absent means the SMTP check is skipped. */
  reacher?: (email: string) => Promise<ReacherVerdict>;
  /**
   * Hunter's email finder (provider-reported), when the admin set a key and the monthly cap has room.
   * Runs after the free steps, before BetterContact, only when nothing is verified yet. Costs the
   * workspace nothing: the platform's Hunter credits pay for it.
   */
  hunter?: (input: { domain: string; first: string; last: string | null; fullName: string }) => Promise<EmailFinding | null>;
  /**
   * Hunter's verifier (provider-reported): asked about the address Reacher couldn't settle (the
   * server accepts every address, or Reacher's answer was unknown). Null when the monthly cap has no
   * room or Hunter refused; the platform's Hunter credits pay for it, not the workspace.
   */
  hunterVerify?: (email: string) => Promise<EmailFinding | null>;
  /**
   * Tomba, Snov.io and People Data Labs (provider-reported, platform credits), in order after
   * Hunter. Each runs only while nothing verified has been found: its verifier on an address
   * nobody could settle, then its finder.
   */
  providers?: EmailProviderStep[];
  /** Paid lookup; only used when allowPaid and the budget has room. */
  betterContact?: (input: BetterContactInput) => Promise<BetterContactResult>;
  allowPaid?: boolean;
  budgetCredits?: number;
  /** Credits one paid lookup costs (charged to the workspace). */
  paidCostCredits?: number;
  /** How many guessed addresses to try with Reacher. */
  maxGuesses?: number;
  /**
   * More patterns to try when the mail server answers clearly (not catch-all)
   * and refused every first guess. 0 turns this off.
   */
  maxExtraGuesses?: number;
};

/** Extra patterns tried per person by default, when the server answers clearly. */
export const EXTRA_GUESSES = 9;

type PersonState = {
  input: PersonEmailInput;
  candidates: { address: string; pattern?: PatternId; confidence: number; source: "website" | "pattern" }[];
  best: EmailFinding | null;
  rejected: string[];
  phone: string | null;
  /** Extra patterns checked after every first guess was refused. */
  extraTried: number;
  /** Addresses Reacher couldn't settle: a catch-all server or an unknown answer. */
  inconclusive: Set<string>;
};

/** The better of two findings: higher status, then higher confidence. */
export const betterFinding = (a: EmailFinding | null, b: EmailFinding): EmailFinding => better(a, b);

const better = (a: EmailFinding | null, b: EmailFinding): EmailFinding => {
  if (!a) return b;
  const rank = { valid: 3, risky: 2, unverified: 1, invalid: 0 };
  return rank[b.status] > rank[a.status] || (rank[b.status] === rank[a.status] && b.confidence > a.confidence) ? b : a;
};

/**
 * Finds the best work email for one person, cheapest first:
 * 1. website: the email the company shows next to them (free);
 * 2. pattern: addresses built from the company's inferred pattern (free);
 * 3. checks: syntax, throwaway domain, role address, MX (free);
 * 4. reacher: SMTP check on a self-hosted Reacher, trying up to 3 guesses (free);
 *    hunter_verify: Hunter's verifier on the address Reacher couldn't settle (catch-all or unknown);
 *    hunter: Hunter's finder when nothing is verified yet (both provider-reported, platform credits);
 *    tomba, snov, pdl (and tomba_verify, snov_verify): the same, in that order, each only while
 *    nothing is verified, within its own monthly cap;
 * 5. bettercontact: paid lookup, only if allowed, in budget and still nothing valid.
 * Stops at the first verified ("valid") address.
 */
export async function findPersonEmail(input: PersonEmailInput, deps: PersonEmailDeps) {
  const state: PersonState = { input, candidates: [], best: null, rejected: [], phone: null, extraTried: 0, inconclusive: new Set() };
  const maxGuesses = deps.maxGuesses ?? 3;
  const steps: WaterfallStep<PersonState>[] = [
    {
      source: "website",
      costCredits: 0,
      when: (s) => !!s.input.websiteEmail,
      run: async (s) => {
        s.candidates.push({ address: s.input.websiteEmail!.toLowerCase(), confidence: 0.8, source: "website" });
        return { ok: true, fields: ["email"], confidence: 0.8, note: "Shown next to them on the company's website." };
      },
    },
    {
      source: "pattern",
      costCredits: 0,
      when: (s) => !s.candidates.length && !!s.input.domain && !!s.input.name.last,
      run: async (s) => {
        const site = s.input.domain!.toLowerCase().replace(/^www\./, "");
        const mail = await mailDomainFor(site, { resolveMx: deps.resolveMx, mxCache: deps.mxCache });
        const guesses = candidateEmails(s.input.name, mail, deps.pattern, maxGuesses);
        for (const g of guesses) s.candidates.push({ ...g, source: "pattern" });
        const top = guesses[0];
        const moved = mail !== site ? ` ${site} takes no email, so addresses use ${mail}.` : "";
        return {
          ok: guesses.length > 0,
          fields: guesses.length ? ["email"] : [],
          confidence: top?.confidence ?? null,
          note:
            (deps.pattern
              ? `Built from the company's pattern ${deps.pattern.pattern} (seen in ${deps.pattern.examples.length} address${deps.pattern.examples.length === 1 ? "" : "es"}).`
              : "No pattern seen on the site; common patterns guessed.") + moved,
        };
      },
    },
    {
      source: "checks",
      costCredits: 0,
      when: (s) => s.candidates.length > 0,
      run: async (s) => {
        const kept: PersonState["candidates"] = [];
        let first: EmailCheck | null = null;
        for (const c of s.candidates) {
          const check = await checkEmail(c.address, { resolveMx: deps.resolveMx, mxCache: deps.mxCache });
          first ??= check;
          if (check.status === "invalid") {
            s.rejected.push(c.address);
            continue;
          }
          kept.push(c);
          const status = check.status === "risky" ? "risky" : "unverified";
          s.best = better(s.best, { address: c.address, status, source: c.source, confidence: c.confidence, pattern: c.pattern, checks: check.checks });
        }
        s.candidates = kept;
        return {
          ok: kept.length > 0,
          fields: kept.length ? ["email_status"] : [],
          confidence: s.best?.confidence ?? null,
          note: first ? first.reason : undefined,
        };
      },
    },
    {
      source: "reacher",
      costCredits: 0,
      when: (s) => !!deps.reacher && s.candidates.length > 0,
      run: async (s) => {
        const tried: string[] = [];
        let catchAll = false;
        let allRefused = true;
        const check = async (c: PersonState["candidates"][number]) => {
          const v = await deps.reacher!(c.address);
          tried.push(`${c.address}: ${v.reachable}`);
          if (v.catchAll) catchAll = true;
          if (v.status !== "invalid") allRefused = false;
          if (v.status !== "invalid" && v.status !== "valid" && (v.catchAll || v.status === "unknown")) s.inconclusive.add(c.address);
          return v;
        };
        for (const c of s.candidates.slice(0, maxGuesses)) {
          const v = await check(c);
          if (v.status === "invalid") {
            s.rejected.push(c.address);
            if (s.best?.address === c.address) s.best = null;
            continue;
          }
          const finding: EmailFinding = {
            address: c.address,
            status: v.status === "unknown" ? "unverified" : v.status,
            source: c.source === "website" ? "website" : "reacher",
            confidence: v.status === "valid" ? 0.95 : v.status === "risky" ? Math.max(c.confidence, 0.5) : c.confidence,
            pattern: c.pattern,
            catchAll: v.catchAll,
          };
          s.best = s.best && s.rejected.includes(s.best.address) ? finding : better(s.best, finding);
          // A catch-all server says yes to every guess, so only the first one tells us anything.
          // A server that answers clearly accepted this one: the others are very unlikely to exist too.
          if (v.status === "valid" || v.catchAll || (v.status === "risky" && v.catchAll === false)) break;
        }
        // The server refused every guess clearly (no catch-all, no unknowns): its addresses follow
        // another pattern, so try the rarer ones too, stopping at the first it accepts.
        const extra = deps.maxExtraGuesses ?? 0;
        const guessed = s.candidates.filter((c) => c.source === "pattern");
        if (extra > 0 && allRefused && !catchAll && guessed.length && s.input.name.last && (!s.best || s.best.status === "unverified" || s.rejected.includes(s.best.address))) {
          const domain = guessed[0]!.address.slice(guessed[0]!.address.lastIndexOf("@") + 1);
          const done = new Set([...s.rejected, ...s.candidates.map((c) => c.address)]);
          const more = candidateEmails(s.input.name, domain, null, PATTERNS.length).filter((g) => !done.has(g.address)).slice(0, extra);
          for (const g of more) {
            s.extraTried += 1;
            const v = await check({ ...g, source: "pattern" });
            if (v.status === "invalid") {
              s.rejected.push(g.address);
              continue;
            }
            s.best = { address: g.address, status: v.status === "unknown" ? "unverified" : v.status, source: "reacher", confidence: v.status === "valid" ? 0.95 : 0.6, pattern: g.pattern, catchAll: v.catchAll };
            break;
          }
          if (s.best && s.rejected.includes(s.best.address)) s.best = null;
        }
        return {
          ok: s.best?.status === "valid",
          fields: s.best ? ["email", "email_status"] : [],
          confidence: s.best?.confidence ?? null,
          note: (catchAll ? "The mail server accepts every address (catch-all). " : "") + tried.join("; "),
        };
      },
    },
    {
      // Reacher couldn't tell (catch-all or unknown): ask Hunter's verifier about the same address.
      source: "hunter_verify",
      costCredits: 0,
      when: (s) => !!deps.hunterVerify && !!s.best && s.best.status !== "valid" && s.inconclusive.has(s.best.address) && !s.rejected.includes(s.best.address),
      run: async (s) => {
        const address = s.best!.address;
        const v = await deps.hunterVerify!(address);
        if (!v) return { ok: false, fields: [], confidence: null, note: "Hunter couldn't check it this time (monthly credits used or Hunter refused)." };
        if (v.status === "invalid") {
          s.rejected.push(address);
          s.best = null;
          return { ok: false, fields: [], confidence: null, note: `Hunter reports ${address} as undeliverable (provider-reported).` };
        }
        const prev = s.best!;
        if (v.status === "valid" || (v.status === "risky" && prev.status === "unverified")) {
          s.best = { ...prev, status: v.status, source: "hunter", confidence: Math.max(prev.confidence, v.confidence), catchAll: v.catchAll ?? prev.catchAll ?? null };
        }
        return {
          ok: v.status === "valid",
          fields: ["email_status"],
          confidence: v.confidence,
          note: `Hunter reports ${address} as ${v.status === "risky" ? (v.catchAll ? "accept-all" : "risky") : v.status} (provider-reported).`,
        };
      },
    },
    {
      source: "hunter",
      costCredits: 0,
      when: (s) => !!deps.hunter && !!s.input.domain && s.best?.status !== "valid",
      run: async (s) => {
        const found = await deps.hunter!({ domain: s.input.domain!.toLowerCase().replace(/^www\./, ""), first: s.input.name.first, last: s.input.name.last, fullName: s.input.fullName });
        if (!found) return { ok: false, fields: [], confidence: null, note: "Hunter has no address for them (provider-reported)." };
        if (found.status === "invalid") {
          s.rejected.push(found.address);
          if (s.best?.address === found.address) s.best = null;
          return { ok: false, fields: [], confidence: null, note: `Hunter reports ${found.address} as undeliverable (provider-reported).` };
        }
        s.best = better(s.best, found);
        return { ok: found.status === "valid", fields: ["email", "email_status"], confidence: found.confidence, note: `Found by Hunter: ${found.address}, ${found.status} (provider-reported).` };
      },
    },
    ...(deps.providers ?? []).flatMap((p): WaterfallStep<PersonState>[] => [
      ...(p.verify
        ? [
            {
              source: `${p.source}_verify`,
              costCredits: 0,
              when: (s: PersonState) => !!s.best && s.best.status !== "valid" && s.best.status !== "invalid" && s.inconclusive.has(s.best.address) && !s.rejected.includes(s.best.address),
              run: async (s: PersonState) => {
                const address = s.best!.address;
                const v = await p.verify!(address);
                if (!v) return { ok: false, fields: [], confidence: null, note: `${p.name} couldn't check it this time (monthly credits used or it refused).` };
                if (v.status === "invalid") {
                  s.rejected.push(address);
                  s.best = null;
                  return { ok: false, fields: [], confidence: null, note: `${p.name} reports ${address} as undeliverable (provider-reported).` };
                }
                if (v.status === "valid") s.best = { ...s.best!, status: "valid", source: p.source, confidence: Math.max(s.best!.confidence, v.confidence) };
                return { ok: v.status === "valid", fields: v.status === "valid" ? ["email_status"] : [], confidence: v.confidence, note: `${p.name} reports ${address} as ${v.status === "risky" ? (v.catchAll ? "accept-all" : "risky") : v.status} (provider-reported).` };
              },
            },
          ]
        : []),
      {
        source: p.source,
        costCredits: 0,
        when: (s: PersonState) => !!s.input.domain && s.best?.status !== "valid",
        run: async (s: PersonState) => {
          const found = await p.find({ domain: s.input.domain!.toLowerCase().replace(/^www\./, ""), first: s.input.name.first, last: s.input.name.last, fullName: s.input.fullName, companyName: s.input.companyName });
          if (!found) return { ok: false, fields: [], confidence: null, note: `${p.name} has no address for them (provider-reported).` };
          if (found.status === "invalid" || s.rejected.includes(found.address)) {
            if (!s.rejected.includes(found.address)) s.rejected.push(found.address);
            if (s.best?.address === found.address) s.best = null;
            return { ok: false, fields: [], confidence: null, note: `${p.name} reports ${found.address} as undeliverable (provider-reported).` };
          }
          s.best = better(s.best, found);
          return { ok: found.status === "valid", fields: ["email", "email_status"], confidence: found.confidence, note: `Found by ${p.name}: ${found.address}, ${found.status} (provider-reported).` };
        },
      },
    ]),
    {
      source: "bettercontact",
      costCredits: deps.paidCostCredits ?? 1,
      when: (s) =>
        !!deps.betterContact && !!deps.allowPaid && !!s.input.name.last && (!!s.input.domain || !!s.input.companyName) && s.best?.status !== "valid",
      run: async (s) => {
        const r = await deps.betterContact!({
          firstName: s.input.name.first,
          lastName: s.input.name.last!,
          companyName: s.input.companyName,
          companyDomain: s.input.domain,
          linkedinUrl: s.input.linkedin,
        });
        if (r.phone) s.phone = r.phone;
        if (r.email && r.emailStatus && r.emailStatus !== "invalid") {
          s.best = better(s.best, { address: r.email, status: r.emailStatus, source: "bettercontact", confidence: r.emailStatus === "valid" ? 0.9 : 0.6 });
        }
        // Only charge when it found something: BetterContact bills only valid data it returns
        // (checked 2026-11-29 against https://doc.bettercontact.rocks/api-reference/credits.md).
        const charged = r.found ? (deps.paidCostCredits ?? 1) : 0;
        return {
          ok: r.found,
          fields: [...(r.email ? ["email", "email_status"] : []), ...(r.phone ? ["phone"] : [])],
          confidence: r.emailStatus === "valid" ? 0.9 : r.email ? 0.6 : null,
          costCredits: charged,
          note: r.found ? `Found via ${r.provider ?? "BetterContact"}.` : "Nothing found.",
        };
      },
    },
  ];
  const out = await runWaterfall(state, steps, {
    done: (s) => s.best?.status === "valid",
    budgetCredits: deps.allowPaid ? (deps.budgetCredits ?? 0) : 0,
  });
  return { email: state.best, phone: state.phone, rejected: state.rejected, log: out.log, costCredits: out.costCredits, extraTried: state.extraTried };
}
