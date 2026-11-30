// commerce_sync: a store sync or "Build segments" handed over by the web app
// (WORKER_ENABLED=true), so the page request isn't held open.
// Payload (on the job request): { connection_id, mode?: "sync" | "segments" }.
//
//   sync      syncStore() from @climbos/commerce/sync, the same function the
//             web app runs inline: 12 months of orders, products and
//             customers into daily facts (upsert_facts), the results on the
//             connection (set_connection_settings), failures recorded on it
//             (record_connection_error).
//   segments  the same order pull and buildSnapshot() as the web app's
//             "Build segments", saved in customer_snapshots.
//
// Runs as the person who asked, like leads_import: people have no UPDATE on
// connections, and every write goes through the same RPCs (and their editor
// checks) and row-level security as in the web app. Each step is its own
// short transaction; nothing is held open while the store is read.
// WooCommerce keys are sealed as v2 with a purpose (see ../secrets.ts).

import { commerceSecretPurpose, isCommerceProvider, PROVIDER_LABELS, type CommerceProvider, type CommerceSettings } from "@climbos/commerce/providers";
import {
  isPermanentSyncError,
  openConnector,
  pullRecentOrders,
  segmentsErrorMessage,
  syncDoneMessage,
  syncStore,
  SyncStoppedError,
  type CommerceApps,
  type CommerceSecret,
  type SecretPort,
  type StoreSyncPort,
} from "@climbos/commerce/sync";
import { buildSnapshot, segmentsDoneMessage } from "@climbos/insights";
import { isUuid, type Database } from "../db";
import { redactString } from "../log";
import { open, parseKey, seal } from "../secrets";
import { PermanentError, runRequest, stopping, type JobContext } from "./context";
import { isPermanentDbError } from "./leads-import";

export type CommerceSyncDeps = {
  db: Database;
  /** CONNECTIONS_KEY. Without it nothing can be opened and every request fails. */
  connectionsKey?: Buffer;
  apps?: CommerceApps;
  /** The connectors' fetch; tests replace it. */
  fetch?: typeof fetch;
  now?: () => number;
};

export const COMMERCE_NOT_SET_UP = "Store syncing isn't set up on the background worker yet.";

/** Reads CONNECTIONS_KEY, SHOPIFY_API_KEY/SECRET and STRIPE_CLIENT_ID/SECRET_KEY, as the web app does. Never logged. */
export function commerceDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<CommerceSyncDeps, "db"> {
  const v = (name: string) => env[name]?.trim() || "";
  let connectionsKey: Buffer | undefined;
  try {
    connectionsKey = v("CONNECTIONS_KEY") ? parseKey(v("CONNECTIONS_KEY")) : undefined;
  } catch {
    connectionsKey = undefined;
  }
  const shopify = v("SHOPIFY_API_KEY") && v("SHOPIFY_API_SECRET") ? { clientId: v("SHOPIFY_API_KEY"), clientSecret: v("SHOPIFY_API_SECRET") } : null;
  const stripeSecretKey = v("STRIPE_CLIENT_ID") && v("STRIPE_SECRET_KEY") ? v("STRIPE_SECRET_KEY") : null;
  return { connectionsKey, apps: { shopify, stripeSecretKey } };
}

type ConnRow = {
  id: string;
  provider: string;
  settings: CommerceSettings | null;
  status: string;
  external_id: string | null;
  account_label: string | null;
  scopes: string[] | null;
};
type Conn = ConnRow & { provider: CommerceProvider };

const errorText = (e: unknown) => redactString(e instanceof Error ? e.message : String(e));

export function secretPort(db: Database, user: string, ws: string, conn: Conn, key: Buffer): SecretPort {
  const purpose = commerceSecretPurpose(conn.provider);
  return {
    async secret() {
      const sealed = await db.asUser(user, async (q) => (await q.query<{ s: string | null }>("select public.connection_secret($1) as s", [conn.id])).rows[0]?.s);
      if (!sealed) throw new Error("No secret stored");
      return JSON.parse(open(sealed, key, purpose)) as CommerceSecret;
    },
    async saveSecret(next) {
      // Only Shopify secrets are renewed; they have no purpose, so this seals v1 as the web app does.
      await db.asUser(user, (q) =>
        q.query("select public.save_connection($1, $2, $3, $4, $5, $6, '{}'::jsonb)", [
          ws,
          conn.provider,
          conn.external_id,
          conn.account_label,
          conn.scopes ?? [],
          seal(JSON.stringify(next), key, purpose),
        ]),
      );
    },
  };
}

