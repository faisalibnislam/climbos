// publish_due_posts: runs every minute from the crontab. Claims scheduled
// posts whose approved time has come (claim_due_posts, a lease with SKIP
// LOCKED), posts each channel through @climbos/social with the workspace's
// connected account, and records the outcome (mark_post_result). A channel
// with no connected account, or a worker without CONNECTIONS_KEY, is a dry
// run: it is recorded as skipped ("not connected") and nothing is sent.
//
// Secrets are unsealed only in memory for the call; nothing here logs a
// token, a password or the post text.

import {
  adaptPost,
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
  type RefreshClients,
} from "@climbos/social";
import type { Database } from "../db";
import { open, seal } from "../secrets";
import type { JobContext } from "./context";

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
};

type Claimed = {
  content_id: string;
  workspace_id: string;
  channels: string[];
  texts: Record<string, string>;
  media_urls: string[];
  media_alt: string[];
  done_networks: string[];
};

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
  const m = e instanceof Error ? e.message : "Unknown error";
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

  async function publishChannel(item: Claimed, network: string): Promise<ChannelResult> {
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
      const media: Media[] = item.media_urls.map((url, i) => ({ url, ...(item.media_alt[i] ? { altText: item.media_alt[i] } : {}) }));
      const publisher = publisherFromCredentials(creds, { fetch: deps.fetch, now: deps.now, sleep: deps.sleep });
      const out = await publisher.publish({ text, media });
      return { network, status: "published", post_id: out.id, url: out.url, connection_id: conn.id };
    } catch (e) {
      if (e instanceof NotConnectedError) return { network, status: "skipped", error: NOT_CONNECTED, connection_id: conn.id };
      if (e instanceof PublishError && e.status === 401) await markConnection(item.workspace_id, conn.id, e.message);
      return { network, status: "failed", error: errorText(e), connection_id: conn.id };
    }
  }

  return async (_payload: unknown, ctx: JobContext) => {
    const claimed = await db.asService(async (q) => {
      const { rows } = await q.query<Claimed>("select * from public.claim_due_posts($1, interval '10 minutes')", [deps.maxItems ?? 10]);
      return rows;
    });
    for (const item of claimed) {
      const log = ctx.log.child({ content_id: item.content_id, workspace_id: item.workspace_id });
      const results: ChannelResult[] = [];
      for (const network of item.channels) {
        if (item.done_networks.includes(network)) continue;
        const r = await publishChannel(item, network);
        log.info("post channel", { network, status: r.status, ...(r.status === "failed" ? { error: r.error } : {}) });
        results.push(r);
      }
      try {
        const state = await db.asService(async (q) => {
          const { rows } = await q.query<{ state: string }>("select public.mark_post_result($1, $2::jsonb) as state", [item.content_id, JSON.stringify(results)]);
          return rows[0]?.state;
        });
        log.info("post result", { state });
      } catch (e) {
        // The item changed while we posted (unscheduled, deleted). What went out is in the log above.
        log.warn("could not record the post result", { error: e, results: results.map((r) => ({ network: r.network, status: r.status, post_id: r.post_id })) });
      }
    }
  };
}
