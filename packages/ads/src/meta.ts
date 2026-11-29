// Meta Marketing API client (Facebook and Instagram ads), written against the
// Graph API reference for ad campaigns, ad sets, ad creatives, ads and
// insights. Nothing here decides whether to spend: callers must only launch
// campaigns an owner approved (see the ads migration).
//
// Everything is created PAUSED; enable() switches it on afterwards.

import { AdsApiError, isObject, readJson, type FetchLike } from "./http";
import { metaInsightRows, type CampaignDay } from "./insights";
import type { CampaignPlan, Objective } from "./plan";
import { API_VERSIONS, META_GRAPH_BASE } from "./versions";

export type MetaClientOptions = {
  accessToken: string;
  /** The ad account id, with or without "act_". */
  adAccountId: string;
  fetch: FetchLike;
  /** HMAC-SHA256 of the access token keyed with the app secret, if the app requires it. */
  appSecretProof?: string;
  version?: string;
};

export type MetaAccountSettings = {
  /** The Facebook Page the ads run as. Required. */
  pageId: string;
  /**
   * Instagram account id, to run on Instagram as that account.
   * checked 2026-11-29 against https://developers.facebook.com/docs/graph-api/changelog/version22.0/
   * (instagram_actor_id was replaced by instagram_user_id for all versions from 9 Sep 2025).
   */
  instagramUserId?: string;
  /** Meta pixel (dataset) id; needed for lead and sales objectives. */
  pixelId?: string;
};

export type MetaLaunchIds = {
  campaignId?: string;
  adSetId?: string;
  creativeIds: string[];
  adIds: string[];
};

type Status = "ACTIVE" | "PAUSED";

/** How a climbOS objective maps onto Meta's outcome-based (ODAX) objectives. */
export function metaObjective(objective: Objective, pixelId?: string): {
  objective: string;
  optimization_goal: string;
  promoted_object?: Record<string, string>;
} {
  switch (objective) {
    case "traffic":
      return { objective: "OUTCOME_TRAFFIC", optimization_goal: "LANDING_PAGE_VIEWS" };
    case "awareness":
      return { objective: "OUTCOME_AWARENESS", optimization_goal: "REACH" };
    case "leads":
    case "sales":
      if (!pixelId) throw new AdsApiError(`Meta ${objective} campaigns need a Meta pixel on the ad account.`, "meta", 400);
      return {
        objective: objective === "leads" ? "OUTCOME_LEADS" : "OUTCOME_SALES",
        optimization_goal: "OFFSITE_CONVERSIONS",
        promoted_object: { pixel_id: pixelId, custom_event_type: objective === "leads" ? "LEAD" : "PURCHASE" },
      };
  }
}

/**
 * Meta's smallest campaign spend_cap is 100 USD "or approximate local
 * equivalent". These are 100 USD in each currency rounded up generously, in
 * minor units; below them the cap isn't sent to Meta (climbOS's guard and the
 * database still enforce it).
 */
export const META_MIN_SPEND_CAP_MINOR: Record<string, number> = { USD: 10_000, GBP: 10_000, EUR: 10_000, CAD: 15_000, AUD: 17_000, NZD: 18_000 };

export function metaSpendCap(lifetimeCapMinor: number, currency: string): number | undefined {
  const min = META_MIN_SPEND_CAP_MINOR[currency];
  return min !== undefined && lifetimeCapMinor >= min ? lifetimeCapMinor : undefined;
}

/** Meta targeting spec for an audience. */
export function metaTargeting(plan: CampaignPlan): Record<string, unknown> {
  const a = plan.audience;
  const t: Record<string, unknown> = {
    geo_locations: { countries: a.countries },
    age_min: a.ageMin ?? 18,
    age_max: a.ageMax ?? 65,
    // Advantage+ audience off keeps the targeting as given. Since v23 a new ad
    // set with non-default age, gender or interests must set it explicitly.
    // checked 2026-11-29 against https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/targeting-expansion/advantage-audience
    targeting_automation: { advantage_audience: 0 },
  };
  if (a.genders?.length === 1) t.genders = [a.genders[0] === "male" ? 1 : 2];
  if (a.interests?.length) t.flexible_spec = [{ interests: a.interests.map((i) => ({ id: i.id, name: i.name })) }];
  return t;
}

export class MetaAdsClient {
  readonly accountPath: string;
  private readonly version: string;

  constructor(private readonly o: MetaClientOptions) {
    const id = o.adAccountId.replace(/^act_/, "");
    if (!/^\d{5,20}$/.test(id)) throw new Error("Meta ad account ids are numbers.");
    if (!o.accessToken) throw new Error("A Meta access token is required.");
    this.accountPath = `act_${id}`;
    this.version = o.version ?? API_VERSIONS.meta;
  }

  private url(path: string, query?: Record<string, string>): string {
    const q = new URLSearchParams(query);
    if (this.o.appSecretProof) q.set("appsecret_proof", this.o.appSecretProof);
    const qs = q.toString();
    return `${META_GRAPH_BASE}/${this.version}/${path}${qs ? `?${qs}` : ""}`;
  }

