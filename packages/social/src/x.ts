// X: API v2. POST /2/tweets with an OAuth 2.0 user token (scopes tweet.write,
// users.read, media.write, offline.access). Images go up through the v2 media
// upload endpoint first; alt text through the media metadata endpoint.
//
// Docs: docs.x.com/x-api/posts/creation-of-a-post, docs.x.com/x-api/media

import type { PublisherDeps, XCredentials } from "./credentials";
import { check, download, json, multipart } from "./http";
import { PublishError, type Publisher } from "./types";
import { mediaKind, validatePost } from "./validate";

const API = "https://api.x.com";
const MAX_IMAGE_BYTES = 5_000_000;

export function xPublisher(creds: XCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const auth = { authorization: `Bearer ${creds.accessToken}` };

  return {
    network: "x",
    async publish(post) {
      const media = post.media ?? [];
      const errors = validatePost(post.text, "x", media).filter((p) => p.severity === "error");
      if (errors.length) throw new PublishError("x", errors.map((e) => e.message).join(" "));
      if (media.some((m) => mediaKind(m) === "video")) throw new PublishError("x", "Posting videos to X isn't supported yet.");

      const mediaIds: string[] = [];
      for (const [i, m] of media.entries()) {
        const file = await download("x", "X", f, m.url, MAX_IMAGE_BYTES);
        // verify: v2 simple upload takes multipart "media" plus "media_category"; the id is in data.id.
        const { body, contentType } = multipart(
          { media_category: "tweet_image", media_type: file.type },
          { name: "media", filename: `image-${i + 1}`, type: file.type, bytes: file.bytes },
        );
        const up = await json<{ data?: { id?: string }; media_id_string?: string }>(
          "x",
          "X",
          await f(`${API}/2/media/upload`, { method: "POST", headers: { ...auth, "content-type": contentType }, body }),
        );
        const id = up.data?.id ?? up.media_id_string;
        if (!id) throw new PublishError("x", "X didn't return an id for the uploaded image.");
        if (m.altText) {
          // verify: alt text endpoint and body shape (max 1,000 characters).
          await check(
            "x",
            "X",
            await f(`${API}/2/media/metadata`, {
              method: "POST",
              headers: { ...auth, "content-type": "application/json" },
              body: JSON.stringify({ id, metadata: { alt_text: { text: m.altText.slice(0, 1000) } } }),
            }),
          );
        }
        mediaIds.push(id);
      }

      const body: Record<string, unknown> = { text: post.text };
      if (mediaIds.length) body.media = { media_ids: mediaIds };
      const created = await json<{ data?: { id?: string } }>(
        "x",
        "X",
        await f(`${API}/2/tweets`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }),
      );
      const id = created.data?.id;
      if (!id) throw new PublishError("x", "X didn't say which post it created.");
      const url = creds.username ? `https://x.com/${creds.username}/status/${id}` : `https://x.com/i/web/status/${id}`;
      return { network: "x", id, url };
    },
  };
}
