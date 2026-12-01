// Ads tasks (slice 8). Nothing here decides whether to spend: the ads
// migration only lets a campaign be approved or live with a matching owner
// approval, and these tasks re-check that before every platform call.
//
//   ads_launch  (every 5 minutes, and queued when an owner approves or
//               someone asks to resume) claims each campaign in the database
//               (ads_claim_launch) before any platform call, creates it on
//               Meta or Google paused, records the platform ids at once, then
//               enables it and records it live. A campaign with platform ids
//               already recorded is never created again: a complete, unchanged
//               one is switched on, anything else is paused and put on hold
//               for an owner (as is a claim left by a run that died).
//   ads_sync    (hourly) records each account's daily spend in its own
//               currency (ad_account_daily_spend) and whether the sync worked,
//               pulls daily insights into daily_facts (only whole, one-currency
//               totals), records lifetime spend per campaign and pushes lowered
//               or newly approved budgets to the platform.
//   ads_guard   (every 10 minutes, and queued by the pause button) pauses
//               campaigns whose spend could pass their approved cap or the
//               workspace's monthly cap, ended ones, and ones people asked to
//               pause, and notifies owners and editors. When some account's
//               spend couldn't be read, spend is unknown: new launches and
//               resumes wait, and owners and editors are told once.
//
// Dry run: without platform credentials (a connection with sealed tokens,
// CONNECTIONS_KEY, and for Google GOOGLE_ADS_DEVELOPER_TOKEN,
// GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) nothing reaches a platform.
// ads_launch then records the exact calls it would have made
// (ad_campaign_drafts.last_dry_run) and leaves the campaign approved.

import { createDecipheriv, randomUUID } from "@climbos/platform/crypto";
import {
  AdsApiError,
  GoogleAdsClient,
  MetaAdsClient,
  campaignDaysToFacts,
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
import { redactString } from "../log";
import { stopping, type JobContext } from "./context";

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
  launch_token: string | null;
  /** ad_campaign_hash() now: platform objects made for another hash are never reused. */
  plan_hash: string;
} & { account: AccountRow };

const CAMPAIGN_SELECT = `
  select d.*, public.ad_campaign_hash(d) as plan_hash, json_build_object('id', a.id, 'workspace_id', a.workspace_id, 'platform', a.platform,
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

/** An error for storing on the campaign (people see it): tokens taken out first. */
const errorText = (e: unknown) => redactString(e instanceof Error ? e.message : "Unknown error").slice(0, 900);

// ---------------------------------------------------------------------------
// ads_launch
// ---------------------------------------------------------------------------

/** A claim older than this belongs to a run that died (runs on the ads queue never overlap). */
export const STALE_LAUNCH_CLAIM_MINUTES = 30;

const platformLabel = (p: AccountRow["platform"]) => (p === "meta" ? "Meta" : "Google Ads");

const hasAny = (ids: Record<string, unknown> | undefined) =>
  !!ids && Object.values(ids).some((v) => (Array.isArray(v) ? v.length > 0 : v != null && v !== ""));

export function makeAdsLaunch(deps: AdsDeps) {
  return async (payload: unknown, ctx: JobContext) => {
    const only = readCampaignPayload(payload);
    await recoverStaleClaims(deps, ctx);
    const due = await deps.db.asService(async (q) =>
      (
        await q.query<CampaignRow>(
          `${CAMPAIGN_SELECT}
           where ((d.status = 'approved' and d.pause_requested_at is null) or (d.status = 'paused' and d.resume_requested_at is not null))
             and d.launch_token is null and d.launch_hold is null
             and ($1::uuid is null or d.id = $1::uuid)
           order by d.updated_at limit 20`,
          [only ?? null],
        )
      ).rows,
    );
    for (const c of due) {
      if (stopping(ctx)) break;
      const log = ctx.log.child({ campaign_id: c.id, workspace_id: c.workspace_id, platform: c.account.platform });
      try {
        await launchOne(deps, c, log);
      } catch (e) {
        log.warn("ads launch failed", { error: e });
        if (e instanceof AdsApiError && e.retryable) throw e;
      }
    }
  };
}

/** Claims left by a run that died: pause whatever it recorded and hold the campaign for a person. Never relaunched. */
async function recoverStaleClaims(deps: AdsDeps, ctx: JobContext) {
  const stale = await deps.db.asService(async (q) =>
    (
      await q.query<CampaignRow>(
        `${CAMPAIGN_SELECT}
         where d.launch_token is not null and d.launch_claimed_at < now() - make_interval(mins => $1)
         order by d.launch_claimed_at limit 20`,
        [STALE_LAUNCH_CLAIM_MINUTES],
      )
    ).rows,
  );
  for (const c of stale) {
    const log = ctx.log.child({ campaign_id: c.id, workspace_id: c.workspace_id, platform: c.account.platform });
    const label = platformLabel(c.account.platform);
    let paused = "";
    if (c.platform_campaign_id) {
      try {
        const platform = await deps.db.asService((q) => getPlatform(deps, c.account, q));
        if (isDry(platform)) throw new Error(platform.dryRun);
        await platform.pause(c.platform_campaign_id, c.platform_ids);
        paused = ` It paused campaign ${c.platform_campaign_id} on ${label}.`;
      } catch (e) {
        log.error("couldn't pause a half-launched campaign", { error: e });
        paused = ` It couldn't pause campaign ${c.platform_campaign_id} on ${label}: pause it there by hand.`;
      }
    }
    const reason =
      `climbOS stopped part-way through launching this campaign.${paused} Check the ${label} ad account for a copy it may have made, ` +
      "then clear the hold to launch it again.";
    await deps.db.asService((q) => q.query("select public.ads_hold_launch($1, $2, $3)", [c.id, c.launch_token, reason]));
    log.warn("stale launch claim; campaign held for a person to check");
  }
}

