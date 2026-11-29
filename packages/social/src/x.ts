// X: API v2. POST /2/tweets with an OAuth 2.0 user token (scopes tweet.write,
// users.read, media.write, offline.access). Images go up through the v2
// simple media upload first; a video through the chunked upload (initialize,
// append, finalize, then STATUS until it is processed); alt text through the
// media metadata endpoint.
//
// checked 2026-11-29 against https://docs.x.com/x-api/media/upload-media,
// https://docs.x.com/x-api/media/quickstart/media-upload-chunked,
// https://docs.x.com/x-api/media/create-media-metadata and
// https://docs.x.com/x-api/posts/create-post

import type { PublisherDeps, XCredentials } from "./credentials";
import { check, defaultSleep, download, json, multipart, openMedia } from "./http";
import { RULES } from "./rules";
import { PublishError, UNKNOWN_POST_ID, type Publisher } from "./types";
import { mediaKind, validatePost, type Media } from "./validate";

const API = "https://api.x.com";
/** The docs ask for chunks of 5 MB or less (the server takes up to 8 MB). */
export const X_CHUNK_BYTES = 4 * 1024 * 1024;

type Processing = { state?: "pending" | "in_progress" | "succeeded" | "failed"; check_after_secs?: number; error?: { message?: string } };
type MediaData = { data?: { id?: string; processing_info?: Processing } };

export function xPublisher(creds: XCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const auth = { authorization: `Bearer ${creds.accessToken}` };

  async function uploadImage(m: Media, i: number): Promise<string> {
    const lim = RULES.x.image;
    const file = await download("x", "X", f, m.url, Math.max(lim.maxBytes!, lim.maxGifBytes ?? 0), "image");
    const gif = file.type === "image/gif";
    // multipart "media" plus "media_category"; the schema takes no other fields.
    const { body, contentType } = multipart(
      { media_category: gif ? "tweet_gif" : "tweet_image" },
      { name: "media", filename: `image-${i + 1}`, type: file.type, bytes: file.bytes },
    );
    const up = await json<MediaData>("x", "X", await f(`${API}/2/media/upload`, { method: "POST", headers: { ...auth, "content-type": contentType }, body }));
    const id = up.data?.id;
    if (!id) throw new PublishError("x", "X didn't return an id for the uploaded image.");
    if (up.data?.processing_info) await waitProcessed(id, up.data.processing_info);
    return id;
  }

  async function uploadVideo(m: Media): Promise<string> {
    // The size comes from a one-byte Range request; each chunk is fetched just before it is sent.
    const file = await openMedia("x", "X", f, m.url, RULES.x.video.maxBytes!, "video");
    const type = file.type.startsWith("video/") ? file.type : m.mime ?? "video/mp4";
    const init = await json<MediaData>(
      "x",
      "X",
      await f(`${API}/2/media/upload/initialize`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ media_type: type, total_bytes: file.total, media_category: "tweet_video" }),
      }),
    );
    const id = init.data?.id;
    if (!id) throw new PublishError("x", "X didn't return an id for the video upload.");
    for (let at = 0, segment = 0; at < file.total; at += X_CHUNK_BYTES, segment++) {
      const bytes = await file.read(at, Math.min(at + X_CHUNK_BYTES, file.total) - 1);
      const { body, contentType } = multipart(
        { segment_index: String(segment) },
        { name: "media", filename: `video-part-${segment}`, type: "application/octet-stream", bytes },
      );
      await check("x", "X", await f(`${API}/2/media/upload/${encodeURIComponent(id)}/append`, { method: "POST", headers: { ...auth, "content-type": contentType }, body }));
    }
    const fin = await json<MediaData>("x", "X", await f(`${API}/2/media/upload/${encodeURIComponent(id)}/finalize`, { method: "POST", headers: auth }));
    if (fin.data?.processing_info) await waitProcessed(id, fin.data.processing_info);
    return id;
  }

  /** Polls STATUS until X has processed the media (no processing_info means it is ready). */
  async function waitProcessed(id: string, first: Processing) {
    let info: Processing | undefined = first;
    for (let i = 0; info && i < 120; i++) {
      if (info.state === "succeeded") return;
      if (info.state === "failed") throw new PublishError("x", `X couldn't process the media${info.error?.message ? `: ${info.error.message}` : "."}`);
      await sleep(Math.min(Math.max(info.check_after_secs ?? 5, 1), 60) * 1000);
      const status = await json<MediaData>("x", "X", await f(`${API}/2/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, { method: "GET", headers: auth }));
      info = status.data?.processing_info;
    }
    if (info) throw new PublishError("x", "X is still processing the media. It will be tried again.");
  }

  return {
    network: "x",
    async publish(post) {
      const media = post.media ?? [];
      const errors = validatePost(post.text, "x", media).filter((p) => p.severity === "error");
      if (errors.length) throw new PublishError("x", errors.map((e) => e.message).join(" "));

      const mediaIds: string[] = [];
      for (const [i, m] of media.entries()) {
        const video = mediaKind(m) === "video";
        const id = video ? await uploadVideo(m) : await uploadImage(m, i);
        if (m.altText && !video) {
          await check(
            "x",
            "X",
            await f(`${API}/2/media/metadata`, {
              method: "POST",
              headers: { ...auth, "content-type": "application/json" },
              body: JSON.stringify({ id, metadata: { alt_text: { text: m.altText.slice(0, RULES.x.maxAltText) } } }),
            }),
          );
        }
        mediaIds.push(id);
      }

      const body: Record<string, unknown> = { text: post.text };
      if (mediaIds.length) body.media = { media_ids: mediaIds };
      const res = await check(
        "x",
        "X",
        await f(`${API}/2/tweets`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }),
      );
      // X took the post (2xx). If it doesn't say which one, it still went out: never post it again.
      const created = (await res.json().catch(() => ({}))) as { data?: { id?: string } } | null;
      const id = created?.data?.id;
      if (!id) return { network: "x", id: UNKNOWN_POST_ID, idUnknown: true, ...(creds.username ? { url: `https://x.com/${creds.username}` } : {}) };
      const url = creds.username ? `https://x.com/${creds.username}/status/${id}` : `https://x.com/i/web/status/${id}`;
      return { network: "x", id, url };
    },
  };
}
