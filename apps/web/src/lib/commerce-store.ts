import "server-only";
import { commerceSecretPurpose, type CommerceProvider } from "@climbos/commerce/providers";
import type { CommerceSecret, SecretPort, StoreSyncPort } from "@climbos/commerce/sync";
import { open, seal } from "./secrets";
import type { createClient } from "./supabase/server";

// Storage for the shared store sync (@climbos/commerce/sync) through the
// person's own Supabase session, so the RPCs' own checks (editors only)
// apply. The worker's version of this is apps/worker/src/tasks/commerce-sync.ts.

type Supabase = Awaited<ReturnType<typeof createClient>>;
export type CommerceConn = { id: string; provider: CommerceProvider; external_id: string | null; account_label: string | null; scopes: string[] | null };

/** Opening the connection's secret, and saving a renewed one (Shopify's refresh token rotates). */
export function commerceSecretPort(supabase: Supabase, ws: { id: string }, conn: CommerceConn): SecretPort {
  return {
    async secret() {
      const { data: sealed, error } = await supabase.rpc("connection_secret", { conn: conn.id });
      if (error || !sealed) throw new Error(error?.message ?? "No secret stored");
      return JSON.parse(open(String(sealed), commerceSecretPurpose(conn.provider))) as CommerceSecret;
    },
    async saveSecret(next) {
      // Only Shopify secrets are renewed; they have no purpose, so this seals v1 as before.
      const { error } = await supabase.rpc("save_connection", {
        ws: ws.id,
        provider_in: conn.provider,
        external_id_in: conn.external_id,
        label: conn.account_label,
        scopes_in: conn.scopes ?? [],
        secret: seal(JSON.stringify(next), commerceSecretPurpose(conn.provider)),
        settings_in: {},
      });
      if (error) throw new Error(`save refreshed token: ${error.message}`);
    },
  };
}

export function commerceStorePort(supabase: Supabase, ws: { id: string }, conn: CommerceConn): StoreSyncPort {
  return {
    ...commerceSecretPort(supabase, ws, conn),
    async upsertFacts(batch) {
      const { data: n, error } = await supabase.rpc("upsert_facts", { conn: conn.id, facts: batch });
      if (error) throw new Error(`upsert_facts: ${error.message}`);
      return Number(n ?? 0);
    },
    async saveSettings(next) {
      // Only the sync results change here; upsert_facts already marked it connected.
      const { error } = await supabase.rpc("set_connection_settings", { conn: conn.id, settings: next });
      if (error) throw new Error(`save settings: ${error.message}`);
    },
    async recordError(message) {
      await supabase.rpc("record_connection_error", { conn: conn.id, message });
    },
  };
}
