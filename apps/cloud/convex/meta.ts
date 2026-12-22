// Ad accounts at Meta: their ads, one ad's text and picture, and how often it was shown and clicked. And a Page's own posts. Reads only, and never what it cost.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import { limit } from "./access";
import { withToken } from "./connections";
import { cut } from "./cut";
import { accountGone, bag, countOf, daysBack, gone, idOf, list, manyLines, missing, oneLine, rate, read, short, str, webAddress, type Bag, type Count } from "./fromAds";
import { fail, MINUTE } from "./lib";
import { codeOf, fetched, GRAPH, META_POSTS, READS, taken, tokenRefused, type Asker, type Fetched, type Proposal, type Taken } from "./providers";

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

/** A picture's address, when it is one of Meta's own. `l.php` is Meta's way out to any other address. */
function pictureOf(x: unknown): string | null {
  try {
    const u = new URL(str(x));
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PICTURE_HOSTS.test(u.hostname) && !/^\/l\.php\b/i.test(u.pathname) ? u.href : null;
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

// A Page's own posts. Never who wrote under them or what they said.

const POST = /^\d{1,20}_\d{1,20}$/;
const pageId = (x: string) => (/^\d{1,20}$/.test(x) ? x : fail("invalid", "That isn’t a Page climbOS can read."));
const postId = (x: string) => (POST.test(x) ? x : fail("invalid", "That isn’t a post climbOS can read."));
const pageGone = () => fail("not_found", "That Page isn’t there any more. Pick another one."), postGone = () => fail("not_found", "That post isn’t on the Page any more. Pick another one.");
/** Meta writes a time as seconds or as text such as 2026-12-01T10:00:00+0000. */
function timeOf(x: unknown): number | null {
  const seconds = typeof x === "number" ? x : /^\d+$/.test(str(x)) ? Number(x) : null, at = seconds === null ? Date.parse(str(x).replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) : seconds * 1000;
  return Number.isFinite(at) && at > 0 ? at : null;
}
async function* eachPage(ask: Asker, fields: string): AsyncGenerator<Bag> {
  for (let after: string | undefined, n = 0; n < MOST_PAGES; n++) {
    const body = await get(ask, "me/accounts", { fields, limit: "50", ...(after ? { after } : {}) });
    yield* list(body.data).map(bag);
    after = nextOf(body);
    if (!after) return;
  }
}
export async function pagesOf(ask: Asker): Promise<{ id: string; name: string }[]> {
  const out = new Map<string, { id: string; name: string }>();
  for await (const p of eachPage(ask, "id,name")) { const id = str(p.id); if (/^\d{1,20}$/.test(id)) out.set(id, { id, name: short(p.name, 100) || `Page ${id}` }); }
  return [...out.values()];
}
/** Asks as a Page. Its token lives in this function's answer alone, for one action: it is never stored, returned to anyone or put in an address. */
async function asPage(ask: Asker, page: string): Promise<{ name: string; ask: Asker }> {
  pageId(page);
  const closed = () => fail("no_access", "This connection can’t open that Page. Pick another Page, or connect Meta again as someone who runs it.");
  for await (const p of eachPage(ask, "id,name,access_token")) if (p.id === page) {
    const token = str(p.access_token);
    if (!token) return closed();
    return { name: short(p.name, 100), ask: async (url, init) => {
      const r = await ask(url, { ...init, token }), code = codeOf(r.json);
      // The connection's own token has just worked, so it is the Page that is closed to this person.
      return tokenRefused("meta", r.status, code) || r.status === 403 || /^(10|2\d\d)$/.test(code) ? closed() : r;
    } };
  }
  return pageGone();
}
export async function postsOf(ask: Asker, page: string, after?: string): Promise<{ items: { id: string; text: string; at: number }[]; next?: string }> {
  pageId(page);
  if (after !== undefined && !CURSOR.test(after)) fail("invalid", "That isn’t a place in the list.");
  const body = await get((await asPage(ask, page)).ask, `${page}/posts`, { fields: "message,created_time,full_picture", limit: "25", ...(after ? { after } : {}) }, pageGone), next = nextOf(body);
  const items = list(body.data).map(bag).flatMap((p) => { const id = str(p.id), at = timeOf(p.created_time); return POST.test(id) && at !== null ? [{ id, text: short(p.message, 80), at }] : []; });
  return { items, ...(next ? { next } : {}) };
}
/** One post as the social post form takes it. */
export async function readPost(ask: Asker, page: string, post: string): Promise<Pick<Taken, "text" | "fields" | "pictures" | "notes">> {
  const path = postId(post), as = await asPage(ask, page), row = await get(as.ask, path, { fields: "message,full_picture,status_type" }, postGone);
  const text = manyLines(row.message), kept = cut(text, MOST_TEXT), shown = str(row.full_picture), picture = pictureOf(shown), isVideo = /video/i.test(str(row.status_type)), notes: string[] = [];
  if (!text && !shown) fail("invalid", "That post has no words or pictures to import.");
  if (!text) notes.push("This post has no words.");
  if (kept !== text) notes.push("The text was over 5,000 characters, so it was cut short.");
  if (isVideo) notes.push(picture ? "This post is a video. Its still picture was imported. Upload the video to test its opening." : "This post is a video. Upload the video to test it.");
  else if (!picture) notes.push(shown ? "Its picture couldn’t be imported." : "This post has no picture.");
  return { ...(kept ? { text: kept } : {}), fields: as.name ? { name: as.name } : {}, pictures: picture ? [picture] : [], notes };
}
/** How a post did. Meta counts one from the day it went out, never for chosen days. `post_impressions` was retired in November 2025; `post_media_view` took its place. */
export async function postResults(ask: Asker, page: string, post: string): Promise<Fetched> {
  const path = postId(post), as = await asPage(ask, page), out = timeOf((await get(as.ask, path, { fields: "created_time" }, postGone)).created_time);
  if (out === null) return fail("offline", "Meta couldn’t be read just now. Try again in a minute.");
  const rows = list((await get(as.ask, `${path}/insights`, { metric: "post_media_view,post_clicks" }, postGone)).data).map(bag), of = (name: string) => countOf(bag(list(rows.find((r) => r.name === name)?.values)[0]).value);
  const shown = of("post_media_view"), clicks = of("post_clicks"), day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const notes = missing("meta", [["times it was shown", shown], ["clicks there were", clicks]], "this post");
  if (clicks !== null) notes.push(shown !== null && clicks > shown ? "More clicks than times shown were counted, so there is no engagement rate." : "Engagements are clicks anywhere on the post. Likes, comments and shares aren’t counted.");
  return { from: day(out), to: day(Date.now()), proposals: rate("engagementRate", clicks, shown, 100, "times shown"), notes: [...notes, "Meta counts a post from the day it went out until now, whichever days you choose. Days are in UTC."] };
}

const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, named = v.array(v.object({ id: v.string(), name: v.string() }));
type At = Parameters<typeof withToken>[1];

/** Counts one request to Meta against the team's five minutes, before it is sent. */
export const count = internalMutation({
  args: { team: v.id("teams") }, returns: v.null(),
  handler: async (ctx, { team }) => { await limit(ctx, `meta:${team}`, PER_FIVE_MINUTES, 5 * MINUTE, "Meta has answered enough requests for now. Try again in a few minutes."); return null; },
});
/** Asks as the connection, for someone who may use it. */
async function asker(ctx: ActionCtx, a: Omit<At, "provider">, posts = false): Promise<Asker> {
  const { ask, row } = await withToken(ctx, { token: a.token, team: a.team, id: a.id, provider: "meta" });
  if (posts && !META_POSTS.every((s) => row.scopes.includes(s))) fail("no_posts", "Connect Meta again with Page posts ticked.");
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
/** For an ad, or for a post by its `<page>_<number>` id. `page` is the Page a post is on; without it, the one its id starts with. */
export const results = internalAction({
  args: { ...at, ad: v.string(), page: v.optional(v.string()), days: v.union(v.literal(7), v.literal(14), v.literal(30), v.literal(90)) }, returns: fetched,
  handler: async (ctx, a): Promise<Fetched> => {
    if (POST.test(a.ad)) return await postResults(await asker(ctx, a, true), a.page ?? a.ad.split("_")[0]!, a.ad);
    const by = await asker(ctx, a), { from, to, note } = daysBack(a.days, await zoneOf(by, a.ad)), n = await numbersOf(by, a.ad, from, to);
    const notes = missing("meta", [["times it was shown", n.shown], ["link clicks there were", n.clicks], ["engagements there were", n.engaged]]);
    if (n.engaged !== null) notes.push(n.shown !== null && n.engaged > n.shown ? "More engagements than times shown were counted, so there is no engagement rate." : "Engagements are Meta’s own count, which includes link clicks.");
    return { from, to, proposals: proposals(n), notes: [...notes, note] };
  },
});
export const pages = internalAction({ args: at, returns: named, handler: async (ctx, a): Promise<{ id: string; name: string }[]> => await pagesOf(await asker(ctx, a, true)) });
export const posts = internalAction({
  args: { ...at, page: v.string(), after: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), text: v.string(), at: v.number() })), next: v.optional(v.string()) }),
  handler: async (ctx, a): ReturnType<typeof postsOf> => await postsOf(await asker(ctx, a, true), a.page, a.after),
});
export const takePost = internalAction({
  args: { ...at, page: v.string(), post: v.string() }, returns: taken,
  handler: async (ctx, a): Promise<Taken> => ({ ...(await readPost(await asker(ctx, a, true), a.page, a.post)), files: [], origin: { provider: "meta", connection: a.id, account: a.page, item: a.post } }),
});