function storePort(db: Database, user: string, ws: string, conn: Conn, key: Buffer): StoreSyncPort {
  return {
    ...secretPort(db, user, ws, conn, key),
    upsertFacts: (batch) =>
      db.asUser(user, async (q) => Number((await q.query<{ n: number }>("select public.upsert_facts($1, $2::jsonb) as n", [conn.id, JSON.stringify(batch)])).rows[0]?.n ?? 0)),
    saveSettings: async (next) => {
      await db.asUser(user, (q) => q.query("select public.set_connection_settings($1, $2::jsonb)", [conn.id, JSON.stringify(next)]));
    },
    recordError: async (message) => {
      await db.asUser(user, (q) => q.query("select public.record_connection_error($1, $2)", [conn.id, message]));
    },
  };
}

export function makeCommerceSync(deps: CommerceSyncDeps) {
  const apps = deps.apps ?? {};
  const http = deps.fetch ? { fetch: deps.fetch } : {};
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "commerce_sync", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const user = request.requestedBy;
      const id = request.payload.connection_id;
      const mode = request.payload.mode === "segments" ? "segments" : "sync";
      if (!isUuid(id)) throw new PermanentError("connection_id is required.");
      if (!user) throw new PermanentError("This sync has no owner.");
      const key = deps.connectionsKey;
      if (!key) throw new PermanentError(COMMERCE_NOT_SET_UP);

      let row: ConnRow | undefined;
      try {
        row = await deps.db.asUser(user, async (q) =>
          (
            await q.query<ConnRow>(
              "select id, provider, settings, status, external_id, account_label, scopes from public.connections where id = $1 and workspace_id = $2",
              [id, ws],
            )
          ).rows[0],
        );
      } catch (e) {
        if (isPermanentDbError(e)) throw new PermanentError("Connection not found.");
        throw e;
      }
      if (!row || !isCommerceProvider(row.provider)) throw new PermanentError(mode === "segments" ? "Store connection not found." : "Connection not found.");
      const conn = row as Conn;
      const provider = conn.provider;
      const settings = (conn.settings ?? {}) as CommerceSettings;
      const log = ctx.log.child({ provider, connection_id: conn.id, mode });
      const shouldStop = () => stopping(ctx);

      if (mode === "sync") {
        if (conn.status === "revoked") throw new PermanentError(`${PROVIDER_LABELS[provider]} removed climbOS's access. Disconnect it and connect again.`);
        progress.report({ stage: "Reading your store's orders", detail: "the last 90 days" });
        const r = await syncStore({ provider, settings, apps, port: storePort(deps.db, user, ws, conn, key), http, now: deps.now, shouldStop });
        if (!r.ok) {
          log.warn("store sync failed", { error: errorText(r.error) });
          const message = redactString(r.message);
          if (r.permanent || isPermanentDbError(r.error)) throw new PermanentError(message);
          throw new Error(message);
        }
        log.info("store sync done", { orders: r.orders, facts: r.written, partial: r.partial });
        return { orders: r.orders, facts: r.written, partial: r.partial, message: syncDoneMessage(r) };
      }

      try {
        progress.report({ stage: "Connecting to your store" });
        const c = await openConnector({ provider, settings, apps, port: secretPort(deps.db, user, ws, conn, key), http });
        progress.report({ stage: "Reading recent orders" });
        const { orders, since, partial } = await pullRecentOrders(c, { now: deps.now, shouldStop });
        progress.report({ stage: "Building customer segments", detail: `${orders.length.toLocaleString("en-GB")} orders` });
        const at = new Date((deps.now ?? Date.now)()).toISOString();
        const snapshot = buildSnapshot(orders, { asOf: at, since, currency: settings.currency ?? null, partial });
        await deps.db.asUser(user, (q) =>
          q.query(
            `insert into public.customer_snapshots (connection_id, workspace_id, computed_at, orders, customers, currency, data)
             values ($1, $2, $3, $4, $5, $6, $7::jsonb)
             on conflict (connection_id) do update set
               workspace_id = excluded.workspace_id, computed_at = excluded.computed_at, orders = excluded.orders,
               customers = excluded.customers, currency = excluded.currency, data = excluded.data`,
            [conn.id, ws, at, snapshot.orders, snapshot.customers, snapshot.currency, JSON.stringify(snapshot)],
          ),
        );
        log.info("segments built", { orders: snapshot.orders, customers: snapshot.customers, partial });
        return { orders: snapshot.orders, customers: snapshot.customers, partial, message: segmentsDoneMessage(snapshot) };
      } catch (e) {
        if (e instanceof SyncStoppedError) throw e;
        log.warn("segments failed", { error: errorText(e) });
        const message = segmentsErrorMessage(provider);
        if (isPermanentSyncError(e) || isPermanentDbError(e)) throw new PermanentError(message);
        throw new Error(message);
      }
    });
}
