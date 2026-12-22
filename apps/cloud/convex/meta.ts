// Ad accounts at Meta: their ads, one ad's text and picture, and how often it was shown and clicked. And a Page's own posts. Reads only, and never what it cost.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import { limit } from "./access";
import { withToken } from "./connections";
import { cut } from "./cut";
import { accountGone, bag, countOf, daysBack, gone, idOf, list, manyLines, missing, oneLine, rate, read, short, str, webAddress, type Bag, type Count } from "./fromAds";
import { fail, MINUTE } from "./lib";
import { fetched, GRAPH, READS, taken, type Asker, type Fetched, type Proposal, type Taken } from "./providers";

/** Requests a team may make in five minutes, which keeps under what Meta allows an app in development. */
export const PER_FIVE_MINUTES = 40;
/** Where Meta keeps an ad's pictures. A picture from anywhere else isn't fetched. */
export const PICTURE_HOSTS = /(^|\.)fbcdn\.net$|(^|\.)facebook\.com$/;
const MOST_TEXT = 5000, MOST_TITLE = 200, MOST_HEADLINE = 300, MOST_PAGES = 4;
/** Meta's buttons as the social ad form names them (`BUTTONS` in the engine). Any other is left for the person to choose. */
export const BUTTON: Record<string, string> = {
  LEARN_MORE: "Learn more", SHOP_NOW: "Shop now", SIGN_UP: "Sign up", BOOK_NOW: "Book now", BOOK_TRAVEL: "Book now", DOWNLOAD: "Download", GET_OFFER: "Get offer", CONTACT_US: "Contact us", SUBSCRIBE: "Subscribe", APPLY_NOW: "Apply now", WATCH_MORE: "Watch more",
};

const HOST = READS.find((r) => r.host.startsWith("graph."))!.host;
const address = (path: string, q: Record<string, string>) => `https://${HOST}/${GRAPH}/${path}?${new URLSearchParams(q)}`;
/** Reads one thing. `lost` says that it isn't there any more, or isn't this person's to see: Meta has one answer for both. */
async function get(ask: Asker, path: string, q: Record<string, string>, lost: () => never = accountGone): Promise<Bag> {
  const r = await ask(address(path, q));
  return r.status === 404 || bag(bag(r.json).error).error_subcode === 33 ? lost() : read("meta", r);
}
/** The place to go on from, only while Meta says there is more. Its own link to the next page holds the token, so it isn't used. */
function nextOf(body: Bag): string | undefined {
  const paging = bag(body.paging), after = str(bag(paging.cursors).after);
  return paging.next && CURSOR.test(after) ? after : undefined;
}
const CURSOR = /^[\w=+/.:-]{1,1000}$/;

export async function accountsOf(ask: Asker): Promise<{ id: string; name: string }[]> {
  const out = new Map<string, { id: string; name: string }>();
  for (let after: string | undefined, pages = 0; pages < MOST_PAGES; pages++) {
    const body = await get(ask, "me/adaccounts", { fields: "account_id,name", limit: "50", ...(after ? { after } : {}) });
    for (const a of list(body.data).map(bag)) { const id = str(a.account_id); if (/^\d{1,20}$/.test(id)) out.set(id, { id, name: short(a.name, 100) || `Account ${id}` }); }
    after = nextOf(body);
    if (!after) break;
  }
  return [...out.values()];
}

