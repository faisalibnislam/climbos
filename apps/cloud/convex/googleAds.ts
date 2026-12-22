// A Google Ads account: its search ads, one ad's text, and how often it was shown and clicked. Reads only, and never what it cost.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import { limitDay } from "./access";
import { rate, type Count } from "./accountRules";
import { withToken } from "./connections";
import { bag, countOf, daysBack, gone, idOf, list, missing, oneLine, read, short, str, webAddress, type Bag } from "./fromAds";
import { fail } from "./lib";
import { ADS_VERSION, codeOf, fetched, READS, taken, type Asked, type Asker, type Fetched, type Proposal, type Taken } from "./providers";

export type AdAccount = { id: string; name: string; /** The manager account it is reached through. */ via?: string };
export type ListedAd = { id: string; campaign: string; group: string; headline: string; paused: boolean };
/** Requests in 24 hours for all of climbOS. Google's first level of access allows 2,880 "based on a sliding 24 hour time period", so there is no hour at which its day begins. */
export const DAILY = 2500, MOST_ACCOUNTS = 50, MOST_ADS = 200;
/** One team's share of them, and how much of that may go to listing its accounts, so a login with many leaves some for its ads. */
export const TEAM = 800, LISTING = 400;
const MOST_LOGINS = 20, MOST_WORDS = 20, SHOWN_WORDS = 5;
/** What the search ad form takes (`AD_LIMITS` in the engine, which the cloud doesn't use). A test holds the two together. */
export const LIMITS = { headline: 30, description: 90, path: 15, headlines: 15, descriptions: 4 } as const;

const SEARCH_AD = "ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'";
/** Every question climbOS asks Google Ads. Ids and dates are checked before they are put in one. */
export const GAQL = {
  account: "SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1",
  zone: "SELECT customer.time_zone FROM customer LIMIT 1",
  children: `SELECT customer_client.id, customer_client.descriptive_name FROM customer_client WHERE customer_client.level = 1 AND customer_client.manager = FALSE AND customer_client.status = 'ENABLED' LIMIT ${MOST_ACCOUNTS}`,
  ads: `SELECT campaign.name, campaign.status, ad_group.name, ad_group.status, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE ${SEARCH_AD} AND ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED' ORDER BY campaign.name, ad_group.name, ad_group_ad.ad.id LIMIT ${MOST_ADS}`,
  ad: (id: string) => `SELECT ad_group.id, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad WHERE ad_group_ad.ad.id = ${idOf(id)} LIMIT 1`,
  // Without the words the ad must not be shown for.
  keywords: (group: string) => `SELECT ad_group_criterion.keyword.text FROM ad_group_criterion WHERE ad_group.id = ${idOf(group)} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status = 'ENABLED' AND ad_group_criterion.negative = FALSE LIMIT ${MOST_WORDS}`,
  numbers: (id: string, from: string, to: string) => `SELECT metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE ad_group_ad.ad.id = ${idOf(id)} AND segments.date BETWEEN '${dayOf(from)}' AND '${dayOf(to)}'`,
};
const dayOf = (d: string) => (/^\d{4}-\d\d-\d\d$/.test(d) ? d : fail("invalid", "That isn’t a day."));

const HOST = READS.find((r) => r.host.startsWith("googleads."))!.host, ROOT = `https://${HOST}/${ADS_VERSION}`;
/** One search, over as many pages as it takes for `most` rows. The last answer is given back when Google refuses. */
async function search(ask: Asker, a: Pick<AdAccount, "id" | "via">, query: string, most: number): Promise<{ rows: Bag[]; refused?: Asked }> {
  const url = `${ROOT}/customers/${idOf(a.id)}/googleAds:search`, headers = a.via === undefined ? undefined : { "login-customer-id": idOf(a.via) }, rows: Bag[] = [];
  for (let pageToken = "", pages = 0; pages < 5; pages++) {
    const r = await ask(url, { method: "POST", headers, body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }) });
    if (r.status >= 300) return { rows, refused: r };
    const body = read("googleAds", r);
    rows.push(...list(body.results).map(bag));
    pageToken = str(body.nextPageToken);
    if (!pageToken || rows.length >= most) break;
  }
  return { rows: rows.slice(0, most) };
}
async function found(ask: Asker, a: Pick<AdAccount, "id" | "via">, query: string, most = 1): Promise<Bag[]> {
  const { rows, refused } = await search(ask, a, query, most);
  if (refused) read("googleAds", refused);
  return rows;
}

