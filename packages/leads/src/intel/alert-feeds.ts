// The team's Google Alerts RSS feeds (1.1.02): which links are accepted. Browser-safe,
// shared by the settings form, its action and the worker's news watch (../news-watch.ts).

/** Only Google Alerts feed links are accepted (nothing else is fetched from what people paste). */
export const GOOGLE_ALERTS_FEED = /^https:\/\/www\.google\.com\/alerts\/feeds\/\d{5,30}\/\d{5,30}$/;
export const MAX_ALERT_FEEDS = 20;

/** Cleans pasted links: Google Alerts feeds only, http upgraded, duplicates dropped; the rest is listed as rejected. */
export function cleanAlertFeeds(raw: readonly string[]): { feeds: string[]; rejected: string[] } {
  const feeds: string[] = [];
  const rejected: string[] = [];
  for (const r of raw) {
    const s = r.trim().replace(/^http:\/\//i, "https://").replace(/^https:\/\/google\.com\//i, "https://www.google.com/").replace(/[?#].*$/, "");
    if (!s) continue;
    if (!GOOGLE_ALERTS_FEED.test(s)) rejected.push(r.trim().slice(0, 200));
    else if (!feeds.includes(s)) feeds.push(s);
  }
  return { feeds: feeds.slice(0, MAX_ALERT_FEEDS), rejected };
}