/** What an ad says and shows. Meta gives a video ad's words, and those of some others, only in the story it was made from. */
function creativeOf(ad: Bag) {
  const c = bag(ad.creative), story = bag(c.object_story_spec), link = bag(story.link_data), video = bag(story.video_data), action = bag(link.call_to_action ?? video.call_to_action);
  return {
    c, link, video, isVideo: Boolean(c.video_id || video.video_id), type: str(c.call_to_action_type) || str(action.type),
    text: manyLines(c.body) || manyLines(link.message) || manyLines(video.message), headline: oneLine(c.title) || oneLine(link.name) || oneLine(video.title),
    opens: webAddress(link.link) || webAddress(bag(action.value).link) || webAddress(c.link_url),
  };
}
export async function adsOf(ask: Asker, account: string, after?: string): Promise<{ items: { id: string; name: string; text: string; paused: boolean; video: boolean }[]; next?: string }> {
  if (after !== undefined && !CURSOR.test(after)) fail("invalid", "That isn’t a place in the list.");
  const body = await get(ask, `act_${idOf(account)}/ads`, { fields: "name,effective_status,creative{body,title,video_id,object_story_spec}", limit: "25", ...(after ? { after } : {}) }), next = nextOf(body);
  const items = list(body.data).map(bag).filter((a) => str(a.id) && a.effective_status !== "DELETED").map((a) => {
    const { text, isVideo } = creativeOf(a), id = str(a.id);
    return { id, name: short(a.name, 100) || `Ad ${id}`, text: short(text, 80), paused: str(a.effective_status).endsWith("PAUSED"), video: isVideo };
  });
  return { items, ...(next ? { next } : {}) };
}

/** A picture's address, when it is one of Meta's own. */
function pictureOf(x: unknown): string | null {
  try {
    const u = new URL(str(x));
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PICTURE_HOSTS.test(u.hostname) ? u.href : null;
  } catch { return null; }
}
/** Meta makes a still 64 pixels wide unless it is asked for a larger one. */
const TAKES = "name,account_id,effective_status,creative.thumbnail_width(1080).thumbnail_height(1080){body,title,image_url,thumbnail_url,video_id,call_to_action_type,link_url,object_story_spec}";
/** One ad as the social ad form takes it, and the ad account it is in. */
export async function takeAd(ask: Asker, ad: string): Promise<Pick<Taken, "title" | "text" | "fields" | "pictures" | "notes"> & { account: string }> {
  const row = await get(ask, idOf(ad), { fields: TAKES }, gone), status = str(row.effective_status), notes: string[] = [], fields: Record<string, string> = {};
  if (status === "DELETED") return gone();
  const { c, link, video, isVideo, type, text, headline, opens } = creativeOf(row);
  const shown = (isVideo ? [c.thumbnail_url, video.image_url, c.image_url] : [c.image_url, link.picture, c.thumbnail_url]).filter(Boolean), picture = shown.map(pictureOf).find((p) => p !== null);
  if (!text && !headline && !shown.length) fail("invalid", "That ad has no words or pictures to import.");
  const kept = cut(text, MOST_TEXT), title = short(row.name, MOST_TITLE), button = BUTTON[type];
  if (headline) fields.headline = cut(headline, MOST_HEADLINE).trim();
  if (button) fields.button = button;
  if (opens) fields.finalUrl = opens;

  if (status.endsWith("PAUSED")) notes.push("This ad is paused at Meta.");
  if (status === "DISAPPROVED") notes.push("Meta turned this ad down, so people don’t see it.");
  if (status === "ARCHIVED") notes.push("This ad is archived at Meta.");
  if (!text) notes.push("This ad’s words couldn’t be read. Type them in.");
  if (kept !== text) notes.push("The text was over 5,000 characters, so it was cut short.");
  if (isVideo) notes.push(picture ? "This ad is a video. Its still picture was imported. Upload the video to test its opening." : "This ad is a video. Upload the video to test it.");
  else if (!picture) notes.push(shown.length ? "Its picture couldn’t be imported." : "This ad has no picture to import. Add one before you start.");
  if (list(link.child_attachments).length > 1) notes.push("This ad has several cards. Only one picture was imported.");
  if (type && !button && type !== "NO_BUTTON") notes.push("climbOS has no button like this ad’s, so none was chosen.");
  if (!opens) notes.push("The address this ad opens couldn’t be read. Type it in.");
  return { account: str(row.account_id), ...(title ? { title } : {}), ...(kept ? { text: kept } : {}), fields, pictures: picture ? [picture] : [], notes };
}