const nameOf = (x: Bag, id: string) => short(x.descriptiveName, 100) || `Account ${id.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3")}`;
/** The accounts a login reaches, with each manager account replaced by those under it. One Google refuses, such as a closed one, is left out. */
export async function accountsOf(ask: Asker): Promise<AdAccount[]> {
  const { resourceNames } = read("googleAds", await ask(`${ROOT}/customers:listAccessibleCustomers`)), out = new Map<string, AdAccount>();
  let refused: Asked | undefined;
  const from = async (id: string, query: string, via?: string) => {
    const got = await search(ask, { id, via }, query, MOST_ACCOUNTS);
    // An ended connection, a busy account or a fault at Google says nothing of this one account.
    if (got.refused && ![400, 403, 404].includes(got.refused.status) && codeOf(got.refused.json) !== "CUSTOMER_NOT_FOUND") read("googleAds", got.refused);
    refused ??= got.refused;
    return got.rows;
  };
  for (const id of list(resourceNames).map((n) => /^customers\/(\d{1,20})$/.exec(str(n))?.[1]).filter((n) => n !== undefined).slice(0, MOST_LOGINS)) {
    const customer = (await from(id, GAQL.account)).map((r) => bag(r.customer))[0];
    if (!customer) continue;
    if (customer.manager !== true) { out.set(id, { id, name: nameOf(customer, id) }); continue; }
    for (const child of (await from(id, GAQL.children, id)).map((r) => bag(r.customerClient))) {
      const own = str(child.id);
      if (/^\d{1,20}$/.test(own) && !out.has(own)) out.set(own, { id: own, name: nameOf(child, own), via: id });
    }
  }
  if (!out.size && refused) read("googleAds", refused);
  return [...out.values()].slice(0, MOST_ACCOUNTS);
}

const paused = (r: Bag) => [r.campaign, r.adGroup, r.adGroupAd].some((x) => bag(x).status === "PAUSED");
export async function adsOf(ask: Asker, a: AdAccount): Promise<ListedAd[]> {
  return (await found(ask, a, GAQL.ads, MOST_ADS)).flatMap((r) => {
    const ad = bag(bag(r.adGroupAd).ad), id = str(ad.id), first = texts(bag(ad.responsiveSearchAd).headlines).lines[0];
    return id ? [{ id, campaign: short(bag(r.campaign).name, 100), group: short(bag(r.adGroup).name, 100), headline: short(first, 90) || "No headline", paused: paused(r) }] : [];
  });
}

const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
/** As in cut.ts: a place without it mustn't stop the backend from loading. */
const characters = typeof Intl === "object" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;
const lettersOf = (s: string): string[] => (characters ? Array.from(characters.segment(s), (x) => x.segment) : [...s]);
const wide = (letter: string) => (WIDE.test(letter) ? 2 : 1);
/** Length as Google counts it, the same as the engine's `adLength`. */
export const size = (s: string): number => lettersOf(s).reduce((n, x) => n + wide(x), 0);
function clip(s: string, most: number): string {
  let out = "", n = 0;
  for (const letter of lettersOf(s)) { n += wide(letter); if (n > most) break; out += letter; }
  return out.trim();
}
/** A place where Google puts in the words of the search, the person's town or a value of the account's own, with what stands there otherwise. */
const SWAP = /\{(?:keyword|customizer\.[^:{}]+|location\([^(){}]*\)):([^{}]*)\}/gi;
/** The texts of an ad, one line each, with each swapped word as its stand-in. A line with a part only Google can fill in, such as a countdown, is left out. */
function texts(x: unknown): { lines: string[]; swapped: boolean; left: boolean } {
  const all = list(x).map((t) => oneLine(bag(t).text)), lines = all.map((t) => oneLine(t.replace(SWAP, "$1")));
  return { lines: lines.filter((t) => t && !t.includes("{")), swapped: lines.some((t, i) => t !== all[i] && !t.includes("{")), left: lines.some((t) => t.includes("{")) };
}

