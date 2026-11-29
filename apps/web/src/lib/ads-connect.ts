import "server-only";

// Whether this copy of climbOS can connect ad accounts by OAuth. Both need a
// platform approval first (see the ads accounts page); until then accounts
// are added by id and every launch is a dry run.

/** Meta: an app with Marketing API advanced access for ads_management. */
export function metaAdsConfigured(): boolean {
  return !!(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
}

/** Google: a developer token (Basic or Standard access) plus the Google OAuth client. */
export function googleAdsConfigured(): boolean {
  return !!(process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() && process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}
