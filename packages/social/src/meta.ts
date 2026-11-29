// Meta: Facebook Pages and Instagram (professional accounts linked to a Page)
// through the Graph API, and Threads through the Threads API. Media is passed
// by public URL (the networks fetch it themselves), so files must be on
// https links Meta can reach.
//
// Docs: developers.facebook.com/docs/graph-api/reference/page/photos,
//       developers.facebook.com/docs/graph-api/reference/page/videos,
//       developers.facebook.com/docs/instagram-platform/content-publishing,
//       developers.facebook.com/docs/threads/posts
//
// Signed links to climbOS storage last hours, which covers Meta fetching them
// while it processes a container.

import type { FacebookCredentials, InstagramCredentials, PublisherDeps, ThreadsCredentials } from "./credentials";
import { check, defaultSleep, form, json, query } from "./http";
import { findLinks } from "./text";
import { PublishError, UNKNOWN_POST_ID, type FetchLike, type Publisher, type PublishResult } from "./types";
import { mediaKind, validatePost, type Media } from "./validate";
import type { Network } from "./rules";

// checked 2026-11-29 against https://developers.facebook.com/docs/graph-api/changelog: v27.0 is the
// latest (2026-11-04); versions last about two years (v25.0 until 2028-07-29). Bump before it ends.
export const GRAPH_VERSION = "v27.0";
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
// checked 2026-11-29 against https://developers.facebook.com/docs/threads/overview: still v1.0; the docs
// now show graph.threads.com and say requests can go to graph.threads.com or graph.threads.net.
export const THREADS_GRAPH = "https://graph.threads.net/v1.0";

const LABEL: Record<"facebook" | "instagram" | "threads", string> = { facebook: "Facebook", instagram: "Instagram", threads: "Threads" };

function poster(network: "facebook" | "instagram" | "threads", f: FetchLike) {
  return async <T>(url: string, params: Record<string, string | number | boolean | undefined>) =>
    json<T>(network, LABEL[network], await f(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(params) }));
}

/**
 * The call that makes the post visible. A 2xx means it went out even when
 * the body has no id (or isn't JSON), so that reads as "published, id
 * unknown", never as a failure to retry.
 */
function finalPoster(network: "facebook" | "instagram" | "threads", f: FetchLike) {
  return async <T extends Record<string, unknown>>(url: string, params: Record<string, string | number | boolean | undefined>): Promise<Partial<T>> => {
    const res = await check(network, LABEL[network], await f(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(params) }));
    const body = (await res.json().catch(() => null)) as Partial<T> | null;
    return body && typeof body === "object" ? body : {};
  };
}

const unknownId = (network: Network): PublishResult => ({ network, id: UNKNOWN_POST_ID, idUnknown: true });
const idOf = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function checkPost(network: Network, text: string, media: Media[]) {
  const errors = validatePost(text, network, media).filter((p) => p.severity === "error");
  if (errors.length) throw new PublishError(network, errors.map((e) => e.message).join(" "));
}

/** A best-effort permalink lookup; posting already succeeded, so failures here are ignored. */
async function permalink(f: FetchLike, url: string): Promise<string | undefined> {
  try {
    const res = await f(url, { method: "GET" });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { permalink?: string; permalink_url?: string };
    return body.permalink ?? body.permalink_url;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Facebook Page
// ---------------------------------------------------------------------------

export function facebookPublisher(creds: FacebookCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const post = poster("facebook", f);
  const final = finalPoster("facebook", f);
  const token = creds.pageAccessToken;
  const page = `${GRAPH}/${encodeURIComponent(creds.pageId)}`;

  return {
    network: "facebook",
    async publish(input) {
      const media = input.media ?? [];
      checkPost("facebook", input.text, media);
      const videos = media.filter((m) => mediaKind(m) === "video");
      let id: string | undefined;

      if (videos.length) {
        const v = await final<{ id: string }>(`${page}/videos`, { file_url: videos[0]!.url, description: input.text, access_token: token });
        id = idOf(v.id);
      } else if (media.length === 1) {
        // checked 2026-11-29 against https://developers.facebook.com/docs/graph-api/reference/page/photos: alt_text_custom is the photo's alt text.
        const p = await final<{ id: string; post_id?: string }>(`${page}/photos`, {
          url: media[0]!.url,
          caption: input.text,
          alt_text_custom: media[0]!.altText || undefined,
          access_token: token,
        });
        id = idOf(p.post_id) ?? idOf(p.id);
      } else {
        const params: Record<string, string | undefined> = { message: input.text, access_token: token };
        for (const [i, m] of media.entries()) {
          const p = await post<{ id: string }>(`${page}/photos`, { url: m.url, published: false, alt_text_custom: m.altText || undefined, access_token: token });
          params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: p.id });
        }
        if (!media.length) {
          const link = findLinks(input.text)[0]?.value;
          if (link) params.link = /^https?:\/\//i.test(link) ? link : `https://${link}`;
        }
        const p = await final<{ id: string }>(`${page}/feed`, params);
        id = idOf(p.id);
      }
      if (!id) return unknownId("facebook");
      const url = (await permalink(f, `${GRAPH}/${encodeURIComponent(id)}${query({ fields: "permalink_url", access_token: token })}`)) ?? `https://www.facebook.com/${id}`;
      return { network: "facebook", id, url };
    },
  };
}

// ---------------------------------------------------------------------------
// Instagram and Threads share the container flow: create a media container,
// wait until it is processed, then publish it.
// ---------------------------------------------------------------------------

