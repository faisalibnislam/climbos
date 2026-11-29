// Ads tasks (slice 8). Nothing here decides whether to spend: the ads
// migration only lets a campaign be approved or live with a matching owner
// approval, and these tasks re-check that before every platform call.
//
//   ads_launch  (every 5 minutes, and queued when an owner approves or
//               someone asks to resume) creates approved campaigns on Meta or
//               Google, paused first, then enables them and records them live.
//   ads_sync    (hourly) pulls daily insights into daily_facts, records
//               lifetime spend per campaign and pushes lowered or newly
//               approved budgets to the platform.
//   ads_guard   (every 10 minutes, and queued by the pause button) pauses
//               campaigns whose spend could pass their approved cap or the
//               workspace's monthly cap, ended ones, and ones people asked to
//               pause, and notifies owners and editors.
//
// Dry run: without platform credentials (a connection with sealed tokens,
// CONNECTIONS_KEY, and for Google GOOGLE_ADS_DEVELOPER_TOKEN,
// GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) nothing reaches a platform.
// ads_launch then records the exact calls it would have made
// (ad_campaign_drafts.last_dry_run) and leaves the campaign approved.

import { createDecipheriv } from "node:crypto";
import {
  AdsApiError,
  GoogleAdsClient,
  MetaAdsClient,
  campaignDaysToFacts,
  majorToMinor,
  metaAppSecretProof,
  planGuard,
  recordingFetch,
  refreshGoogleAccessToken,
  spendByCampaign,
  type CampaignDay,
  type CampaignPlan,
  type Creative,
  type FetchLike,
  type GuardAction,
  type GuardCampaign,
  type Audience,
  type Objective,
} from "@climbos/ads";
import type { Database, Queryable } from "../db";
import { isUuid } from "../db";
import type { JobContext } from "./context";

// ---------------------------------------------------------------------------
// Settings and credentials
// ---------------------------------------------------------------------------

export type AdsEnv = {
  /** Same key the web app seals connection tokens with (32 bytes, base64). */
  connectionsKey?: string;
  googleDeveloperToken?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  /** Lets Meta calls carry appsecret_proof (needed when the app requires it). */
  metaAppSecret?: string;
};

export function readAdsEnv(env: NodeJS.ProcessEnv = process.env): AdsEnv {
  const v = (k: string) => env[k]?.trim() || undefined;
  return {
    connectionsKey: v("CONNECTIONS_KEY"),
    googleDeveloperToken: v("GOOGLE_ADS_DEVELOPER_TOKEN"),
    googleClientId: v("GOOGLE_CLIENT_ID"),
    googleClientSecret: v("GOOGLE_CLIENT_SECRET"),
    metaAppSecret: v("META_APP_SECRET"),
  };
}

