// Google Ads API client over REST (JSON, camelCase field names), written
// against the Google Ads API reference for CampaignBudgetService,
// CampaignService, CampaignCriterionService, AdGroupService,
// AdGroupCriterionService, AdGroupAdService and GoogleAdsService.Search.
// Nothing here decides whether to spend: callers must only launch campaigns
// an owner approved (see the ads migration).
//
// climbOS makes Search campaigns with responsive search ads. The campaign is
// created PAUSED; enable() switches it on afterwards.

import { AdsApiError, isObject, readJson, type FetchLike } from "./http";
import { googleInsightRows, type CampaignDay } from "./insights";
import { minorToMicros } from "./money";
import { COUNTRIES, type CampaignPlan } from "./plan";
import { API_VERSIONS, GOOGLE_ADS_BASE, GOOGLE_OAUTH_TOKEN_URL } from "./versions";

export type GoogleClientOptions = {
  /** The account to act on: 10 digits, dashes allowed. */
  customerId: string;
  /** The manager account the access goes through, if any. */
  loginCustomerId?: string;
  developerToken: string;
  accessToken: string;
  fetch: FetchLike;
  version?: string;
};

export type GoogleLaunchIds = {
  budget?: string;
  campaign?: string;
  /** The numeric campaign id (what reports use). */
  campaignId?: string;
  adGroup?: string;
  ads: string[];
};

const digits = (id: string) => id.replace(/-/g, "");

/**
 * Campaign start and end as "yyyy-MM-dd HH:mm:ss" in the account's time
 * zone; climbOS passes the UTC date, starting at 00:00:00 and ending at
 * 23:59:59 for whole days.
 * checked 2026-11-29 against https://developers.google.com/google-ads/api/reference/rpc/v26/Campaign
 * (start_date and end_date are gone; only start_date_time and end_date_time remain).
 */
const gStart = (d: Date) => `${d.toISOString().slice(0, 10)} 00:00:00`;
const gEnd = (d: Date) => `${d.toISOString().slice(0, 10)} 23:59:59`;

export class GoogleAdsClient {
  readonly customerId: string;
  private readonly version: string;

