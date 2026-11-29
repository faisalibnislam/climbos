// Every ad platform API version climbOS calls, in one place. Bump these
// together with a read of each platform's changelog.
//
// verify: Meta Marketing API versions are released roughly every 4 months and
// supported for about 2 years. v24.0 was current in late 2025; check
// https://developers.facebook.com/docs/graph-api/changelog for the newest.
// verify: Google Ads API versions ship about every 3-4 months and each is
// supported for about a year. v22 was current in late 2025; check
// https://developers.google.com/google-ads/api/docs/release-notes.
export const API_VERSIONS = {
  meta: "v24.0",
  googleAds: "v22",
} as const;

export const META_GRAPH_BASE = "https://graph.facebook.com";
export const GOOGLE_ADS_BASE = "https://googleads.googleapis.com";
export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
