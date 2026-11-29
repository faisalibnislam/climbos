// LinkedIn: the versioned Posts API (POST /rest/posts), with images through
// the Images API (initializeUpload, then PUT the bytes) and a video through
// the Videos API (initializeUpload, PUT each part, finalizeUpload, wait until
// it is AVAILABLE). Posts as a member
// (urn:li:person, scope w_member_social) or a Page the member administers
// (urn:li:organization, scope w_organization_social).
//
// Docs: learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api,
//       .../shares/images-api, .../shares/videos-api

import type { LinkedInCredentials, PublisherDeps } from "./credentials";
import { defaultSleep, download, json, check, openMedia } from "./http";
import { RULES } from "./rules";
import { findHashtags } from "./text";
import { PublishError, UNKNOWN_POST_ID, type Publisher } from "./types";
import { mediaKind, validatePost } from "./validate";

const API = "https://api.linkedin.com";
// checked 2026-11-29 against https://learn.microsoft.com/en-us/linkedin/marketing/versioning?view=li-lms-2026-11
// (202611 is the latest; 202510 was sunset on 2026-10-15). Each version is
// sunset about a year after release: 202611 on 2027-11-16. Bump before then.
export const LINKEDIN_VERSION = "202611";
// LinkedIn documents no image file size limit, only fewer than 36,152,320 pixels
// (checked 2026-11-29 against https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api?view=li-lms-2026-11);
// this cap only stops climbOS downloading something absurd.
const MAX_IMAGE_BYTES = 36_000_000;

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

  const sleep = deps.sleep ?? defaultSleep;

  // checked 2026-11-29 against https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-11:
  // parts go to each uploadUrl with no OAuth header, their ETags go back in order to finalizeUpload.
  async function uploadVideo(url: string): Promise<string> {
    // The size comes from a one-byte Range request; each part is fetched just before it is sent.
    const file = await openMedia("linkedin", "LinkedIn", f, url, RULES.linkedin.video.maxBytes!, "video");
    const init = await json<{ value: { video: string; uploadToken?: string; uploadInstructions: { uploadUrl: string; firstByte: number; lastByte: number }[] } }>(
      "linkedin",
      "LinkedIn",
      await f(`${API}/rest/videos?action=initializeUpload`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ initializeUploadRequest: { owner: creds.author, fileSizeBytes: file.total, uploadCaptions: false, uploadThumbnail: false } }),
      }),
    );
    const etags: string[] = [];
    for (const part of init.value.uploadInstructions ?? []) {
      const bytes = await file.read(part.firstByte, part.lastByte);
      const res = await check(
        "linkedin",
        "LinkedIn",
        await f(part.uploadUrl, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes }),
      );
      const etag = res.headers.get("etag");
      if (!etag) throw new PublishError("linkedin", "LinkedIn didn't confirm a part of the video upload.");
      etags.push(etag);
    }
    await check(
      "linkedin",
      "LinkedIn",
      await f(`${API}/rest/videos?action=finalizeUpload`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ finalizeUploadRequest: { video: init.value.video, uploadToken: init.value.uploadToken ?? "", uploadedPartIds: etags } }),
      }),
    );
    // Wait until LinkedIn has processed it. Reading a video back can need more
    // than w_member_social; if LinkedIn won't say, post and let it finish.
    for (let i = 0; i < 60; i++) {
      const res = await f(`${API}/rest/videos/${encodeURIComponent(init.value.video)}`, { method: "GET", headers: headers() });
      if (res.status === 401 || res.status === 403) break;
      const status = res.ok ? ((await res.json()) as { status?: string; processingFailureReason?: string }) : {};
      if (status.status === "AVAILABLE") break;
      if (status.status === "PROCESSING_FAILED") {
        throw new PublishError("linkedin", `LinkedIn couldn't process the video${status.processingFailureReason ? `: ${status.processingFailureReason}` : "."}`);
      }
      if (i === 59) throw new PublishError("linkedin", "LinkedIn is still processing the video. It will be tried again.");
      await sleep(5000);
    }
    return init.value.video;
  }

  return {
    network: "linkedin",
    async publish(post) {
      const media = post.media ?? [];
      const errors = validatePost(post.text, "linkedin", media).filter((p) => p.severity === "error");
      if (errors.length) throw new PublishError("linkedin", errors.map((e) => e.message).join(" "));
      const video = media.find((m) => mediaKind(m) === "video");

      const images: { id: string; altText?: string }[] = [];
      for (const m of video ? [] : media) {
        const file = await download("linkedin", "LinkedIn", f, m.url, MAX_IMAGE_BYTES, "image");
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
      if (video) body.content = { media: { id: await uploadVideo(video.url) } };
      else if (images.length === 1) body.content = { media: images[0] };
      else if (images.length > 1) body.content = { multiImage: { images } };

      const res = await check(
        "linkedin",
        "LinkedIn",
        await f(`${API}/rest/posts`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify(body) }),
      );
      // The new post's URN comes back in a header, not the body. LinkedIn took
      // the post (2xx) even without one: it went out, so never post it again.
      const id = res.headers.get("x-restli-id") ?? res.headers.get("x-linkedin-id");
      if (!id) return { network: "linkedin", id: UNKNOWN_POST_ID, idUnknown: true };
      return { network: "linkedin", id, url: `https://www.linkedin.com/feed/update/${id}/` };
    },
  };
}