async function launchOne(deps: AdsDeps, c: CampaignRow, log: JobContext["log"]) {
  const resume = c.status === "paused";
  const now = deps.now?.() ?? new Date();
  // Re-check the approval, and that this month's spend is known, before anything reaches the platform.
  const pre = await deps.db.asService(async (q) => {
    if (!(await approvalMatches(q, c.id))) return { kind: "no_approval" as const };
    const spend = await workspaceSpend(q, c.workspace_id, now, c.currency);
    if (spend.unknown) return { kind: "spend_unknown" as const, reason: spend.unknown };
    return { kind: "ok" as const, platform: await getPlatform(deps, c.account, q) };
  });
  if (pre.kind === "no_approval") {
    log.warn("approval no longer matches; not launching");
    return;
  }
  if (pre.kind === "spend_unknown") {
    log.warn("ad spend unknown; not launching", { why: pre.reason });
    await deps.db.asService((q) => q.query("select public.ads_record_sync($1, null, null, $2)", [c.id, `Waiting to launch until this month's ad spend can be checked. ${pre.reason}`]));
    return;
  }
  const platform = pre.platform;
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

  // Only one run launches a campaign: claim it before any platform call.
  const token = randomUUID();
  const claimed = await deps.db.asService(async (q) => (await q.query<{ ok: boolean }>("select public.ads_claim_launch($1, $2) as ok", [c.id, token])).rows[0]?.ok === true);
  if (!claimed) {
    log.info("campaign is claimed by another run, on hold, or no longer waiting; skipping");
    return;
  }
  const label = platformLabel(c.account.platform);
  const release = (error: string | null) => deps.db.asService((q) => q.query("select public.ads_release_launch($1, $2, $3)", [c.id, token, error]));
  const hold = (reason: string) => deps.db.asService((q) => q.query("select public.ads_hold_launch($1, $2, $3)", [c.id, token, reason]));
  const recordIds = (platformId: string | null, ids: Record<string, unknown>) =>
    deps.db.asService((q) => q.query("select public.ads_record_ids($1, $2, $3)", [c.id, platformId, JSON.stringify(ids)]));

  let ids = c.platform_ids ?? {};
  let platformCampaignId = c.platform_campaign_id;
  if (!platformCampaignId) {
    let made: { platformCampaignId: string; ids: Record<string, unknown> };
    try {
      made = await platform.launchPaused(toPlan(c));
    } catch (e) {
      const partial = (e as { partial?: Record<string, unknown> }).partial;
      if (hasAny(partial)) {
        // Something exists on the platform now: record it, pause it, and let a person decide.
        const pid = (partial!.campaignId as string | undefined) ?? (partial!.campaign as string | undefined)?.split("/").pop() ?? null;
        await recordIds(pid, { partial, plan_hash: c.plan_hash });
        let paused = "";
        if (pid) {
          try {
            await platform.pause(pid, { ...partial });
            paused = ` It paused campaign ${pid} on ${label}.`;
          } catch (pe) {
            log.error("couldn't pause a half-made campaign", { error: pe });
            paused = ` It couldn't pause campaign ${pid} on ${label}: pause it there by hand.`;
          }
        }
        await hold(`climbOS couldn't finish creating this campaign on ${label} (${errorText(e)}).${paused} Delete the unfinished copy there, then clear the hold to launch it again.`);
        log.warn("launch failed part-way; campaign held", { error: e });
        return;
      }
      await release(errorText(e));
      throw e;
    }
    ids = { ...made.ids, partial: null, plan_hash: c.plan_hash };
    platformCampaignId = made.platformCampaignId;
    // Recorded before anything is switched on, so a crash can always find it.
    await recordIds(platformCampaignId, ids);
  } else if (!resume) {
    // Made by an earlier run. Reuse it only when it was made in full for exactly this plan.
    if (ids.partial || ids.plan_hash !== c.plan_hash) {
      let paused = "";
      try {
        await platform.pause(platformCampaignId, ids);
        paused = ` It paused campaign ${platformCampaignId} there.`;
      } catch (e) {
        log.error("couldn't pause an earlier copy", { error: e });
        paused = ` It couldn't pause campaign ${platformCampaignId} there: pause it by hand.`;
      }
      await hold(
        `climbOS had already started this campaign on ${label} but it wasn't finished or the campaign changed since.${paused} ` +
          "Check the ad account and delete the old copy, then clear the hold to launch it again.",
      );
      log.warn("earlier platform copy can't be reused; campaign held", { platform_campaign_id: platformCampaignId });
      return;
    }
  }

  // Check again right before switching on (the owner may have changed something meanwhile).
  const stillOk = await deps.db.asService(async (q) => (await q.query<{ ok: boolean }>("select public.ads_launch_still_ok($1, $2) as ok", [c.id, token])).rows[0]?.ok === true);
  if (!stillOk) {
    await release(null);
    log.warn("approval changed during launch; left paused on the platform");
    return;
  }
  try {
    await platform.enable(ids);
  } catch (e) {
    // Part of it may be on: switch it back off, and try again on a later run (it is reused, not made again).
    try {
      await platform.pause(platformCampaignId!, ids);
    } catch (pe) {
      log.error("couldn't pause after a failed enable", { error: pe });
      await hold(`climbOS couldn't switch this campaign on (${errorText(e)}) and then couldn't pause it on ${label}. Pause campaign ${platformCampaignId} there by hand.`);
      throw e;
    }
    await release(errorText(e));
    throw e;
  }
  try {
    await deps.db.asService((q) => q.query("select public.ads_record_launch($1, $2, $3, $4)", [c.id, platformCampaignId, JSON.stringify(ids), n(c.daily_budget_minor)]));
    log.info(resume ? "ads campaign resumed" : "ads campaign live", { platform_campaign_id: platformCampaignId });
  } catch (e) {
    // The database refused (approval, cap or end date): switch it straight back off.
    log.error("database refused live; pausing on the platform", { error: e });
    try {
      await platform.pause(platformCampaignId!, ids);
    } finally {
      await release(errorText(e));
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// This month's spend
// ---------------------------------------------------------------------------

/** Spend synced longer ago than this is too old to trust (ads_sync runs hourly). */
export const SPEND_STALE_HOURS = 3;

export type WorkspaceSpend = {
  /** This month's spend per currency, in minor units, summed over every account. */
  byCurrency: Map<string, number>;
  /** Why the total can't be trusted, or null when every account synced. */
  unknown: string | null;
};

/** This month's ad spend for a workspace, per currency, and whether it is complete. */
export async function workspaceSpend(q: Queryable, ws: string, now: Date, capCurrency?: string): Promise<WorkspaceSpend> {
  const accounts = (
    await q.query<{ name: string; currency: string; spend_synced_at: Date | string | null; spend_sync_error: string | null; since: Date | string | null }>(
      `select a.name, a.currency, a.spend_synced_at, a.spend_sync_error, min(coalesce(d.launched_at, d.updated_at)) as since
       from public.ad_accounts a join public.ad_campaign_drafts d on d.ad_account_id = a.id
       where a.workspace_id = $1 and d.platform_campaign_id is not null
         and (d.status in ('live', 'paused') or d.ended_at > $2::timestamptz - interval '3 days')
       group by a.id, a.name, a.currency, a.spend_synced_at, a.spend_sync_error`,
      [ws, now.toISOString()],
    )
  ).rows;
  const problems: string[] = [];
  const stale = now.getTime() - SPEND_STALE_HOURS * 3_600_000;
  for (const a of accounts) {
    const synced = a.spend_synced_at ? date(a.spend_synced_at).getTime() : null;
    if (a.spend_sync_error) problems.push(`${a.name}: ${a.spend_sync_error}`);
    else if (synced === null && a.since && date(a.since).getTime() < now.getTime() - 2 * 3_600_000) problems.push(`${a.name} hasn't synced its spend yet.`);
    else if (synced !== null && synced < stale) problems.push(`${a.name} last synced its spend over ${SPEND_STALE_HOURS} hours ago.`);
  }
  const rows = (
    await q.query<{ currency: string; total: string | number }>(
      `select currency, coalesce(sum(spend_minor), 0) as total from public.ad_account_daily_spend
       where workspace_id = $1 and date >= date_trunc('month', $2::timestamptz)::date
       group by currency`,
      [ws, now.toISOString()],
    )
  ).rows;
  const byCurrency = new Map(rows.map((r) => [r.currency, n(r.total)]));
  if (capCurrency) {
    for (const [cur, minor] of byCurrency) {
      if (cur !== capCurrency && minor > 0) problems.push(`Spend in ${cur} can't be added to a monthly cap in ${capCurrency}.`);
    }
  }
  return { byCurrency, unknown: problems.length ? problems.join(" ").slice(0, 900) : null };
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
    // A bucket is written only when every account in it synced and they share one currency:
    // never a partial or mixed-currency total.
    const facts = new Map<string, { ws: string; source: string; currency: string; days: CampaignDay[]; incomplete: string | null }>();
    const markAccount = (account: AccountRow, error: string | null) =>
      deps.db.asService((q) =>
        q.query(
          error
            ? "update public.ad_accounts set spend_sync_error = left($2, 1000) where id = $1"
            : "update public.ad_accounts set spend_synced_at = now(), spend_sync_error = null where id = $1",
          error ? [account.id, error] : [account.id],
        ),
      );
    for (const list of byAccount.values()) {
      if (stopping(ctx)) break;
      const account = list[0]!.account;
      const log = ctx.log.child({ workspace_id: account.workspace_id, ad_account_id: account.id, platform: account.platform });
      const key = `${account.workspace_id}:${account.platform}`;
      const bucket = facts.get(key) ?? { ws: account.workspace_id, source: `${account.platform}_ads`, currency: account.currency, days: [], incomplete: null };
      facts.set(key, bucket);
      try {
        const platform = await deps.db.asService((q) => getPlatform(deps, account, q));
        if (isDry(platform)) {
          log.debug("ads sync skipped", { reason: platform.dryRun });
          bucket.incomplete ??= "an account couldn't be read";
          await markAccount(account, `Couldn't read spend: ${platform.dryRun}`);
          continue;
        }
        const until = ymd(now);
        const since = ymd(new Date(now.getTime() - 6 * 86_400_000));
        // Recent days for every campaign in the account (real total ad spend)...
        const recent = await platform.insights({ since, until });
        // ...and lifetime for the campaigns climbOS manages (for the caps).
        const earliest = list.reduce((m, c) => Math.min(m, date(c.launched_at ?? c.start_at).getTime()), now.getTime());
        const lifetime = await platform.insights({ since: ymd(new Date(earliest)), until, campaignIds: list.map((c) => c.platform_campaign_id!) });
        const spent = spendByCampaign(lifetime);

        // The account's own daily spend, in its currency; days with no rows spent nothing.
        const perDay = new Map<string, number>();
        for (let t = new Date(`${since}T00:00:00Z`).getTime(); t <= new Date(`${until}T00:00:00Z`).getTime(); t += 86_400_000) perDay.set(ymd(new Date(t)), 0);
        for (const d of recent) perDay.set(d.date, (perDay.get(d.date) ?? 0) + Math.max(0, Math.round(d.spendMinor)));
        await deps.db.asService(async (q) => {
          await q.query(
            `insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor, synced_at)
             select $1, $2, (f ->> 'date')::date, $3, (f ->> 'minor')::bigint, now() from jsonb_array_elements($4::jsonb) f
             on conflict (ad_account_id, date) do update set spend_minor = excluded.spend_minor, currency = excluded.currency, synced_at = now()`,
            [account.id, account.workspace_id, account.currency, JSON.stringify([...perDay].map(([d, minor]) => ({ date: d, minor })))],
          );
          await q.query("update public.ad_accounts set spend_synced_at = now(), spend_sync_error = null where id = $1", [account.id]);
        });

        if (bucket.currency === account.currency) bucket.days.push(...recent);
        else {
          bucket.incomplete ??= "accounts bill in different currencies";
          log.warn("ad accounts on one platform bill in different currencies; not writing a combined total");
        }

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
        bucket.incomplete ??= "an account failed to sync";
        await markAccount(account, `Sync failed: ${errorText(e)}`).catch(() => undefined);
        await deps.db.asService(async (q) => {
          for (const c of list) await q.query("select public.ads_record_sync($1, null, null, $2)", [c.id, `Sync failed: ${errorText(e)}`]);
        });
      }
    }

    for (const b of facts.values()) {
      if (b.incomplete) {
        ctx.log.warn("ads facts not written: the total would be incomplete", { workspace_id: b.ws, source: b.source, why: b.incomplete });
        continue;
      }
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
      // This month's spend across every ad account, per currency, and whether every account synced.
      const spend = new Map<string, WorkspaceSpend>();
      for (const w of ws) spend.set(w, await workspaceSpend(q, w, now, caps.find((c) => c.workspace_id === w)?.currency));
      return { campaigns, caps, spend };
    });

    const actions: { c: CampaignRow; a: GuardAction }[] = [];
    for (const ws of new Set(campaigns.map((c) => c.workspace_id))) {
      const list = campaigns.filter((c) => c.workspace_id === ws);
      const cap = caps.find((c) => c.workspace_id === ws);
      const monthlyCap = cap ? { minor: n(cap.monthly_cap_minor), currency: cap.currency } : null;
      const known = spend.get(ws);
      const monthSpentMinor = monthlyCap ? (known?.byCurrency.get(monthlyCap.currency) ?? 0) : 0;
      // Unknown spend: new launches wait (ads_launch checks too) and people are told once.
      await deps.db.asService((q) => q.query("select public.ads_record_spend_status($1, $2)", [ws, known?.unknown ?? null]));
      if (known?.unknown) ctx.log.warn("ad spend unknown", { workspace_id: ws, why: known.unknown });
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
