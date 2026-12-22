// Pretend Google Ads accounts: a plain one, a manager with two accounts under it, one with no ads and one Google won't let climbOS read.
// An answer holds only the fields a query names, as the real one does.
type Row = Record<string, unknown>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, name: string, kind: string, code: string) => json({ error: { code: status, status: name, details: [{ "@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure", errors: [{ errorCode: { [kind]: code } }] }] } }, status);

const MANAGER = "2222222222", UNAPPROVED = "9999999999";
const ACCOUNTS: Record<string, { name: string; manager?: true; under?: string }> = {
  "1111111111": { name: "Larkfield Boots" }, [MANAGER]: { name: "Harbour Agency", manager: true }, "5555555555": { name: "Quiet Lamps" },
  "3333333333": { name: "Harbour Bakery", under: MANAGER }, "4444444444": { name: "Harbour Bikes", under: MANAGER },
};
type Ad = { id: string; account: string; campaign: string; group: string; groupId: string; headlines: string[]; descriptions?: string[]; url?: string; status?: string; approval?: string; metrics?: Row };
const LINES = ["Boots that stay dry, with free returns for 60 days.", "Made in small batches. Try them at home first."];
const ADS: Ad[] = [
  { id: "101", account: "1111111111", campaign: "Autumn", group: "Walking boots", groupId: "11", headlines: ["Dry feet all winter", "Free returns for 60 days", "Boots for wet hills", "Made in small batches"], metrics: { impressions: "5048", clicks: "212", conversions: 31 } },
  { id: "102", account: "1111111111", campaign: "Autumn", group: "Walking boots", groupId: "11", headlines: ["{KeyWord:Walking Boots} In Stock", "Try them at home", "Waterproof, not heavy"] },
  { id: "103", account: "1111111111", campaign: "Autumn", group: "Wellies", groupId: "12", headlines: ["Wellies that fit", "Wide and narrow sizes", "Sent the same day"], status: "PAUSED" },
  { id: "104", account: "1111111111", campaign: "Spring", group: "Trail shoes", groupId: "13", headlines: [`\u202eShoes for trails ${"very ".repeat(80)}`.slice(0, 400), "Light on long days", "Grip on wet rock"] },
  { id: "105", account: "1111111111", campaign: "Spring", group: "Trail shoes", groupId: "13", headlines: ["New trail shoes", "Tested on real hills", "Free sizing help"], metrics: { impressions: "40", clicks: "2", conversions: 0 } },
  { id: "106", account: "1111111111", campaign: "Spring", group: "Sandals", groupId: "14", headlines: ["Sandals for rivers", "Quick to dry", "Two year promise"], approval: "DISAPPROVED" },
  { id: "199", account: "1111111111", campaign: "Spring", group: "Sandals", groupId: "14", headlines: ["Gone"], status: "REMOVED" },
  { id: "301", account: "3333333333", campaign: "Bread", group: "Sourdough", groupId: "31", headlines: ["Bread baked at dawn", "Order by nine", "Collect or delivered"], metrics: { impressions: "900", clicks: "45", conversions: 6 } },
  { id: "401", account: "4444444444", campaign: "Repairs", group: "Bike repair", groupId: "41", headlines: ["Bikes fixed today", "Fair prices", "Book in a minute"], metrics: { impressions: "700", clicks: "21", conversions: 4 } },
];
const WORDS: Record<string, string[]> = { "11": ["walking boots", "waterproof boots", "winter boots", "Walking Boots", "hiking boots women", "wide fit boots", "leather boots"], "31": ["sourdough near me"], "41": ["bike repair"] };

const rowOf = (a: Ad): Row => ({
  campaign: { name: a.campaign, status: "ENABLED" }, adGroup: { id: a.groupId, name: a.group, status: "ENABLED" }, metrics: a.metrics,
  adGroupAd: {
    status: a.status ?? "ENABLED", policySummary: { approvalStatus: a.approval ?? "APPROVED" },
    ad: { id: a.id, type: "RESPONSIVE_SEARCH_AD", finalUrls: [a.url ?? "https://larkfield.test/boots"], responsiveSearchAd: { headlines: a.headlines.map((text) => ({ text })), descriptions: (a.descriptions ?? LINES).map((text) => ({ text })), path1: "boots", path2: "winter" } },
  },
});
/** Only what the query selects, under the names the answer uses. */
function picked(query: string, row: Row): Row {
  const out: Row = {};
  for (const field of query.slice(7, query.indexOf(" FROM ")).split(",")) {
    const path = field.trim().split(".").map((p) => p.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()));
    let from: unknown = row;
    for (const p of path) from = (from as Row | undefined)?.[p];
    if (from === undefined) continue;
    let to = out;
    for (const p of path.slice(0, -1)) to = (to[p] ??= {}) as Row;
    to[path.at(-1)!] = from;
  }
  return out;
}

function rows(account: string, query: string): Row[] {
  const from = / FROM (\w+)/.exec(query)?.[1], { name, manager } = ACCOUNTS[account]!;
  if (from === "customer") return [{ customer: { id: account, descriptiveName: name, manager: manager ?? false, timeZone: "Europe/London" } }];
  if (from === "customer_client") return Object.entries(ACCOUNTS).filter(([, a]) => a.under === account).map(([id, a]) => ({ customerClient: { id, descriptiveName: a.name, manager: false, level: "1", status: "ENABLED" } }));
  if (from === "ad_group_criterion") return (WORDS[/ad_group\.id = (\d+)/.exec(query)?.[1] ?? ""] ?? []).map((text) => ({ adGroupCriterion: { keyword: { text } } }));
  const one = /ad_group_ad\.ad\.id = (\d+)/.exec(query)?.[1], mine = ADS.filter((a) => a.account === account);
  if (query.includes("metrics.")) return mine.filter((a) => a.id === one && a.metrics).map(rowOf);
  return (one ? mine.filter((a) => a.id === one) : mine.filter((a) => a.status !== "REMOVED")).map(rowOf);
}

export function answer(url: URL, init: RequestInit): Response | null {
  if (url.hostname !== "googleads.googleapis.com") return null;
  const headers = new Headers(init.headers);
  if (!headers.get("authorization")) return refused(401, "UNAUTHENTICATED", "authenticationError", "OAUTH_TOKEN_INVALID");
  if (url.pathname.endsWith("/customers:listAccessibleCustomers")) return json({ resourceNames: ["1111111111", MANAGER, "5555555555", UNAPPROVED].map((id) => `customers/${id}`) });
  const account = /\/customers\/(\d+)\/googleAds:search$/.exec(url.pathname)?.[1];
  if (!account) return null;
  if (account === UNAPPROVED) return refused(403, "PERMISSION_DENIED", "authorizationError", "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION");
  const known = ACCOUNTS[account];
  if (!known || (known.under && headers.get("login-customer-id") !== known.under)) return refused(403, "PERMISSION_DENIED", "authorizationError", "USER_PERMISSION_DENIED");
  const { query } = JSON.parse(String(init.body)) as { query: string }, all = rows(account, query);
  return json({ ...(all.length ? { results: all.map((r) => picked(query, r)) } : {}), fieldMask: "" });
}
