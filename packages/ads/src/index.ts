// @climbos/ads: Meta and Google ad clients (fetch injected) and the pure
// rules around them: budgets and caps, ad copy limits, UTM tags, and
// insights to daily facts. Nothing in this package decides whether to spend;
// the ads migration's approvals do.

export { API_VERSIONS } from "./versions";
export type { FetchLike, FetchResponse, AdPlatform } from "./http";
export { AdsApiError, recordingFetch } from "./http";
export type { AdCurrency } from "./money";
export { AD_CURRENCIES, isAdCurrency, currencyExponent, minorToMicros, microsToMinor, majorToMinor, minorToMajor, formatMoney, parseMoney } from "./money";
export type { BudgetInput, Issue, ApprovedBudget, GuardCampaign, GuardInput, GuardAction, PauseReason } from "./caps";
export { DAILY_OVERSPEND, validateBudget, scheduledSpendMinor, needsNewApproval, planGuard, nextDayWorstCase } from "./caps";
export type { CopyField, FieldLimit, Creative, CopyIssue, MetaCallToAction } from "./copy";
export { COPY_LIMITS, META_CALL_TO_ACTIONS, googleLength, copyLength, validateCreative, hasErrors } from "./copy";
export type { Utm } from "./utm";
export { utmSlug, defaultUtm, utmQuery, buildUtmUrl } from "./utm";
export type { AdFact, CampaignDay } from "./insights";
export { META_CONVERSION_ACTIONS, campaignDimension, metaInsightRows, googleInsightRows, campaignDaysToFacts, spendByCampaign } from "./insights";
export type { Objective, Audience, CampaignPlan, AudienceIssue } from "./plan";
export { OBJECTIVES, OBJECTIVE_LABELS, PLATFORM_OBJECTIVES, COUNTRIES, validateAudience } from "./plan";
export type { MetaClientOptions, MetaAccountSettings, MetaLaunchIds } from "./meta";
export { MetaAdsClient, META_MIN_SPEND_CAP_MINOR, metaObjective, metaSpendCap, metaTargeting } from "./meta";
export type { GoogleClientOptions, GoogleLaunchIds } from "./google";
export { GoogleAdsClient, refreshGoogleAccessToken } from "./google";
export type { MetaAdAccount, MetaDiscovery, GoogleAdsCustomer } from "./connect";
export {
  META_ADS_SCOPES,
  GOOGLE_ADS_SCOPES,
  metaAuthorizeUrl,
  metaAppSecretProof,
  metaExchangeCode,
  metaLongLivedToken,
  metaDiscover,
  metaRevoke,
  googleAdsAuthorizeUrl,
  googleExchangeCode,
  googleListAccessibleCustomers,
  googleDiscoverCustomers,
  googleRevoke,
} from "./connect";