  constructor(private readonly o: GoogleClientOptions) {
    this.customerId = digits(o.customerId);
    if (!/^\d{10}$/.test(this.customerId)) throw new Error("Google Ads customer ids are 10 digits.");
    if (o.loginCustomerId && !/^\d{10}$/.test(digits(o.loginCustomerId))) throw new Error("The manager account id must be 10 digits.");
    if (!o.developerToken) throw new Error("A Google Ads developer token is required.");
    if (!o.accessToken) throw new Error("A Google access token is required.");
    this.version = o.version ?? API_VERSIONS.googleAds;
  }

  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.o.accessToken}`,
      "developer-token": this.o.developerToken,
      "content-type": "application/json",
    };
    if (this.o.loginCustomerId) headers["login-customer-id"] = digits(this.o.loginCustomerId);
    const res = await this.o.fetch(`${GOOGLE_ADS_BASE}/${this.version}/customers/${this.customerId}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const data = await readJson(res);
    if (!res.ok) {
      const e = isObject(data) && isObject(data.error) ? data.error : {};
      // The first GoogleAdsFailure error is usually the useful one.
      let detail: string | undefined;
      let code: string | undefined;
      if (Array.isArray(e.details)) {
        for (const d of e.details) {
          if (isObject(d) && Array.isArray(d.errors) && isObject(d.errors[0])) {
            const first = d.errors[0];
            if (typeof first.message === "string") detail = first.message;
            if (isObject(first.errorCode)) code = Object.entries(first.errorCode).map(([k, v]) => `${k}.${String(v)}`)[0];
            break;
          }
        }
      }
      const status = typeof e.status === "string" ? e.status : undefined;
      const retryable = res.status === 429 || res.status >= 500 || status === "RESOURCE_EXHAUSTED" || status === "UNAVAILABLE";
      const msg = detail ?? (typeof e.message === "string" ? e.message : `Google Ads answered ${res.status}.`);
      throw new AdsApiError(msg.slice(0, 500), "google", res.status, code ?? status, retryable);
    }
    return isObject(data) ? data : {};
  }

  /** Runs one mutate and returns the resource names it made, in order. */
  async mutate(service: string, operations: unknown[]): Promise<string[]> {
    if (!operations.length) return [];
    const out = await this.post(`${service}:mutate`, { operations });
    const results = Array.isArray(out.results) ? out.results : [];
    const names = results.map((r) => (isObject(r) && typeof r.resourceName === "string" ? r.resourceName : ""));
    if (names.length !== operations.length || names.some((n) => !n)) {
      throw new AdsApiError(`Google Ads didn't return every new ${service} resource.`, "google", 502);
    }
    return names;
  }

  /** GAQL search, following page tokens. */
  async search(query: string, maxPages = 20): Promise<unknown[]> {
    const rows: unknown[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const out = await this.post("googleAds:search", pageToken ? { query, pageToken } : { query });
      if (Array.isArray(out.results)) rows.push(...out.results);
      pageToken = typeof out.nextPageToken === "string" && out.nextPageToken ? out.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return rows;
  }

  createBudget(p: { name: string; dailyBudgetMinor: number; currency: string }): Promise<string[]> {
    return this.mutate("campaignBudgets", [
      {
        create: {
          name: p.name,
          amountMicros: String(minorToMicros(p.dailyBudgetMinor, p.currency)),
          deliveryMethod: "STANDARD",
          explicitlyShared: false,
        },
      },
    ]);
  }

  createSearchCampaign(p: { name: string; budget: string; objective: CampaignPlan["objective"]; startAt: Date; endAt: Date; finalUrlSuffix?: string }): Promise<string[]> {
    return this.mutate("campaigns", [
      {
        create: {
          name: p.name,
          status: "PAUSED",
          advertisingChannelType: "SEARCH",
          campaignBudget: p.budget,
          // Maximize clicks is "targetSpend" in the API; conversions need conversion tracking on the account.
          ...(p.objective === "traffic" ? { targetSpend: {} } : { maximizeConversions: {} }),
          networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
          startDateTime: gStart(p.startAt),
          endDateTime: gEnd(p.endAt),
          finalUrlSuffix: p.finalUrlSuffix,
          // Required on every new campaign (FieldError.REQUIRED otherwise).
          // checked 2026-11-29 against https://developers.google.com/google-ads/api/docs/api-policy/eu-par
          containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
          geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE" },
        },
      },
    ]);
  }

  setCountries(campaign: string, countries: string[]): Promise<string[]> {
    return this.mutate(
      "campaignCriteria",
      countries.map((c) => {
        const geo = COUNTRIES[c]?.googleGeo;
        if (!geo) throw new AdsApiError(`No Google location for ${c}.`, "google", 400);
        return { create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${geo}` } } };
      }),
    );
  }

  createAdGroup(p: { name: string; campaign: string }): Promise<string[]> {
    return this.mutate("adGroups", [{ create: { name: p.name, campaign: p.campaign, status: "ENABLED", type: "SEARCH_STANDARD" } }]);
  }

  addKeywords(adGroup: string, keywords: { text: string; match: "broad" | "phrase" | "exact" }[]): Promise<string[]> {
    return this.mutate(
      "adGroupCriteria",
      keywords.map((k) => ({ create: { adGroup, status: "ENABLED", keyword: { text: k.text, matchType: k.match.toUpperCase() } } })),
    );
  }

  createResponsiveSearchAd(p: { adGroup: string; finalUrl: string; headlines: string[]; descriptions: string[]; paths?: string[] }): Promise<string[]> {
    return this.mutate("adGroupAds", [
      {
        create: {
          adGroup: p.adGroup,
          status: "ENABLED",
          ad: {
            finalUrls: [p.finalUrl],
            responsiveSearchAd: {
              headlines: p.headlines.map((text) => ({ text })),
              descriptions: p.descriptions.map((text) => ({ text })),
              path1: p.paths?.[0] || undefined,
              path2: p.paths?.[0] ? p.paths?.[1] || undefined : undefined,
            },
          },
        },
      },
    ]);
  }

  async setCampaignStatus(campaign: string, status: "ENABLED" | "PAUSED"): Promise<void> {
    await this.mutate("campaigns", [{ update: { resourceName: campaign, status }, updateMask: "status" }]);
  }

  async setBudget(budget: string, dailyBudgetMinor: number, currency: string): Promise<void> {
    await this.mutate("campaignBudgets", [
      { update: { resourceName: budget, amountMicros: String(minorToMicros(dailyBudgetMinor, currency)) }, updateMask: "amount_micros" },
    ]);
  }

  /** Daily metrics per campaign from since to until (YYYY-MM-DD, inclusive). */
  async insights(p: { since: string; until: string; campaignIds?: string[]; currency: string }): Promise<CampaignDay[]> {
    const date = /^\d{4}-\d{2}-\d{2}$/;
    if (!date.test(p.since) || !date.test(p.until)) throw new Error("Dates must be YYYY-MM-DD.");
    const ids = (p.campaignIds ?? []).filter((id) => /^\d+$/.test(id));
    const query = [
      "SELECT campaign.id, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value",
      "FROM campaign",
      `WHERE segments.date BETWEEN '${p.since}' AND '${p.until}'`,
      ids.length ? `AND campaign.id IN (${ids.join(", ")})` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return googleInsightRows(await this.search(query), p.currency);
  }

  /**
   * Creates the whole campaign, paused: budget, Search campaign, countries,
   * one ad group with the keywords, and one responsive search ad per
   * creative. On failure the resources made so far are on the thrown
   * error's `partial`.
   */
  async launchPaused(plan: CampaignPlan): Promise<GoogleLaunchIds> {
    const ids: GoogleLaunchIds = { ads: [] };
    try {
      [ids.budget] = await this.createBudget({ name: `${plan.name} · budget`, dailyBudgetMinor: plan.dailyBudgetMinor, currency: plan.currency });
      [ids.campaign] = await this.createSearchCampaign({
        name: plan.name,
        budget: ids.budget!,
        objective: plan.objective,
        startAt: plan.startAt,
        endAt: plan.endAt,
        finalUrlSuffix: plan.urlTags,
      });
      ids.campaignId = ids.campaign!.split("/").pop();
      await this.setCountries(ids.campaign!, plan.audience.countries);
      [ids.adGroup] = await this.createAdGroup({ name: `${plan.name} · ad group`, campaign: ids.campaign! });
      await this.addKeywords(ids.adGroup!, (plan.audience.keywords ?? []).filter((k) => k.text.trim()));
      for (const c of plan.creatives) {
        const [ad] = await this.createResponsiveSearchAd({ adGroup: ids.adGroup!, finalUrl: plan.landingUrl, headlines: c.headlines, descriptions: c.descriptions, paths: c.paths });
        ids.ads.push(ad!);
      }
      return ids;
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: ids });
    }
  }

  async enable(ids: GoogleLaunchIds): Promise<void> {
    if (ids.campaign) await this.setCampaignStatus(ids.campaign, "ENABLED");
  }

  pause(campaign: string): Promise<void> {
    return this.setCampaignStatus(campaign, "PAUSED");
  }
}

/** Swaps a Google refresh token for an access token. */
export async function refreshGoogleAccessToken(p: { fetch: FetchLike; clientId: string; clientSecret: string; refreshToken: string }): Promise<{ accessToken: string; expiresAt: Date }> {
  const res = await p.fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: p.clientId, client_secret: p.clientSecret, refresh_token: p.refreshToken }).toString(),
  });
  const data = await readJson(res);
  if (!res.ok || !isObject(data) || typeof data.access_token !== "string") {
    const err = isObject(data) && typeof data.error === "string" ? data.error : `status ${res.status}`;
    throw new AdsApiError(`Google sign-in for ads failed (${err}). Reconnect the account.`, "google", res.status, err, res.status >= 500);
  }
  const ttl = typeof data.expires_in === "number" ? data.expires_in : 3600;
  return { accessToken: data.access_token, expiresAt: new Date(Date.now() + ttl * 1000) };
}
