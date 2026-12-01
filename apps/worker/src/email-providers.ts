// The worker's side of Tomba, Snov.io and People Data Labs (1.1.02; adapters in
// packages/leads/src/intel-sources/email-providers.ts): their keys (admin slots,
// else the environment), switches and monthly credit caps, and the waterfall
// steps that check the cap before each call and record what the provider charged.
// A provider that refuses (bad key, no credits, rate limited) is left alone for
// the rest of the run. Keys are never logged.

import type { CompanyFacts, EmailFinding, EmailProviderStep } from "@climbos/leads";
import {
  SourceError,
  capFits,
  parseSnovKey,
  parseTombaKey,
  pdlClient,
  pdlCompanyFacts,
  pdlFindEmail,
  snovClient,
  snovFindEmail,
  snovToken,
  snovVerifyEmail,
  tombaClient,
  tombaFindEmail,
  tombaVerifyEmail,
  type SourceClient,
} from "@climbos/leads/intel-sources";
import type { Database, Queryable } from "./db";
import { addProviderSpend, providerSpend, settingOn, type PaidProvider } from "./intel-sources";
import { numberSetting, platformSecret } from "./platform-keys";

export type EmailProviderKeys = {
  tomba: { key: string; secret: string } | null;
  snov: { clientId: string; clientSecret: string } | null;
  pdl: string | null;
  caps: { tomba: number; snov: number; pdl: number };
};

/** Default monthly caps in credits (Admin › Data sources changes them). */
export const PROVIDER_CAP_DEFAULT = { tomba: 25, snov: 50, pdl: 100 } as const;

/** Each provider's key when its switch is on (admin slot first, then TOMBA_KEY/TOMBA_SECRET, SNOV_CLIENT_ID/SNOV_CLIENT_SECRET, PDL_API_KEY). */
export async function loadEmailProviders(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<EmailProviderKeys> {
  const envPair = (a: string, b: string) => (env[a]?.trim() && env[b]?.trim() ? `${env[a]!.trim()}:${env[b]!.trim()}` : null);
  const [tombaOn, snovOn, pdlOn] = await Promise.all([settingOn(q, "source_tomba"), settingOn(q, "source_snov"), settingOn(q, "source_pdl")]);
  return {
    tomba: tombaOn ? parseTombaKey((await platformSecret(q, "tomba", env)) ?? envPair("TOMBA_KEY", "TOMBA_SECRET")) : null,
    snov: snovOn ? parseSnovKey((await platformSecret(q, "snov", env)) ?? envPair("SNOV_CLIENT_ID", "SNOV_CLIENT_SECRET")) : null,
    pdl: pdlOn ? ((await platformSecret(q, "pdl", env)) ?? (env.PDL_API_KEY?.trim() || null)) : null,
    caps: {
      tomba: await numberSetting(q, "tomba_monthly_cap_credits", PROVIDER_CAP_DEFAULT.tomba),
      snov: await numberSetting(q, "snov_monthly_cap_credits", PROVIDER_CAP_DEFAULT.snov),
      pdl: await numberSetting(q, "pdl_monthly_cap_credits", PROVIDER_CAP_DEFAULT.pdl),
    },
  };
}

/** A provider call within its monthly cap: checks the month's spend first, records the charge, stops after a refusal. */
export function cappedProvider(db: Database, provider: PaidProvider, cap: number) {
  let refused = false;
  return async <T extends { credits: number }>(credits: number, run: () => Promise<T>): Promise<T | null> => {
    if (refused) return null;
    const spent = await db.asService((q) => providerSpend(q, provider));
    if (!capFits(spent.credits, cap, credits)) return null;
    try {
      const r = await run();
      await db.asService((q) => addProviderSpend(q, provider, { requests: 1, credits: r.credits }));
      return r;
    } catch (e) {
      if (e instanceof SourceError && e.refused) refused = true;
      return null;
    }
  };
}

// One client per provider for the process, so the request spacing holds across companies.
const clients: Partial<Record<"tomba" | "snov" | "pdl", SourceClient>> = {};
let snovAuth: { creds: string; token: () => Promise<string> } | null = null;

/** The waterfall steps after Hunter, in order: Tomba, Snov.io, People Data Labs (only those with a key). */
export function emailProviderSteps(db: Database, keys: EmailProviderKeys, given: Partial<Record<"tomba" | "snov" | "pdl", SourceClient>> = {}): EmailProviderStep[] {
  const steps: EmailProviderStep[] = [];
  const pick = (f: EmailFinding | null | undefined) => f ?? null;
  if (keys.tomba) {
    const client = given.tomba ?? (clients.tomba ??= tombaClient());
    const call = cappedProvider(db, "tomba", keys.caps.tomba);
    const key = keys.tomba;
    steps.push({
      source: "tomba",
      name: "Tomba",
      find: async (input) => pick((await call(1, () => tombaFindEmail(input, { key, client })))?.finding),
      verify: async (email) => pick((await call(1, () => tombaVerifyEmail(email, { key, client })))?.finding),
    });
  }
  if (keys.snov) {
    const client = given.snov ?? (clients.snov ??= snovClient());
    const id = `${keys.snov.clientId}`;
    if (!snovAuth || snovAuth.creds !== id || given.snov) snovAuth = { creds: id, token: snovToken(keys.snov, client) };
    const token = snovAuth.token;
    const call = cappedProvider(db, "snov", keys.caps.snov);
    steps.push({
      source: "snov",
      name: "Snov.io",
      find: async (input) => pick((await call(1, () => snovFindEmail(input, { token, client })))?.finding),
      verify: async (email) => pick((await call(1, () => snovVerifyEmail(email, { token, client })))?.finding),
    });
  }
  if (keys.pdl) {
    const client = given.pdl ?? (clients.pdl ??= pdlClient());
    const call = cappedProvider(db, "pdl", keys.caps.pdl);
    const key = keys.pdl;
    steps.push({ source: "pdl", name: "People Data Labs", find: async (input) => pick((await call(1, () => pdlFindEmail(input, { key, client })))?.finding) });
  }
  return steps;
}

/** People Data Labs' company facts within the same cap (provider-reported; lowest priority). */
export function pdlFacts(db: Database, keys: EmailProviderKeys, given?: SourceClient): ((website: string, at: string) => Promise<CompanyFacts | null>) | null {
  if (!keys.pdl) return null;
  const client = given ?? (clients.pdl ??= pdlClient());
  const call = cappedProvider(db, "pdl", keys.caps.pdl);
  const key = keys.pdl;
  return async (website, at) => (await call(1, async () => (await pdlCompanyFacts(website, { key, client, at })) ?? { facts: null, credits: 0 }))?.facts ?? null;
}
