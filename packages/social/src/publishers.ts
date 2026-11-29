// Publishers: the one place a post leaves climbOS for a social network.
//
// Bluesky (AT Protocol HTTP API: createSession, then createRecord, with link,
// hashtag and mention facets, images via uploadBlob and a video through the
// video service, video.bsky.app) lives here;
// LinkedIn, X and Meta (Facebook, Instagram, Threads) have their own modules.
// Without stored credentials a network gets a publisher that throws
// NotConnectedError. Nothing in this package
// decides *whether* to post: callers must only publish content an owner or
// editor approved (see request_content_publish in the content migration).
//
// fetch is always injected, so tests use a fake and no code path reaches a
// real account by accident.

import type { Network } from "./rules";
import { findHashtags, findLinks, findMentions, utf8Length } from "./text";
import { mediaKind, validatePost } from "./validate";
import { NotConnectedError, PublishError, type FetchLike, type Publisher } from "./types";
import { defaultSleep } from "./http";
import { RULES } from "./rules";
import type { PublisherDeps, SocialCredentials } from "./credentials";
import { linkedinPublisher } from "./linkedin";
import { xPublisher } from "./x";
import { facebookPublisher, instagramPublisher, threadsPublisher } from "./meta";

export type { FetchLike, FetchResponse, PostInput, PublishResult, Publisher } from "./types";
export { NotConnectedError, PublishError } from "./types";

/** A publisher for a network climbOS can't post to yet. */
export function notConnectedPublisher(network: Network): Publisher {
  return {
    network,
    async publish() {
      throw new NotConnectedError(network);
    },
  };
}

export { facebookPublisher, instagramPublisher, linkedinPublisher, threadsPublisher, xPublisher };

// ---------------------------------------------------------------------------
// Bluesky
// ---------------------------------------------------------------------------

