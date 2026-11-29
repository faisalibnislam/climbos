// LinkedIn: the versioned Posts API (POST /rest/posts), with images through
// the Images API (initializeUpload, then PUT the bytes). Posts as a member
// (urn:li:person, scope w_member_social) or a Page the member administers
// (urn:li:organization, scope w_organization_social).
//
// Docs: learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api

import type { LinkedInCredentials, PublisherDeps } from "./credentials";
import { download, json, check } from "./http";
import { findHashtags } from "./text";
import { PublishError, type Publisher } from "./types";
import { mediaKind, validatePost } from "./validate";

const API = "https://api.linkedin.com";
// verify: LinkedIn retires each monthly version about a year after release; bump this when it's sunset.
export const LINKEDIN_VERSION = "202510";
const MAX_IMAGE_BYTES = 36_000_000; // verify: LinkedIn's image limit (36,152,320 pixels; files well under this are fine)

// Characters LinkedIn's "little text" format reserves; they must be escaped
// or the API rejects or mangles the post.
const RESERVED = /[\\|{}@[\]()<>#*_~]/g;

/** The post text in LinkedIn's commentary format: reserved characters escaped, hashtags as hashtag templates. */
export function linkedinCommentary(text: string): string {
  const tags = findHashtags(text);
  let out = "";
  let at = 0;
  for (const t of tags) {
    out += text.slice(at, t.start).replace(RESERVED, (c) => `\\${c}`);
    out += `{hashtag|\\#|${t.value.slice(1)}}`;
    at = t.end;
  }
  return out + text.slice(at).replace(RESERVED, (c) => `\\${c}`);
}

export function linkedinPublisher(creds: LinkedInCredentials, deps: PublisherDeps): Publisher {
  const f = deps.fetch;
  const headers = (extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${creds.accessToken}`,
    "linkedin-version": LINKEDIN_VERSION,
    "x-restli-protocol-version": "2.0.0",
    ...extra,
  });

  return {
    network: "linkedin",
    async publish(post) {
      const media = post.media ?? [];
      const errors = validatePost(post.text, "linkedin", media).filter((p) => p.severity === "error");
      if (errors.length) throw new PublishError("linkedin", errors.map((e) => e.message).join(" "));
      if (media.some((m) => mediaKind(m) === "video")) throw new PublishError("linkedin", "Posting videos to LinkedIn isn't supported yet.");

      const images: { id: string; altText?: string }[] = [];
      for (const m of media) {
        const file = await download("linkedin", "LinkedIn", f, m.url, MAX_IMAGE_BYTES);
        const init = await json<{ value: { uploadUrl: string; image: string } }>(
          "linkedin",
          "LinkedIn",
          await f(`${API}/rest/images?action=initializeUpload`, {
            method: "POST",
            headers: headers({ "content-type": "application/json" }),
            body: JSON.stringify({ initializeUploadRequest: { owner: creds.author } }),
          }),
        );
        await check(
          "linkedin",
          "LinkedIn",
          await f(init.value.uploadUrl, { method: "PUT", headers: { authorization: `Bearer ${creds.accessToken}`, "content-type": file.type }, body: file.bytes }),
        );
        images.push({ id: init.value.image, ...(m.altText ? { altText: m.altText.slice(0, 4086) } : {}) });
      }

      const body: Record<string, unknown> = {
        author: creds.author,
        commentary: linkedinCommentary(post.text),
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      };
      if (images.length === 1) body.content = { media: images[0] };
      else if (images.length > 1) body.content = { multiImage: { images } };

      const res = await check(
        "linkedin",
        "LinkedIn",
        await f(`${API}/rest/posts`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify(body) }),
      );
      // The new post's URN comes back in a header, not the body.
      const id = res.headers.get("x-restli-id") ?? res.headers.get("x-linkedin-id");
      if (!id) throw new PublishError("linkedin", "LinkedIn didn't say which post it created.");
      return { network: "linkedin", id, url: `https://www.linkedin.com/feed/update/${id}/` };
    },
  };
}
