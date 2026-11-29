// Publishers: the one place a post leaves Climbos for a social network.
//
// Only Bluesky is implemented (AT Protocol HTTP API: createSession, then
// createRecord, with link, hashtag and mention facets and optional images via
// uploadBlob). Every other network is a stub that throws NotConnectedError
// until Climbos has an approved app with that network. Nothing in this package
// decides *whether* to post: callers must only publish content an owner or
// editor approved (see request_content_publish in the content migration).
//
// fetch is always injected, so tests use a fake and no code path reaches a
// real account by accident.

import { RULES, type Network } from "./rules";
import { findHashtags, findLinks, findMentions, utf8Length } from "./text";
import { mediaKind, validatePost, type Media } from "./validate";

export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array },
) => Promise<FetchResponse>;

export interface PostInput {
  text: string;
  media?: Media[];
  /** BCP-47 language tags, e.g. ["en"]. */
  langs?: string[];
}

export interface PublishResult {
  network: Network;
  /** The network's id for the post (an at:// URI on Bluesky). */
  id: string;
  /** A link people can open, when the network gives one. */
  url?: string;
}

export interface Publisher {
  network: Network;
  publish(post: PostInput): Promise<PublishResult>;
}

export class NotConnectedError extends Error {
  readonly network: Network;
  constructor(network: Network) {
    super(`Posting to ${RULES[network].label} is not connected yet.`);
    this.name = "NotConnectedError";
    this.network = network;
  }
}

export class PublishError extends Error {
  readonly network: Network;
  readonly status?: number;
  constructor(network: Network, message: string, status?: number) {
    super(message);
    this.name = "PublishError";
    this.network = network;
    this.status = status;
  }
}

/** A publisher for a network Climbos can't post to yet. */
export function notConnectedPublisher(network: Network): Publisher {
  return {
    network,
    async publish() {
      throw new NotConnectedError(network);
    },
  };
}

export const linkedinPublisher = (): Publisher => notConnectedPublisher("linkedin");
export const xPublisher = (): Publisher => notConnectedPublisher("x");
export const facebookPublisher = (): Publisher => notConnectedPublisher("facebook");
export const instagramPublisher = (): Publisher => notConnectedPublisher("instagram");
export const threadsPublisher = (): Publisher => notConnectedPublisher("threads");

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

const MAX_BLUESKY_IMAGE_BYTES = 1_000_000;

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
      if (media.some((m) => mediaKind(m) === "video")) throw new PublishError("bluesky", "Posting videos to Bluesky isn't supported yet.");

      const session = await call<{ accessJwt: string; did: string; handle: string }>("com.atproto.server.createSession", {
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

      const images: { alt: string; image: unknown }[] = [];
      for (const m of media) {
        const res = await f(m.url, { method: "GET" });
        if (!res.ok) throw new PublishError("bluesky", `Couldn't download the image ${m.url} (${res.status}).`, res.status);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength > MAX_BLUESKY_IMAGE_BYTES) throw new PublishError("bluesky", "Bluesky images must be 1 MB or smaller.");
        const type = res.headers.get("content-type") ?? "image/jpeg";
        const uploaded = await call<{ blob: unknown }>("com.atproto.repo.uploadBlob", {
          method: "POST",
          headers: { ...auth, "content-type": type },
          body: bytes,
        });
        images.push({ alt: m.altText ?? "", image: uploaded.blob });
      }

      const facets = await blueskyFacets(post.text, resolve);
      const record: Record<string, unknown> = {
        $type: "app.bsky.feed.post",
        text: post.text,
        createdAt: now().toISOString(),
      };
      if (facets.length) record.facets = facets;
      if (post.langs?.length) record.langs = post.langs;
      if (images.length) record.embed = { $type: "app.bsky.embed.images", images };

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