export interface BlueskyOptions {
  /** Handle (ana.bsky.social) or DID. */
  identifier: string;
  /** An app password (Settings → App passwords), never the account password. */
  appPassword: string;
  /** The account's PDS. Defaults to https://bsky.social. */
  service?: string;
  fetch: FetchLike;
  /** For tests. */
  now?: () => Date;
  /** Waits between video processing checks. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: (
    | { $type: "app.bsky.richtext.facet#link"; uri: string }
    | { $type: "app.bsky.richtext.facet#tag"; tag: string }
    | { $type: "app.bsky.richtext.facet#mention"; did: string }
  )[];
}

const byteRange = (text: string, start: number, end: number) => ({
  byteStart: utf8Length(text.slice(0, start)),
  byteEnd: utf8Length(text.slice(0, end)),
});

/**
 * Rich-text facets for a Bluesky post. Links and hashtags are found in the
 * text; mentions are included only for handles `resolve` turns into a DID.
 */
export async function blueskyFacets(text: string, resolve?: (handle: string) => Promise<string | null>): Promise<Facet[]> {
  const facets: Facet[] = [];
  for (const l of findLinks(text)) {
    const uri = /^https?:\/\//i.test(l.value) ? l.value : `https://${l.value}`;
    facets.push({ index: byteRange(text, l.start, l.end), features: [{ $type: "app.bsky.richtext.facet#link", uri }] });
  }
  for (const t of findHashtags(text)) {
    facets.push({ index: byteRange(text, t.start, t.end), features: [{ $type: "app.bsky.richtext.facet#tag", tag: t.value.slice(1) }] });
  }
  if (resolve) {
    for (const m of findMentions(text)) {
      const handle = m.value.slice(1);
      if (!handle.includes(".")) continue; // Bluesky handles are domains
      const did = await resolve(handle);
      if (did) facets.push({ index: byteRange(text, m.start, m.end), features: [{ $type: "app.bsky.richtext.facet#mention", did }] });
    }
  }
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

// checked 2026-11-29 against https://bsky.network/docs/about-bluesky-content/video (video upload
// tutorial, formerly docs.bsky.app) and the app.bsky.video lexicons in
// https://github.com/bluesky-social/atproto/tree/main/packages/api/lexicons/app/bsky/video
export const BLUESKY_VIDEO_SERVICE = "https://video.bsky.app";

type JobStatus = { jobId?: string; state?: string; blob?: unknown; error?: string; message?: string };

/** The account's PDS host from the DID document createSession returns, for the video service token's audience. */
function pdsHost(didDoc: unknown, fallback: string): string {
  const services = (didDoc as { service?: { id?: string; type?: string; serviceEndpoint?: string }[] } | undefined)?.service ?? [];
  const pds = services.find((s) => s.id === "#atproto_pds" || s.id?.endsWith("#atproto_pds") || s.type === "AtprotoPersonalDataServer");
  const endpoint = typeof pds?.serviceEndpoint === "string" ? pds.serviceEndpoint : fallback;
  return endpoint.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
}

export function blueskyPublisher(options: BlueskyOptions): Publisher {
  const service = (options.service ?? "https://bsky.social").replace(/\/+$/, "");
  const f = options.fetch;
  const now = options.now ?? (() => new Date());

  async function call<T>(path: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array }): Promise<T> {
    const res = await f(`${service}/xrpc/${path}`, init);
    if (!res.ok) {
      let detail = "";
      try {
        const body = (await res.json()) as { message?: string; error?: string };
        detail = body.message ?? body.error ?? "";
      } catch {
        // No JSON body.
      }
      const why = res.status === 401 ? "Bluesky didn't accept the handle or app password." : `Bluesky said no (${res.status})${detail ? `: ${detail}` : "."}`;
      throw new PublishError("bluesky", why, res.status);
    }
    return (await res.json()) as T;
  }

  return {
    network: "bluesky",
    async publish(post) {
      const media = post.media ?? [];
      const errors = validatePost(post.text, "bluesky", media).filter((p) => p.severity === "error");
      if (errors.length) throw new PublishError("bluesky", errors.map((e) => e.message).join(" "));
      const sleep = options.sleep ?? defaultSleep;

      const session = await call<{ accessJwt: string; did: string; handle: string; didDoc?: unknown }>("com.atproto.server.createSession", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: options.identifier, password: options.appPassword }),
      });
      const auth = { authorization: `Bearer ${session.accessJwt}` };

      const resolve = async (handle: string) => {
        try {
          const r = await call<{ did: string }>(`com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`, { method: "GET", headers: auth });
          return r.did ?? null;
        } catch {
          return null;
        }
      };

