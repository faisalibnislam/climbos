// Every ad platform API version climbOS calls, in one place. Bump these
// together with a read of each platform's changelog.
//
// checked 2026-11-29 against https://developers.facebook.com/docs/graph-api/changelog
//   Marketing API v27.0 (4 Nov 2026) is the newest; v24.0 stopped working for
//   the Marketing API on 6 Oct 2026. The v25.0, v26.0 and v27.0 Marketing API
//   changelogs have nothing that changes the calls climbOS makes.
// checked 2026-11-29 against https://developers.google.com/google-ads/api/docs/sunset-dates
//   Google Ads API v26 (14 Oct 2026, sunset Nov 2027) is the latest; minor
//   releases (v26.1, v26.2) are served under the same /v26 path.
export const API_VERSIONS = {
  meta: "v27.0",
  googleAds: "v26",
} as const;

export const META_GRAPH_BASE = "https://graph.facebook.com";
export const GOOGLE_ADS_BASE = "https://googleads.googleapis.com";
export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