/** One search ad as the form takes it. The words people search for are only a note: the person picks the search. */
export async function takeAd(ask: Asker, a: AdAccount, ad: string): Promise<Pick<Taken, "title" | "fields" | "notes">> {
  const [row] = await found(ask, a, GAQL.ad(ad)), top = bag(row?.adGroupAd), own = bag(top.ad), notes: string[] = [];
  if (!row || top.status === "REMOVED") return gone();
  if (own.type !== "RESPONSIVE_SEARCH_AD") fail("invalid", "Only responsive search ads can be imported.");
  const rsa = bag(own.responsiveSearchAd), headlines = texts(rsa.headlines), descriptions = texts(rsa.descriptions), fields: Record<string, string> = {};
  if (!headlines.lines.length && !descriptions.lines.length) fail("invalid", "That ad has no headlines or descriptions to import.");
  let cut = false;
  const fill = (name: string, lines: string[], most: number, many = 1) => {
    const kept = lines.slice(0, many).map((t) => clip(t, most)).filter(Boolean);
    cut ||= lines.some((t) => size(t) > most);
    if (kept.length) fields[name] = kept.join("\n");
  };
  fill("headlines", headlines.lines, LIMITS.headline, LIMITS.headlines);
  fill("descriptions", descriptions.lines, LIMITS.description, LIMITS.descriptions);
  const finalUrl = webAddress(list(own.finalUrls)[0]);
  if (finalUrl) fields.finalUrl = finalUrl;
  else notes.push("The address this ad opens couldn’t be read. Type it in.");
  for (const name of ["path1", "path2"]) fill(name, [oneLine(rsa[name])], LIMITS.path);
  if (top.status === "PAUSED") notes.push("This ad is paused in Google Ads.");
  if (bag(top.policySummary).approvalStatus === "DISAPPROVED") notes.push("Google turned this ad down, so people don’t see it.");
  if (headlines.swapped || descriptions.swapped) notes.push("Google swaps some words in this ad for each search. The ad’s own stand-ins were used.");
  if (headlines.left || descriptions.left) notes.push("Google fills in part of some lines when it shows them, so those lines were left out.");
  if (cut) notes.push("Lines over Google’s limit were cut short. Check them before you start.");
  const group = str(bag(row.adGroup).id);
  if (/^\d{1,20}$/.test(group)) {
    // The ad is already here, so it isn't lost when its searches can't be read.
    const rows = await found(ask, a, GAQL.keywords(group), MOST_WORDS).catch(() => null);
    const all = (rows ?? []).map((r) => short(bag(bag(r.adGroupCriterion).keyword).text, 80)).filter(Boolean), words = all.filter((w, i) => all.findIndex((x) => x.toLowerCase() === w.toLowerCase()) === i);
    if (!rows) notes.push("The searches this ad is for couldn’t be read.");
    else if (words.length) notes.push(`People search for: ${words.slice(0, SHOWN_WORDS).join(", ")}`);
  }
  return { fields, notes };
}

