"use server";

import { refresh } from "next/cache";
import { importLivoformResponses, livoformImportMessage, type LivoformImportPort, type LivoformSealed } from "@climbos/insights/livoform";
import { userMessage } from "@/lib/db-errors";
import { workerEnabled } from "@/lib/jobs";
import { livoformClient, livoformConfigured } from "@/lib/livoform";
import { open, seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const text = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

// ---------------------------------------------------------------------------
// Livoform
// ---------------------------------------------------------------------------

/** With the worker on, the import runs there and the page follows the job request. */
export type LivoformImportState = (NonNullable<FormState> & { requestId?: string }) | undefined;

/**
 * Pulls new Livoform responses into contacts (with the consent given) and
 * feedback. With WORKER_ENABLED=true the worker runs it (livoform_import
 * job): the same import from @climbos/insights/livoform, as the person who
 * asked.
 */
export async function importLivoform(_: LivoformImportState, fd: FormData): Promise<LivoformImportState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can import responses." };
  if (!livoformConfigured()) return { error: "Importing from Livoform is coming soon." };
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("id, external_id, account_label, scopes, settings")
    .eq("workspace_id", ws.id)
    .eq("provider", "livoform")
    .maybeSingle();
  if (!conn) return { error: "Connect Livoform first." };

  if (workerEnabled()) {
    // enqueue_job also limits each workspace to 200 background jobs an hour.
    const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "livoform_import", payload: {} });
    if (error || !requestId) {
      if (error) console.error("[livoform] enqueue_job failed", error.code ?? "", error.message);
      return { error: userMessage(error, "We couldn't start the import. Try again.") };
    }
    return { ok: "Importing responses in the background.", requestId: String(requestId) };
  }

  const settings = (conn.settings ?? {}) as Record<string, unknown>;
  const port: LivoformImportPort = {
    async tokens() {
      const { data: sealed, error } = await supabase.rpc("connection_secret", { conn: conn.id });
      if (error || !sealed) throw new Error("secret");
      return JSON.parse(open(sealed as string)) as LivoformSealed;
    },
    async saveTokens(next) {
      await supabase.rpc("save_connection", {
        ws: ws.id,
        provider_in: "livoform",
        external_id_in: conn.external_id,
        label: conn.account_label,
        scopes_in: conn.scopes,
        secret: seal(JSON.stringify(next)),
        settings_in: {},
      });
    },
    async contactsByEmail(emails) {
      // Matches lower(email), so it uses the index and finds mixed-case addresses too.
      const { data: found } = await supabase.rpc("contacts_by_email", { ws: ws.id, emails });
      return (found ?? {}) as Record<string, string>;
    },
    async insertContacts(rows) {
      const { data, error } = await supabase
        .from("contacts")
        .insert(rows.map((c) => ({ ...c, workspace_id: ws.id })))
        .select("id, email");
      if (error) console.error("[livoform] contacts insert failed", error.message);
      return (data ?? []).map((c) => ({ id: String(c.id), email: c.email ? String(c.email) : null }));
    },
    async importFeedback(rows) {
      const { data, error } = await supabase.rpc("import_feedback", { ws: ws.id, rows });
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    },
    async markImported(patch) {
      await supabase.rpc("set_connection_settings", { conn: conn.id, settings: { ...settings, ...patch } });
    },
  };

  const since = typeof settings.lastImportAt === "string" ? settings.lastImportAt : null;
  const result = await importLivoformResponses({ client: livoformClient(), port, since });
  if (result.kind === "unreachable" || result.kind === "feedback_failed") {
    const reason = result.error instanceof Error ? result.error.message : result.error;
    console.error(result.kind === "unreachable" ? "[livoform] import failed" : "[livoform] feedback import failed", reason);
  }
  if (result.kind !== "unreachable") refresh();
  return livoformImportMessage(result);
}

export async function disconnectLivoform(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can disconnect Livoform." };
  const supabase = await createClient();
  const { error } = await supabase.from("connections").delete().eq("workspace_id", ws.id).eq("provider", "livoform");
  if (error) return { error: "We couldn't disconnect Livoform. Try again." };
  refresh();
  return { ok: "Livoform disconnected. Contacts and feedback already imported stay." };
}