  private async call(method: "GET" | "POST", url: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    let body: string | undefined;
    if (params) {
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null) continue;
        form.set(k, typeof v === "string" ? v : JSON.stringify(v));
      }
      body = form.toString();
    }
    // Meta documents the token only as an access_token parameter (no
    // Authorization header), so POSTs carry it in the form body and GETs in
    // the query string. Neither URL nor body is ever logged.
    // checked 2026-11-29 against https://developers.facebook.com/docs/marketing-api/get-started/authentication
    let target = url;
    if (method === "GET") {
      const u = new URL(url);
      u.searchParams.set("access_token", this.o.accessToken);
      if (this.o.appSecretProof && !u.searchParams.has("appsecret_proof")) u.searchParams.set("appsecret_proof", this.o.appSecretProof);
      target = u.toString();
    } else {
      const form = new URLSearchParams(body);
      form.set("access_token", this.o.accessToken);
      body = form.toString();
    }
    const res = await this.o.fetch(target, {
      method,
      headers: method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {},
      body,
    });
    const data = await readJson(res);
    if (!res.ok || (isObject(data) && isObject(data.error))) {
      const e = isObject(data) && isObject(data.error) ? data.error : {};
      const code = typeof e.code === "number" ? e.code : undefined;
      // Rate limits (4, 17, 32, 613), temporary errors (1, 2) and anything Meta marks transient.
      const retryable = res.status >= 500 || e.is_transient === true || [1, 2, 4, 17, 32, 613].includes(code ?? -1);
      const raw = typeof e.error_user_msg === "string" ? e.error_user_msg : typeof e.message === "string" ? e.message : `Meta answered ${res.status}.`;
      // Meta can quote the token back ("Malformed access token EAA..."); never store or log it.
      const msg = redactMetaToken(raw, this.o.accessToken);
      throw new AdsApiError(msg.slice(0, 500), "meta", res.status, code, retryable);
    }
    return isObject(data) ? data : {};
  }

  private async create(edge: string, params: Record<string, unknown>): Promise<string> {
    const out = await this.call("POST", this.url(`${this.accountPath}/${edge}`), params);
    if (typeof out.id !== "string" || !out.id) throw new AdsApiError(`Meta didn't return an id for the new ${edge}.`, "meta", 502);
    return out.id;
  }

  createCampaign(p: { name: string; objective: string; spendCapMinor?: number; status?: Status }): Promise<string> {
    return this.create("campaigns", {
      name: p.name,
      objective: p.objective,
      status: p.status ?? "PAUSED",
      buying_type: "AUCTION",
      // Housing, employment, credit and politics need special handling climbOS doesn't offer.
      special_ad_categories: [],
      // Meta's own lifetime spending limit for the campaign, in minor units.
      // Meta refuses caps under about 100 USD, so smaller caps are left to
      // climbOS's own guard (see metaSpendCap).
      // checked 2026-11-29 against https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group
      spend_cap: p.spendCapMinor,
      // Required (true or false) since v24 when budgets sit on the ad set.
      // checked 2026-11-29 against https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version24.0
      is_adset_budget_sharing_enabled: false,
    });
  }

  createAdSet(p: {
    name: string;
    campaignId: string;
    dailyBudgetMinor: number;
    optimizationGoal: string;
    promotedObject?: Record<string, string>;
    targeting: Record<string, unknown>;
    startAt: Date;
    endAt: Date;
    status?: Status;
  }): Promise<string> {
    return this.create("adsets", {
      name: p.name,
      campaign_id: p.campaignId,
      daily_budget: String(p.dailyBudgetMinor),
      billing_event: "IMPRESSIONS",
      optimization_goal: p.optimizationGoal,
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      promoted_object: p.promotedObject,
      targeting: p.targeting,
      start_time: p.startAt.toISOString(),
      end_time: p.endAt.toISOString(),
      status: p.status ?? "PAUSED",
    });
  }

  createCreative(p: {
    name: string;
    pageId: string;
    instagramUserId?: string;
    link: string;
    message: string;
    headline: string;
    description?: string;
    imageUrl?: string;
    imageHash?: string;
    callToAction?: string;
    urlTags?: string;
  }): Promise<string> {
    const link_data: Record<string, unknown> = {
      link: p.link,
      message: p.message,
      name: p.headline,
      description: p.description,
      call_to_action: { type: p.callToAction ?? "LEARN_MORE", value: { link: p.link } },
    };
    if (p.imageHash) link_data.image_hash = p.imageHash;
    else if (p.imageUrl) link_data.picture = p.imageUrl;
    return this.create("adcreatives", {
      name: p.name,
      object_story_spec: { page_id: p.pageId, ...(p.instagramUserId ? { instagram_user_id: p.instagramUserId } : {}), link_data },
      url_tags: p.urlTags,
    });
  }

  createAd(p: { name: string; adSetId: string; creativeId: string; status?: Status }): Promise<string> {
    return this.create("ads", { name: p.name, adset_id: p.adSetId, creative: { creative_id: p.creativeId }, status: p.status ?? "PAUSED" });
  }

  /** Switches a campaign, ad set or ad on or off. */
  async setStatus(objectId: string, status: Status): Promise<void> {
    await this.call("POST", this.url(objectId), { status });
  }

  async setAdSetDailyBudget(adSetId: string, dailyBudgetMinor: number): Promise<void> {
    await this.call("POST", this.url(adSetId), { daily_budget: String(dailyBudgetMinor) });
  }

  async setCampaignSpendCap(campaignId: string, spendCapMinor: number): Promise<void> {
    await this.call("POST", this.url(campaignId), { spend_cap: String(spendCapMinor) });
  }

  /**
   * Daily campaign insights from since to until (YYYY-MM-DD, inclusive, in
   * the ad account's time zone), following paging.
   */
  async insights(p: { since: string; until: string; campaignIds?: string[]; currency: string; maxPages?: number }): Promise<CampaignDay[]> {
    const query: Record<string, string> = {
      level: "campaign",
      time_increment: "1",
      time_range: JSON.stringify({ since: p.since, until: p.until }),
      fields: "campaign_id,spend,impressions,clicks,actions,action_values",
      limit: "500",
    };
    if (p.campaignIds?.length) query.filtering = JSON.stringify([{ field: "campaign.id", operator: "IN", value: p.campaignIds }]);
    let url: string | undefined = this.url(`${this.accountPath}/insights`, query);
    const rows: unknown[] = [];
    for (let page = 0; url && page < (p.maxPages ?? 20); page++) {
      const out = await this.call("GET", url);
      if (Array.isArray(out.data)) rows.push(...out.data);
      const next: unknown = isObject(out.paging) ? out.paging.next : undefined;
      // Only follow paging links back to the Graph API.
      url = typeof next === "string" && next.startsWith(`${META_GRAPH_BASE}/`) ? next : undefined;
    }
    return metaInsightRows(rows, p.currency);
  }

  /**
   * Creates the whole campaign, paused: campaign (with Meta's own spend cap),
   * one ad set, and one creative and ad per creative. On failure the ids
   * made so far are on the thrown error's `partial`, so the caller can
   * record and pause them.
   */
  async launchPaused(plan: CampaignPlan, account: MetaAccountSettings): Promise<MetaLaunchIds> {
    const ids: MetaLaunchIds = { creativeIds: [], adIds: [] };
    try {
      const goal = metaObjective(plan.objective, account.pixelId);
      ids.campaignId = await this.createCampaign({ name: plan.name, objective: goal.objective, spendCapMinor: metaSpendCap(plan.lifetimeCapMinor, plan.currency) });
      ids.adSetId = await this.createAdSet({
        name: `${plan.name} · ad set`,
        campaignId: ids.campaignId,
        dailyBudgetMinor: plan.dailyBudgetMinor,
        optimizationGoal: goal.optimization_goal,
        promotedObject: goal.promoted_object,
        targeting: metaTargeting(plan),
        startAt: plan.startAt,
        endAt: plan.endAt,
      });
      for (const [i, c] of plan.creatives.entries()) {
        const creativeId = await this.createCreative({
          name: `${plan.name} · creative ${i + 1}`,
          pageId: account.pageId,
          instagramUserId: account.instagramUserId,
          link: plan.landingUrl,
          message: c.primaryTexts?.[0] ?? "",
          headline: c.headlines[0] ?? plan.name,
          description: c.descriptions[0],
          imageUrl: c.imageUrl,
          imageHash: c.imageHash,
          callToAction: c.callToAction,
          urlTags: plan.urlTags,
        });
        ids.creativeIds.push(creativeId);
        ids.adIds.push(await this.createAd({ name: `${plan.name} · ad ${i + 1}`, adSetId: ids.adSetId, creativeId }));
      }
      return ids;
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: ids });
    }
  }

  /** Switches on everything launchPaused made: ads, then the ad set, then the campaign. */
  async enable(ids: MetaLaunchIds): Promise<void> {
    for (const id of ids.adIds) await this.setStatus(id, "ACTIVE");
    if (ids.adSetId) await this.setStatus(ids.adSetId, "ACTIVE");
    if (ids.campaignId) await this.setStatus(ids.campaignId, "ACTIVE");
  }

  /** Pausing the campaign stops all delivery under it. */
  pause(campaignId: string): Promise<void> {
    return this.setStatus(campaignId, "PAUSED");
  }
}

/** Takes access tokens out of a Meta error message: this one, any other Meta user token, and access_token= parameters. */
export function redactMetaToken(message: string, token?: string): string {
  let out = token && token.length >= 8 ? message.split(token).join("[redacted]") : message;
  out = out.replace(/\bEAA[A-Za-z0-9]{16,}/g, "[redacted]");
  return out.replace(/(access_token=)[^&\s"']+/gi, "$1[redacted]");
}
