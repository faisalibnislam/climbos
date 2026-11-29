// publish_due_posts: runs every minute from the crontab (on the "publish"
// queue, so runs never overlap). Claims one scheduled post at a time whose
// approved time has come (claim_due_post: a lease and a token, with SKIP
// LOCKED), then for each channel:
//   begin_post_channel   checks this run still holds the post (and it is
//                        still approved), writes a 'publishing' row for the
//                        channel and renews the lease, before any network call;
//   publish              through @climbos/social with the workspace's account;
//   record_post_channel  records the channel's result straight away.
// A channel left 'publishing' by a run that stopped part-way may be live, so
// it is never posted again by itself: it is recorded as failed, "check
// manually". finish_post settles the post once its channels are done.
// A network that accepted the post but returned no id counts as published
// (id "unknown"), never as failed, so it isn't posted twice.
// A channel with no connected account, or a worker without CONNECTIONS_KEY,
// is a dry run: it is recorded as skipped ("not connected") and nothing is sent.
// Bluesky accounts are OAuth sessions restored through ../bluesky.ts; a worker
// without BLUESKY_OAUTH_PRIVATE_KEY skips them the same way.
//
// Uploaded files ("storage:ws/<workspace>/<file>" in media_urls) are private;
// each network gets a signed link that lasts a few hours (Meta and Threads
// fetch it while they process the post). That needs SUPABASE_URL and
// SUPABASE_SECRET_KEY; without them a post with uploads fails with a reason.
//
// Secrets are unsealed only in memory for the call; nothing here logs a
// token, a password or the post text.

import {
  adaptPost,
  UNKNOWN_POST_ID,
  isNetwork,
  NotConnectedError,
  parseCredentials,
  providerFor,
  PublishError,
  publisherFromCredentials,
  refreshCredentials,
  type FetchLike,
  type Media,
  type Network,
  type BlueskyCredentials,
  type RefreshClients,
} from "@climbos/social";
import type { BlueskySessionOpener } from "../bluesky";
import type { Database } from "../db";
import { redactString } from "../log";
import { open, seal } from "../secrets";
import { stopping, type JobContext } from "./context";

export type PublishPostsDeps = {
  db: Database;
  /** The parsed CONNECTIONS_KEY. Without it every channel is a dry run. */
  connectionsKey?: Buffer;
  fetch: FetchLike;
  /** Client ids and secrets for renewing X and LinkedIn tokens. */
  refreshClients?: RefreshClients;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  maxItems?: number;
  /** Supabase Storage, for signed links to uploaded media. */
  storage?: { supabaseUrl: string; secretKey: string };
  /** Restores Bluesky OAuth sessions (see ../bluesky.ts). Without it Bluesky posts are skipped as not connected. */
  blueskySession?: BlueskySessionOpener;
};

const MEDIA_BUCKET = "content-media";
const SIGNED_LINK_SECONDS = 6 * 60 * 60;

type MediaMeta = { kind?: "image" | "video"; mime?: string; bytes?: number; duration_seconds?: number; width?: number; height?: number };

type Claimed = {
  content_id: string;
  workspace_id: string;
  channels: string[];
  texts: Record<string, string>;
  media_urls: string[];
  media_alt: string[];
  done_networks: string[];
  claim_token: string;
};

/** How long a claim lasts; renewed before every channel. Longer than one channel's slowest upload. */
const LEASE = "15 minutes";
/** Said when a network took the post but didn't say which one it created. */
export const UNKNOWN_ID_NOTE = "The network accepted the post but didn't say which one it created, so there's no link to it.";

export type ChannelResult = {
  network: string;
  status: "published" | "failed" | "skipped";
  post_id?: string;
  url?: string;
  error?: string;
  connection_id?: string;
};

const NOT_CONNECTED = "not connected";

function errorText(e: unknown): string {
  // Stored on the post for people to read: never with a token in it.
  const m = redactString(e instanceof Error ? e.message : "Unknown error");
  return m.slice(0, 300);
}