type Numbers = { shown: Count; clicks: Count; conversions: Count };
/** How often an ad was shown, clicked and led to something. A count Google doesn't give is null. */
export async function numbersOf(ask: Asker, a: AdAccount, ad: string, from: string, to: string): Promise<Numbers> {
  const m = bag((await found(ask, a, GAQL.numbers(ad, from, to)))[0]?.metrics);
  return { shown: countOf(m.impressions), clicks: countOf(m.clicks), conversions: countOf(m.conversions) };
}
export function proposals(n: Numbers): Proposal[] {
  return [...rate("clickRate", n.clicks, n.shown, 100, "times shown"), ...rate("conversionRate", n.conversions, n.clicks, 30, "clicks")];
}

const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, inside = { ...at, account: v.string(), /** The manager account it is reached through. */ via: v.optional(v.string()) };
type At = Parameters<typeof withToken>[1];

/** Counts one request to Google Ads against the team's share and everyone's, before it is sent. Google counts a refused one too, but not a further page; here each one counts. */
export const count = internalMutation({
  args: { team: v.id("teams"), listing: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { team, listing }) => {
    if (listing) await limitDay(ctx, `googleAds:list:${team}`, LISTING, "Your team has listed its Google Ads accounts too many times in 24 hours. Requests free up about a day after they were made.");
    await limitDay(ctx, `googleAds:team:${team}`, TEAM, `Your team has used its share of climbOS’s Google Ads requests: ${TEAM} in 24 hours. Requests free up about a day after they were made.`);
    await limitDay(ctx, "googleAds:day", DAILY, "Google Ads has answered as many requests as climbOS may make in 24 hours. Requests free up about a day after they were made.");
    return null;
  },
});
/** Asks as the connection, for someone who may use it. */
async function asker(ctx: ActionCtx, a: Omit<At, "provider" | "before">, listing = false): Promise<Asker> {
  return (await withToken(ctx, { token: a.token, team: a.team, id: a.id, provider: "googleAds", before: async () => { await ctx.runMutation(internal.googleAds.count, { team: a.team, listing }); } })).ask;
}
const accountOf = (a: { account: string; via?: string }): AdAccount => ({ id: idOf(a.account), name: "", ...(a.via === undefined ? {} : { via: idOf(a.via) }) });

export const accounts = internalAction({
  args: at, returns: v.array(v.object({ id: v.string(), name: v.string(), via: v.optional(v.string()) })),
  handler: async (ctx, a): Promise<AdAccount[]> => await accountsOf(await asker(ctx, a, true)),
});
export const ads = internalAction({
  args: inside, returns: v.array(v.object({ id: v.string(), campaign: v.string(), group: v.string(), headline: v.string(), paused: v.boolean() })),
  handler: async (ctx, a): Promise<ListedAd[]> => await adsOf(await asker(ctx, a), accountOf(a)),
});
export const take = internalAction({
  args: { ...inside, ad: v.string() }, returns: taken,
  handler: async (ctx, a): Promise<Taken> => {
    const account = accountOf(a), item = idOf(a.ad), got = await takeAd(await asker(ctx, a), account, item);
    return { ...got, files: [], pictures: [], origin: { provider: "googleAds", connection: a.id, account: account.id, ...(account.via ? { via: account.via } : {}), item } };
  },
});
export const results = internalAction({
  args: { ...inside, ad: v.string(), days: v.union(v.literal(7), v.literal(14), v.literal(30), v.literal(90)) }, returns: fetched,
  handler: async (ctx, a): Promise<Fetched> => {
    const account = accountOf(a), item = idOf(a.ad), by = await asker(ctx, a);
    const { from, to, note } = daysBack(a.days, oneLine(bag((await found(by, account, GAQL.zone))[0]?.customer).timeZone));
    const n = await numbersOf(by, account, item, from, to), notes = missing("googleAds", [["times it was shown", n.shown], ["clicks there were", n.clicks], ["conversions there were", n.conversions]]);
    if (n.conversions !== null && n.clicks !== null && n.conversions > n.clicks) notes.push("More conversions than clicks were counted, so there is no conversion rate.");
    return { from, to, proposals: proposals(n), notes: [...notes, note] };
  },
});