type Waiter = { statusUrl: (id: string) => string; field: "status_code" | "status" };

async function waitReady(network: "instagram" | "threads", f: FetchLike, sleep: (ms: number) => Promise<void>, id: string, w: Waiter, video: boolean) {
  // The docs suggest checking about once a minute for up to five minutes; videos get that long.
  const tries = video ? 60 : 30;
  for (let i = 0; i < tries; i++) {
    const res = await f(w.statusUrl(id), { method: "GET" });
    const body = res.ok ? ((await res.json()) as Record<string, string | undefined>) : {};
    const status = body[w.field];
    if (status === "FINISHED" || status === "PUBLISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new PublishError(network, `${LABEL[network]} couldn't process the media${body.error_message ? `: ${body.error_message}` : "."}`);
    }
    // No status field yet (or IN_PROGRESS): wait and ask again.
    await sleep(video ? 5000 : 2000);
  }
  throw new PublishError(network, `${LABEL[network]} is still processing the media. It will be tried again.`);
}

export function instagramPublisher(creds: InstagramCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const post = poster("instagram", f);
  const final = finalPoster("instagram", f);
  const token = creds.accessToken;
  const user = `${GRAPH}/${encodeURIComponent(creds.igUserId)}`;
  const waiter: Waiter = { statusUrl: (id) => `${GRAPH}/${encodeURIComponent(id)}${query({ fields: "status_code", access_token: token })}`, field: "status_code" };

  const item = (m: Media, carousel: boolean, caption?: string) =>
    mediaKind(m) === "video"
      ? { media_type: carousel ? "VIDEO" : "REELS", video_url: m.url, is_carousel_item: carousel || undefined, caption, access_token: token }
      : // checked 2026-11-29 against https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media:
        // alt_text (1,000 characters) works on images and carousel images only, not Reels.
        { image_url: m.url, alt_text: m.altText || undefined, is_carousel_item: carousel || undefined, caption, access_token: token };

  return {
    network: "instagram",
    async publish(input) {
      const media = input.media ?? [];
      checkPost("instagram", input.text, media);
      const hasVideo = media.some((m) => mediaKind(m) === "video");
      let container: string;
      if (media.length === 1) {
        container = (await post<{ id: string }>(`${user}/media`, item(media[0]!, false, input.text))).id;
      } else {
        const children: string[] = [];
        for (const m of media) {
          const c = (await post<{ id: string }>(`${user}/media`, item(m, true))).id;
          await waitReady("instagram", f, sleep, c, waiter, mediaKind(m) === "video");
          children.push(c);
        }
        container = (await post<{ id: string }>(`${user}/media`, { media_type: "CAROUSEL", children: children.join(","), caption: input.text, access_token: token })).id;
      }
      await waitReady("instagram", f, sleep, container, waiter, hasVideo);
      const published = idOf((await final<{ id: string }>(`${user}/media_publish`, { creation_id: container, access_token: token })).id);
      if (!published) return unknownId("instagram");
      const url = await permalink(f, `${GRAPH}/${encodeURIComponent(published)}${query({ fields: "permalink", access_token: token })}`);
      return { network: "instagram", id: published, url };
    },
  };
}

export function threadsPublisher(creds: ThreadsCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const post = poster("threads", f);
  const final = finalPoster("threads", f);
  const token = creds.accessToken;
  const user = `${THREADS_GRAPH}/${encodeURIComponent(creds.userId)}`;
  const waiter: Waiter = { statusUrl: (id) => `${THREADS_GRAPH}/${encodeURIComponent(id)}${query({ fields: "status,error_message", access_token: token })}`, field: "status" };

  const item = (m: Media, carousel: boolean, text?: string) =>
    mediaKind(m) === "video"
      ? { media_type: "VIDEO", video_url: m.url, alt_text: m.altText || undefined, is_carousel_item: carousel || undefined, text, access_token: token }
      : { media_type: "IMAGE", image_url: m.url, alt_text: m.altText || undefined, is_carousel_item: carousel || undefined, text, access_token: token };

  return {
    network: "threads",
    async publish(input) {
      const media = input.media ?? [];
      checkPost("threads", input.text, media);
      const hasVideo = media.some((m) => mediaKind(m) === "video");
      let container: string;
      if (media.length === 0) {
        container = (await post<{ id: string }>(`${user}/threads`, { media_type: "TEXT", text: input.text, access_token: token })).id;
      } else if (media.length === 1) {
        container = (await post<{ id: string }>(`${user}/threads`, item(media[0]!, false, input.text))).id;
      } else {
        const children: string[] = [];
        for (const m of media) {
          const c = (await post<{ id: string }>(`${user}/threads`, item(m, true))).id;
          await waitReady("threads", f, sleep, c, waiter, mediaKind(m) === "video");
          children.push(c);
        }
        container = (await post<{ id: string }>(`${user}/threads`, { media_type: "CAROUSEL", children: children.join(","), text: input.text, access_token: token })).id;
      }
      await waitReady("threads", f, sleep, container, waiter, hasVideo);
      const published = idOf((await final<{ id: string }>(`${user}/threads_publish`, { creation_id: container, access_token: token })).id);
      if (!published) return unknownId("threads");
      const url = await permalink(f, `${THREADS_GRAPH}/${encodeURIComponent(published)}${query({ fields: "permalink", access_token: token })}`);
      return { network: "threads", id: published, url };
    },
  };
}