export function makePublishDuePosts(deps: PublishPostsDeps) {
  const { db } = deps;

  async function loadConnection(workspaceId: string, network: Network) {
    return db.asService(async (q) => {
      const { rows } = await q.query<{ id: string; secret_ciphertext: string }>(
        `select id, secret_ciphertext from public.connections
         where workspace_id = $1 and provider = $2 and status = 'connected' and secret_ciphertext is not null
         order by coalesce((settings ->> 'primary')::boolean, false) desc, updated_at desc
         limit 1`,
        [workspaceId, providerFor(network)],
      );
      return rows[0] ?? null;
    });
  }

  const markConnection = (workspaceId: string, id: string, why: string) =>
    db.asService((q) =>
      q.query("update public.connections set status = 'error', last_error = left($3, 300), updated_at = now() where id = $1 and workspace_id = $2", [id, workspaceId, why]),
    );

  /** A signed link to an uploaded file, through the Storage API (as storage-js does it). */
  async function signedUrl(path: string): Promise<string> {
    const st = deps.storage;
    if (!st) throw new Error("Uploaded files can't be posted yet: the worker has no SUPABASE_URL and SUPABASE_SECRET_KEY.");
    const base = st.supabaseUrl.replace(/\/+$/, "");
    const res = await deps.fetch(`${base}/storage/v1/object/sign/${MEDIA_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
      method: "POST",
      headers: { apikey: st.secretKey, authorization: `Bearer ${st.secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: SIGNED_LINK_SECONDS }),
    });
    const body = res.ok ? ((await res.json()) as { signedURL?: string }) : {};
    if (!body.signedURL) throw new Error(`An uploaded file couldn't be read from storage (${res.status}). It may have been deleted.`);
    return `${base}/storage/v1${body.signedURL.startsWith("/") ? "" : "/"}${body.signedURL}`;
  }

  /** The post's media for the publishers: signed links for uploads, plus alt text and file details. */
  async function loadMedia(item: Claimed): Promise<Media[]> {
    if (!item.media_urls.length) return [];
    const metas = await db.asService(async (q) => {
      const { rows } = await q.query<{ media_meta: MediaMeta[] | null }>("select media_meta from public.content_items where id = $1", [item.content_id]);
      return Array.isArray(rows[0]?.media_meta) ? rows[0]!.media_meta! : [];
    });
    const out: Media[] = [];
    for (const [i, ref] of item.media_urls.entries()) {
      const m = metas[i] ?? {};
      const url = ref.startsWith("storage:") ? await signedUrl(ref.slice(8)) : ref;
      out.push({
        url,
        ...(item.media_alt[i] ? { altText: item.media_alt[i] } : {}),
        ...(m.kind === "image" || m.kind === "video" ? { kind: m.kind } : {}),
        ...(typeof m.mime === "string" ? { mime: m.mime } : {}),
        ...(typeof m.bytes === "number" ? { bytes: m.bytes } : {}),
        ...(typeof m.duration_seconds === "number" ? { durationSeconds: m.duration_seconds } : {}),
        ...(typeof m.width === "number" ? { width: m.width } : {}),
        ...(typeof m.height === "number" ? { height: m.height } : {}),
      });
    }
    return out;
  }

  async function publishChannel(item: Claimed, network: string, getMedia: () => Promise<Media[]>): Promise<ChannelResult> {
    if (!isNetwork(network)) return { network, status: "failed", error: "Unknown network." };
    const key = deps.connectionsKey;
    if (!key) return { network, status: "skipped", error: NOT_CONNECTED };
    const conn = await loadConnection(item.workspace_id, network);
    if (!conn) return { network, status: "skipped", error: NOT_CONNECTED };

    let creds;
    try {
      creds = parseCredentials(network, open(conn.secret_ciphertext, key));
    } catch {
      await markConnection(item.workspace_id, conn.id, "The stored connection couldn't be read. Reconnect the account.");
      return { network, status: "failed", error: "The stored connection couldn't be read. Reconnect the account.", connection_id: conn.id };
    }

    try {
      const fresh = await refreshCredentials(creds, deps.refreshClients ?? {}, { fetch: deps.fetch, now: deps.now });
      if (fresh) {
        // Save straight away: X rotates refresh tokens, so the old one is now dead.
        const sealed = seal(JSON.stringify(fresh), key);
        await db.asService((q) =>
          q.query("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", [conn.id, item.workspace_id, sealed]),
        );
        creds = fresh;
      }

      const text = adaptPost(item.texts[network] ?? "", network).text;
      const media = await getMedia();
      const opener = deps.blueskySession;
      const sealNew = async (next: unknown) => {
        // The session's refresh token rotates on every refresh: save the new one at once.
        const sealed = seal(JSON.stringify(next), key);
        await db.asService((q) =>
          q.query("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", [conn.id, item.workspace_id, sealed]),
        );
      };
      const publisher = publisherFromCredentials(creds, {
        fetch: deps.fetch,
        now: deps.now,
        sleep: deps.sleep,
        ...(opener ? { blueskySession: (c: BlueskyCredentials) => opener(c, sealNew) } : {}),
      });
      const out = await publisher.publish({ text, media });
      if (out.idUnknown || !out.id) {
        return { network, status: "published", post_id: UNKNOWN_POST_ID, ...(out.url ? { url: out.url } : {}), error: UNKNOWN_ID_NOTE, connection_id: conn.id };
      }
      return { network, status: "published", post_id: out.id, url: out.url, connection_id: conn.id };
    } catch (e) {
      if (e instanceof NotConnectedError) return { network, status: "skipped", error: NOT_CONNECTED, connection_id: conn.id };
      if (e instanceof PublishError && e.status === 401) await markConnection(item.workspace_id, conn.id, e.message);
      return { network, status: "failed", error: errorText(e), connection_id: conn.id };
    }
  }

  const claimNext = () =>
    db.asService(async (q) => (await q.query<Claimed>("select * from public.claim_due_post($1::interval)", [LEASE])).rows[0] ?? null);

  return async (_payload: unknown, ctx: JobContext) => {
    const max = deps.maxItems ?? 10;
    for (let n = 0; n < max && !stopping(ctx); n++) {
      const item = await claimNext();
      if (!item) break;
      await publishItem(item, ctx);
    }
  };

  async function publishItem(item: Claimed, ctx: JobContext) {
    const log = ctx.log.child({ content_id: item.content_id, workspace_id: item.workspace_id });
    // Signed once per post, only when a channel actually posts.
    let media: Promise<Media[]> | undefined;
    const getMedia = () => (media ??= loadMedia(item));
    for (const network of item.channels) {
      if (item.done_networks.includes(network)) continue;
      if (stopping(ctx)) {
        // The lease runs out and a later run carries on with the channels left.
        log.info("worker stopping; leaving the rest of this post for the next run");
        return;
      }
      const go = await db.asService(async (q) =>
        (await q.query<{ s: string }>("select public.begin_post_channel($1, $2, $3, $4::interval) as s", [item.content_id, item.claim_token, network, LEASE])).rows[0]?.s,
      );
      if (go === "lost") {
        log.warn("post changed or was taken over while posting; stopping", { network });
        return;
      }
      if (go === "check") {
        log.warn("a run stopped while posting this channel; it needs a manual check", { network });
        continue;
      }
      if (go !== "go") continue;
      const r = await publishChannel(item, network, getMedia);
      log.info("post channel", { network, status: r.status, ...(r.status === "failed" ? { error: r.error } : {}), ...(r.post_id === UNKNOWN_POST_ID ? { id_unknown: true } : {}) });
      try {
        await db.asService((q) => q.query("select public.record_post_channel($1, $2::jsonb)", [item.content_id, JSON.stringify(r)]));
      } catch (e) {
        // The 'publishing' row stays, so this channel is never posted again by itself.
        log.error("could not record a channel's result", { error: e, network, status: r.status, post_id: r.post_id });
      }
    }
    try {
      const state = await db.asService(async (q) =>
        (await q.query<{ state: string }>("select public.finish_post($1, $2) as state", [item.content_id, item.claim_token])).rows[0]?.state,
      );
      log.info("post result", { state });
    } catch (e) {
      log.warn("could not settle the post", { error: e });
    }
  }
}