      const download = async (url: string, maxBytes: number, what: string) => {
        const res = await f(url, { method: "GET" });
        if (!res.ok) throw new PublishError("bluesky", `Couldn't download the ${what} ${url} (${res.status}).`, res.status);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength > maxBytes) throw new PublishError("bluesky", `Bluesky ${what}s must be ${Math.round(maxBytes / 1_000_000)} MB or smaller.`);
        return { bytes, type: res.headers.get("content-type")?.split(";")[0]?.trim() || undefined };
      };

      let embed: Record<string, unknown> | undefined;
      const video = media.find((m) => mediaKind(m) === "video");
      if (video) {
        const file = await download(video.url, RULES.bluesky.video.maxBytes!, "video");
        // A service token for the PDS, scoped to uploadBlob: the video service uploads the processed blob there for us.
        const host = pdsHost(session.didDoc, service);
        const exp = Math.floor(now().getTime() / 1000) + 30 * 60;
        const token = await call<{ token: string }>(
          `com.atproto.server.getServiceAuth?aud=${encodeURIComponent(`did:web:${host}`)}&lxm=com.atproto.repo.uploadBlob&exp=${exp}`,
          { method: "GET", headers: auth },
        );
        const up = await f(`${BLUESKY_VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo?did=${encodeURIComponent(session.did)}&name=${encodeURIComponent(`video-${exp}.mp4`)}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.token}`, "content-type": "video/mp4" },
          body: file.bytes,
        });
        // A video Bluesky has seen before comes back as an error that still carries the job (and often the blob).
        let job = ((await up.json().catch(() => ({}))) as { jobStatus?: JobStatus } & JobStatus).jobStatus ?? {};
        if (!up.ok && !job.jobId && !job.blob) throw new PublishError("bluesky", `Bluesky didn't take the video (${up.status}).`, up.status);
        for (let i = 0; !job.blob && i < 180; i++) {
          if (job.state === "JOB_STATE_FAILED") throw new PublishError("bluesky", `Bluesky couldn't process the video${job.error ? `: ${job.error}` : "."}`);
          if (!job.jobId) throw new PublishError("bluesky", "Bluesky didn't say how the video upload went.");
          await sleep(2000);
          // The docs poll without auth; the PDS token stays with the PDS.
          const res = await f(`${BLUESKY_VIDEO_SERVICE}/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(job.jobId)}`, { method: "GET" });
          const body = ((await res.json().catch(() => ({}))) as { jobStatus?: JobStatus }).jobStatus;
          if (body) job = { ...body, jobId: body.jobId ?? job.jobId };
        }
        if (!job.blob) throw new PublishError("bluesky", "Bluesky is still processing the video. It will be tried again.");
        embed = { $type: "app.bsky.embed.video", video: job.blob, ...(video.altText ? { alt: video.altText } : {}) };
        if (video.width && video.height) embed.aspectRatio = { width: Math.round(video.width), height: Math.round(video.height) };
      } else if (media.length) {
        const images: Record<string, unknown>[] = [];
        for (const m of media) {
          const file = await download(m.url, RULES.bluesky.image.maxBytes!, "image");
          const uploaded = await call<{ blob: unknown }>("com.atproto.repo.uploadBlob", {
            method: "POST",
            headers: { ...auth, "content-type": file.type ?? m.mime ?? "image/jpeg" },
            body: file.bytes,
          });
          images.push({
            alt: m.altText ?? "",
            image: uploaded.blob,
            ...(m.width && m.height ? { aspectRatio: { width: Math.round(m.width), height: Math.round(m.height) } } : {}),
          });
        }
        embed = { $type: "app.bsky.embed.images", images };
      }

      const facets = await blueskyFacets(post.text, resolve);
      const record: Record<string, unknown> = {
        $type: "app.bsky.feed.post",
        text: post.text,
        createdAt: now().toISOString(),
      };
      if (facets.length) record.facets = facets;
      if (post.langs?.length) record.langs = post.langs;
      if (embed) record.embed = embed;

      const created = await call<{ uri: string; cid: string }>("com.atproto.repo.createRecord", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ repo: session.did, collection: "app.bsky.feed.post", record }),
      });
      const rkey = created.uri.split("/").pop();
      return { network: "bluesky", id: created.uri, url: rkey ? `https://bsky.app/profile/${session.handle}/post/${rkey}` : undefined };
    },
  };
}

/** The publisher for a network. Bluesky needs credentials; the rest aren't connected yet. */
export function publisherFor(network: Network, bluesky?: BlueskyOptions): Publisher {
  if (network === "bluesky" && bluesky) return blueskyPublisher(bluesky);
  return notConnectedPublisher(network);
}

/** The publisher for stored credentials (see credentials.ts). */
export function publisherFromCredentials(creds: SocialCredentials, deps: PublisherDeps): Publisher {
  switch (creds.network) {
    case "bluesky":
      return blueskyPublisher({ identifier: creds.identifier, appPassword: creds.appPassword, service: creds.service, fetch: deps.fetch, now: deps.now, sleep: deps.sleep });
    case "linkedin":
      return linkedinPublisher(creds, deps);
    case "x":
      return xPublisher(creds, deps);
    case "facebook":
      return facebookPublisher(creds, deps);
    case "instagram":
      return instagramPublisher(creds, deps);
    case "threads":
      return threadsPublisher(creds, deps);
  }
}