/** Opens a token sealed by apps/web/src/lib/secrets.ts (AES-256-GCM, "v1.iv.tag.body"). */
export function unseal(sealed: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("CONNECTIONS_KEY must be 32 bytes, base64-encoded.");
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("Unrecognised secret format.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}

/** What a connection's sealed secret holds for an ad platform. */
type AdTokens = { access_token?: string; refresh_token?: string; expires_at?: string | null };

export type AccountRow = {
  id: string;
  workspace_id: string;
  platform: "meta" | "google";
  external_account_id: string;
  currency: string;
  settings: Record<string, unknown>;
  connection_id: string | null;
};

/** Everything a task needs to talk to one ad account; null means dry run, with the reason. */
export type Platform = {
  launchPaused(plan: CampaignPlan): Promise<{ platformCampaignId: string; ids: Record<string, unknown> }>;
  enable(ids: Record<string, unknown>): Promise<void>;
  pause(platformCampaignId: string, ids: Record<string, unknown>): Promise<void>;
  setBudget(ids: Record<string, unknown>, dailyBudgetMinor: number): Promise<void>;
  insights(p: { since: string; until: string; campaignIds?: string[] }): Promise<CampaignDay[]>;
};

/** Builds the platform adapter for an account from its (unsealed) access token. */
export function platformFor(account: AccountRow, accessToken: string, fetch: FetchLike, env: AdsEnv, metaProof?: string): Platform {
  const s = account.settings ?? {};
  const str = (k: string) => (typeof s[k] === "string" && s[k] ? (s[k] as string) : undefined);
  if (account.platform === "meta") {
    const client = new MetaAdsClient({ accessToken, adAccountId: account.external_account_id, fetch, appSecretProof: metaProof });
    return {
      async launchPaused(plan) {
        const pageId = str("page_id");
        if (!pageId) throw new AdsApiError("Add the Facebook Page id to this ad account first.", "meta", 400);
        const ids = await client.launchPaused(plan, { pageId, pixelId: str("pixel_id"), instagramUserId: str("instagram_user_id") });
        return { platformCampaignId: ids.campaignId!, ids: { ...ids } };
      },
      enable: (ids) => client.enable({ campaignId: ids.campaignId as string, adSetId: ids.adSetId as string, creativeIds: [], adIds: (ids.adIds as string[]) ?? [] }),
      pause: (campaignId) => client.pause(campaignId),
      setBudget: (ids, minor) => client.setAdSetDailyBudget(String(ids.adSetId), minor),
      insights: (p) => client.insights({ ...p, currency: account.currency }),
    };
  }
  const client = new GoogleAdsClient({
    customerId: account.external_account_id,
    loginCustomerId: str("login_customer_id"),
    developerToken: env.googleDeveloperToken ?? "",
    accessToken,
    fetch,
  });
  return {
    async launchPaused(plan) {
      const ids = await client.launchPaused(plan);
      return { platformCampaignId: ids.campaignId!, ids: { ...ids } };
    },
    enable: (ids) => client.enable({ campaign: ids.campaign as string, ads: [] }),
    pause: (_id, ids) => client.pause(String(ids.campaign)),
    setBudget: (ids, minor) => client.setBudget(String(ids.budget), minor, account.currency),
    insights: (p) => client.insights({ ...p, currency: account.currency }),
  };
}

export type AdsDeps = {
  db: Database;
  fetch?: FetchLike;
  env?: AdsEnv;
  now?: () => Date;
  /** Tests replace the platform; by default it is built from the account's connection. */
  platform?: (account: AccountRow, q: Queryable) => Promise<Platform | { dryRun: string }>;
};

const realFetch: FetchLike = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

/** The live platform for an account, or why this is a dry run. Never logs or returns tokens. */
export async function resolvePlatform(account: AccountRow, q: Queryable, fetchImpl: FetchLike, env: AdsEnv): Promise<Platform | { dryRun: string }> {
  if (!account.connection_id) return { dryRun: "No connected ad account (only details typed in)." };
  if (!env.connectionsKey) return { dryRun: "CONNECTIONS_KEY isn't set on the worker." };
  if (account.platform === "google" && !env.googleDeveloperToken) return { dryRun: "GOOGLE_ADS_DEVELOPER_TOKEN isn't set." };
  const { rows } = await q.query<{ secret_ciphertext: string | null; status: string }>(
    "select secret_ciphertext, status from public.connections where id = $1 and workspace_id = $2",
    [account.connection_id, account.workspace_id],
  );
  const c = rows[0];
  if (!c?.secret_ciphertext || c.status === "revoked") return { dryRun: "The ad connection has no tokens." };
  let tokens: AdTokens;
  try {
    tokens = JSON.parse(unseal(c.secret_ciphertext, env.connectionsKey)) as AdTokens;
  } catch {
    return { dryRun: "The ad connection's tokens couldn't be opened." };
  }
  let accessToken = tokens.access_token;
  if (account.platform === "google") {
    if (!tokens.refresh_token || !env.googleClientId || !env.googleClientSecret) return { dryRun: "Google sign-in for ads isn't fully set up." };
    accessToken = (await refreshGoogleAccessToken({ fetch: fetchImpl, clientId: env.googleClientId, clientSecret: env.googleClientSecret, refreshToken: tokens.refresh_token })).accessToken;
  }
  if (!accessToken) return { dryRun: "The ad connection has no access token." };
  if (account.platform === "meta") {
    if (tokens.expires_at && Date.parse(tokens.expires_at) <= Date.now()) return { dryRun: "The Meta sign-in has expired. Connect Meta again." };
    const proof = env.metaAppSecret ? await metaAppSecretProof(accessToken, env.metaAppSecret) : undefined;
    return platformFor(account, accessToken, fetchImpl, env, proof);
  }
  return platformFor(account, accessToken, fetchImpl, env);
}

function getPlatform(deps: AdsDeps, account: AccountRow, q: Queryable) {
  return deps.platform ? deps.platform(account, q) : resolvePlatform(account, q, deps.fetch ?? realFetch, deps.env ?? readAdsEnv());
}

const isDry = (p: Platform | { dryRun: string }): p is { dryRun: string } => "dryRun" in p;

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

type CampaignRow = {
  id: string;
  workspace_id: string;
  ad_account_id: string;
  name: string;
  objective: Objective;
  audience: Audience;
  creatives: Creative[];
  landing_url: string | null;
  url_tags: string | null;
  currency: string;
  daily_budget_minor: string | number;
  lifetime_cap_minor: string | number;
  start_at: Date | string;
  end_at: Date | string;
  status: string;
  platform_campaign_id: string | null;
  platform_ids: Record<string, unknown>;
  platform_budget_minor: string | number | null;
  spent_minor: string | number;
  pause_requested_at: Date | string | null;
  resume_requested_at: Date | string | null;
  launched_at: Date | string | null;
  last_dry_run: unknown;
  last_error: string | null;
} & { account: AccountRow };

const CAMPAIGN_SELECT = `
  select d.*, json_build_object('id', a.id, 'workspace_id', a.workspace_id, 'platform', a.platform,
    'external_account_id', a.external_account_id, 'currency', a.currency, 'settings', a.settings,
    'connection_id', a.connection_id) as account
  from public.ad_campaign_drafts d join public.ad_accounts a on a.id = d.ad_account_id`;

const n = (v: string | number | null | undefined) => (v == null ? 0 : Number(v));
const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export function toPlan(c: CampaignRow): CampaignPlan {
  return {
    name: c.name,
    objective: c.objective,
    audience: c.audience,
    creatives: c.creatives,
    landingUrl: c.landing_url ?? "",
    urlTags: c.url_tags ?? undefined,
    dailyBudgetMinor: n(c.daily_budget_minor),
    lifetimeCapMinor: n(c.lifetime_cap_minor),
    currency: c.currency,
    startAt: date(c.start_at),
    endAt: date(c.end_at),
  };
}

function readCampaignPayload(payload: unknown): string | undefined {
  const p = (payload ?? {}) as Record<string, unknown>;
  return isUuid(p.campaign_id) ? p.campaign_id : undefined;
}

const approvalMatches = async (q: Queryable, id: string) =>
  (await q.query<{ ok: boolean }>("select public.ad_approval_matches(d) as ok from public.ad_campaign_drafts d where d.id = $1", [id])).rows[0]?.ok === true;

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Unknown error").slice(0, 900);

// ---------------------------------------------------------------------------
// ads_launch
// ---------------------------------------------------------------------------

export function makeAdsLaunch(deps: AdsDeps) {
  return async (payload: unknown, ctx: JobContext) => {
    const only = readCampaignPayload(payload);
    const due = await deps.db.asService(async (q) =>
      (
        await q.query<CampaignRow>(
          `${CAMPAIGN_SELECT}
           where ((d.status = 'approved' and d.pause_requested_at is null) or (d.status = 'paused' and d.resume_requested_at is not null))
             and ($1::uuid is null or d.id = $1::uuid)
           order by d.updated_at limit 20`,
          [only ?? null],
        )
      ).rows,
    );
    for (const c of due) {
      const log = ctx.log.child({ campaign_id: c.id, workspace_id: c.workspace_id, platform: c.account.platform });
      try {
        await launchOne(deps, c, log);
      } catch (e) {
        log.warn("ads launch failed", { error: e });
        const partial = (e as { partial?: Record<string, unknown> }).partial;
        await deps.db.asService(async (q) => {
          const platformId = partial ? ((partial.campaignId as string | undefined) ?? null) : null;
          if (partial) await q.query("select public.ads_record_ids($1, $2, $3)", [c.id, platformId, JSON.stringify({ partial })]);
          await q.query("select public.ads_record_sync($1, null, null, $2)", [c.id, errorText(e)]);
        });
        if (e instanceof AdsApiError && e.retryable) throw e;
      }
    }
  };
}

async function launchOne(deps: AdsDeps, c: CampaignRow, log: JobContext["log"]) {
  const resume = c.status === "paused";
  // Re-check the approval before anything reaches the platform.
  const platform = await deps.db.asService(async (q) => {
    if (!(await approvalMatches(q, c.id))) return null;
    return getPlatform(deps, c.account, q);
  });
  if (!platform) {
    log.warn("approval no longer matches; not launching");
    return;
  }
  if (isDry(platform)) {
    if (!resume && c.last_dry_run) return;
    const rec = recordingFetch();
    const fake = platformFor(c.account, "dry-run", rec.fetch, { googleDeveloperToken: "dry-run" });
    let note = `Dry run: ${platform.dryRun} Nothing was sent.`;
    try {
      if (resume) await fake.enable(c.platform_ids);
      else await fake.launchPaused(toPlan(c)).then((r) => fake.enable(r.ids));
    } catch (e) {
      note = `Dry run stopped: ${errorText(e)}`;
    }
    await deps.db.asService((q) => q.query("select public.ads_record_dry_run($1, $2, $3)", [c.id, JSON.stringify(rec.calls), note]));
    log.info("ads launch dry run", { calls: rec.calls.length });
    return;
  }

  let ids = c.platform_ids;
  let platformCampaignId = c.platform_campaign_id;
  if (!resume || !platformCampaignId) {
    // Leftovers from an earlier failed attempt stay paused on the platform; start clean.
    const made = await platform.launchPaused(toPlan(c));
    ids = made.ids;
    platformCampaignId = made.platformCampaignId;
    await deps.db.asService((q) => q.query("select public.ads_record_ids($1, $2, $3)", [c.id, platformCampaignId, JSON.stringify({ ...ids, partial: null })]));
  }

  // Check again right before switching on (the owner may have changed something meanwhile).
  const stillOk = await deps.db.asService((q) => approvalMatches(q, c.id));
  if (!stillOk) {
    log.warn("approval changed during launch; left paused on the platform");
    return;
  }
  await platform.enable(ids);
  try {
    await deps.db.asService((q) => q.query("select public.ads_record_launch($1, $2, $3, $4)", [c.id, platformCampaignId, JSON.stringify(ids), n(c.daily_budget_minor)]));
    log.info(resume ? "ads campaign resumed" : "ads campaign live", { platform_campaign_id: platformCampaignId });
  } catch (e) {
    // The database refused (approval, cap or end date): switch it straight back off.
    log.error("database refused live; pausing on the platform", { error: e });
    await platform.pause(platformCampaignId!, ids);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// ads_sync
// ---------------------------------------------------------------------------

export function makeAdsSync(deps: AdsDeps) {
  return async (_payload: unknown, ctx: JobContext) => {
    const now = deps.now?.() ?? new Date();
    const campaigns = await deps.db.asService(async (q) =>
      (
        await q.query<CampaignRow>(
          `${CAMPAIGN_SELECT}
           where d.platform_campaign_id is not null
             and (d.status in ('live', 'paused') or d.ended_at > now() - interval '3 days')
           order by d.ad_account_id`,
        )
      ).rows,
    );
    const byAccount = new Map<string, CampaignRow[]>();
    for (const c of campaigns) byAccount.set(c.ad_account_id, [...(byAccount.get(c.ad_account_id) ?? []), c]);

    // Facts are written per workspace and platform, so two accounts on one platform add up.
    const facts = new Map<string, { ws: string; source: string; currency: string; days: CampaignDay[] }>();
    for (const list of byAccount.values()) {
      const account = list[0]!.account;
      const log = ctx.log.child({ workspace_id: account.workspace_id, ad_account_id: account.id, platform: account.platform });
      try {
        const platform = await deps.db.asService((q) => getPlatform(deps, account, q));
        if (isDry(platform)) {
          log.debug("ads sync skipped", { reason: platform.dryRun });
          continue;
        }
        const until = ymd(now);
        // Recent days for every campaign in the account (real total ad spend)...
        const recent = await platform.insights({ since: ymd(new Date(now.getTime() - 6 * 86_400_000)), until });
        // ...and lifetime for the campaigns climbOS manages (for the caps).
        const earliest = list.reduce((m, c) => Math.min(m, date(c.launched_at ?? c.start_at).getTime()), now.getTime());
        const lifetime = await platform.insights({ since: ymd(new Date(earliest)), until, campaignIds: list.map((c) => c.platform_campaign_id!) });
        const spent = spendByCampaign(lifetime);
        const key = `${account.workspace_id}:${account.platform}`;
        const bucket = facts.get(key) ?? { ws: account.workspace_id, source: `${account.platform}_ads`, currency: account.currency, days: [] };
        if (bucket.currency === account.currency) bucket.days.push(...recent);
        else log.warn("ad accounts on one platform bill in different currencies; leaving this one out of the total");
        facts.set(key, bucket);

        for (const c of list) {
          let budgetPushed: number | null = null;
          // Push a lowered or newly approved budget.
          if (c.status === "live" && n(c.platform_budget_minor) !== n(c.daily_budget_minor)) {
            await platform.setBudget(c.platform_ids, n(c.daily_budget_minor));
            budgetPushed = n(c.daily_budget_minor);
          }
          await deps.db.asService((q) => q.query("select public.ads_record_sync($1, $2, $3, null)", [c.id, spent.get(c.platform_campaign_id!) ?? n(c.spent_minor), budgetPushed]));
        }
      } catch (e) {
        log.warn("ads sync failed", { error: e });
        await deps.db.asService(async (q) => {
          for (const c of list) await q.query("select public.ads_record_sync($1, null, null, $2)", [c.id, `Sync failed: ${errorText(e)}`]);
        });
      }
    }

    for (const b of facts.values()) {
      const rows = campaignDaysToFacts(b.days, b.currency);
      if (!rows.length) continue;
      await deps.db.asService((q) =>
        q.query(
          `insert into public.daily_facts (workspace_id, date, metric, dimension, value, source)
           select $1, (f ->> 'date')::date, f ->> 'metric', f ->> 'dimension', (f ->> 'value')::numeric, $2
           from jsonb_array_elements($3::jsonb) f
           on conflict (workspace_id, metric, date, dimension, source) do update set value = excluded.value, updated_at = now()`,
          [b.ws, b.source, JSON.stringify(rows)],
        ),
      );
      ctx.log.info("ads facts synced", { workspace_id: b.ws, source: b.source, facts: rows.length });
    }
  };
}

// ---------------------------------------------------------------------------
// ads_guard
// ---------------------------------------------------------------------------

export function makeAdsGuard(deps: AdsDeps) {
  return async (_payload: unknown, ctx: JobContext) => {
    const now = deps.now?.() ?? new Date();
    const { campaigns, caps, spend } = await deps.db.asService(async (q) => {
      const campaigns = (
        await q.query<CampaignRow>(`${CAMPAIGN_SELECT} where d.status = 'live' or (d.status = 'approved' and d.pause_requested_at is not null)`)
      ).rows;
      const ws = [...new Set(campaigns.map((c) => c.workspace_id))];
      const caps = (
        await q.query<{ workspace_id: string; monthly_cap_minor: string | number; currency: string }>(
          "select workspace_id, monthly_cap_minor, currency from public.ad_spend_caps where workspace_id = any($1::uuid[])",
          [ws],
        )
      ).rows;
      // This month's spend across every ad account (major units), from the synced totals.
      const spend = (
        await q.query<{ workspace_id: string; total: string | number }>(
          `select workspace_id, coalesce(sum(value), 0) as total from public.daily_facts
           where workspace_id = any($1::uuid[]) and metric = 'ad_spend' and dimension = ''
             and source in ('meta_ads', 'google_ads') and date >= date_trunc('month', $2::timestamptz)::date
           group by workspace_id`,
          [ws, now.toISOString()],
        )
      ).rows;
      return { campaigns, caps, spend };
    });

    const actions: { c: CampaignRow; a: GuardAction }[] = [];
    for (const ws of new Set(campaigns.map((c) => c.workspace_id))) {
      const list = campaigns.filter((c) => c.workspace_id === ws);
      const cap = caps.find((c) => c.workspace_id === ws);
      const monthlyCap = cap ? { minor: n(cap.monthly_cap_minor), currency: cap.currency } : null;
      const monthSpentMinor = majorToMinor(n(spend.find((s) => s.workspace_id === ws)?.total), monthlyCap?.currency ?? "GBP");
      const requested = list.filter((c) => c.pause_requested_at);
      for (const c of requested) actions.push({ c, a: { id: c.id, reason: "campaign_cap", message: "Paused on request." } });
      const guarded: GuardCampaign[] = list
        .filter((c) => c.status === "live" && !c.pause_requested_at)
        .map((c) => ({
          id: c.id,
          platform: c.account.platform,
          lifetimeCapMinor: n(c.lifetime_cap_minor),
          dailyBudgetMinor: n(c.daily_budget_minor),
          spentMinor: n(c.spent_minor),
          currency: c.currency,
          endAt: date(c.end_at),
        }));
      for (const a of planGuard({ campaigns: guarded, monthlyCap, monthSpentMinor, now })) actions.push({ c: list.find((c) => c.id === a.id)!, a });
    }

    for (const { c, a } of actions) {
      const log = ctx.log.child({ campaign_id: c.id, workspace_id: c.workspace_id, reason: a.reason });
      const ended = a.reason === "ended";
      if (!c.platform_campaign_id) {
        await deps.db.asService((q) => q.query("select public.ads_record_pause($1, $2, $3, true)", [c.id, a.message, ended]));
        continue;
      }
      try {
        const platform = await deps.db.asService((q) => getPlatform(deps, c.account, q));
        if (isDry(platform)) {
          await deps.db.asService((q) => q.query("select public.ads_record_pause($1, $2, false, false)", [c.id, `${a.message} ${platform.dryRun}`]));
          log.error("can't pause a live campaign: no credentials", { why: platform.dryRun });
          continue;
        }
        await platform.pause(c.platform_campaign_id, c.platform_ids);
        await deps.db.asService((q) => q.query("select public.ads_record_pause($1, $2, $3, true)", [c.id, a.message, ended]));
        log.info("ads campaign paused");
      } catch (e) {
        log.error("ads pause failed", { error: e });
        await deps.db.asService((q) => q.query("select public.ads_record_pause($1, $2, false, false)", [c.id, `${a.message} Pausing failed: ${errorText(e)}`]));
      }
    }
  };
}