type Numbers = { shown: Count; clicks: Count; engaged: Count };
/** How often an ad was shown, its link clicked, and people did something with it. A count Meta doesn't give is null. */
export async function numbersOf(ask: Asker, ad: string, from: string, to: string): Promise<Numbers> {
  const n = bag(list((await get(ask, `${idOf(ad)}/insights`, { fields: "impressions,inline_link_clicks,actions", time_range: JSON.stringify({ since: from, until: to }) }, gone)).data)[0]);
  return { shown: countOf(n.impressions), clicks: countOf(n.inline_link_clicks), engaged: countOf(list(n.actions).map(bag).find((a) => a.action_type === "post_engagement")?.value) };
}
export function proposals(n: Numbers): Proposal[] {
  return [...rate("clickRate", n.clicks, n.shown, 100, "times shown"), ...rate("engagementRate", n.engaged, n.shown, 100, "times shown")];
}
/** The time zone of the account an ad is in, or "" when Meta doesn't say. */
async function zoneOf(ask: Asker, ad: string): Promise<string> {
  const account = str((await get(ask, idOf(ad), { fields: "account_id" }, gone)).account_id);
  return /^\d{1,20}$/.test(account) ? oneLine((await get(ask, `act_${account}`, { fields: "timezone_name" })).timezone_name) : "";
}

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, named = v.array(v.object({ id: v.string(), name: v.string() }));
type At = Parameters<typeof withToken>[1];

/** Counts one request to Meta against the team's five minutes, before it is sent. */
export const count = internalMutation({
  args: { team: v.id("teams") }, returns: v.null(),
  handler: async (ctx, { team }) => { await limit(ctx, `meta:${team}`, PER_FIVE_MINUTES, 5 * MINUTE, "Meta has answered enough requests for now. Try again in a few minutes."); return null; },
});
/** Asks as the connection, for someone who may use it. */
async function asker(ctx: ActionCtx, a: Omit<At, "provider">): Promise<Asker> {
  const { ask } = await withToken(ctx, { token: a.token, team: a.team, id: a.id, provider: "meta" });
  return async (url, init) => { await ctx.runMutation(internal.meta.count, { team: a.team }); return await ask(url, init); };
}

export const accounts = internalAction({ args: at, returns: named, handler: async (ctx, a): Promise<{ id: string; name: string }[]> => await accountsOf(await asker(ctx, a)) });
export const ads = internalAction({
  args: { ...at, account: v.string(), after: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), name: v.string(), text: v.string(), paused: v.boolean(), video: v.boolean() })), next: v.optional(v.string()) }),
  handler: async (ctx, a): ReturnType<typeof adsOf> => await adsOf(await asker(ctx, a), a.account, a.after),
});
export const take = internalAction({
  args: { ...at, ad: v.string() }, returns: taken,
  handler: async (ctx, a): Promise<Taken> => {
    const { account, ...got } = await takeAd(await asker(ctx, a), a.ad);
    return { ...got, files: [], origin: { provider: "meta", connection: a.id, account, item: a.ad } };
  },
});
export const results = internalAction({
  args: { ...at, ad: v.string(), days: v.union(v.literal(7), v.literal(14), v.literal(30), v.literal(90)) }, returns: fetched,
  handler: async (ctx, a): Promise<Fetched> => {
    const by = await asker(ctx, a), { from, to, note } = daysBack(a.days, await zoneOf(by, a.ad)), n = await numbersOf(by, a.ad, from, to);
    const notes = missing("meta", [["times it was shown", n.shown], ["link clicks there were", n.clicks], ["engagements there were", n.engaged]]);
    if (n.engaged !== null) notes.push(n.shown !== null && n.engaged > n.shown ? "More engagements than times shown were counted, so there is no engagement rate." : "Engagements are Meta’s own count, which includes link clicks.");
    return { from, to, proposals: proposals(n), notes: [...notes, note] };
  },
});
export const pages = internalAction({ args: at, returns: named, handler: notBuilt });
export const posts = internalAction({
  args: { ...at, page: v.string(), after: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), text: v.string(), at: v.number() })), next: v.optional(v.string()) }),
  handler: notBuilt,
});
export const takePost = internalAction({ args: { ...at, page: v.string(), post: v.string() }, returns: taken, handler: notBuilt });
