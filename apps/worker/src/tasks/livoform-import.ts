// livoform_import: "Import new responses" handed over by the web app
// (WORKER_ENABLED=true). Payload (on the job request): {}; the workspace's
// Livoform connection is the one imported.
//
// Runs importLivoformResponses() from @climbos/insights/livoform, the same
// function the web app runs inline: renew the tokens when due (saved at once,
// since Livoform rotates the refresh token), read new responses, add
// contacts for new emails (with the consent given), import the answers as
// feedback, and record how far it got (set_connection_settings). It runs as
// the person who asked, like leads_import, so the same RPCs, editor checks
// and row-level security apply. Each step is its own short transaction.
//
// Settings: CONNECTIONS_KEY, and LIVOFORM_CLIENT_ID or APP_URL (public https)
// as on the web app, plus LIVOFORM_URL when it isn't livoform.com.

import {
  importLivoformResponses,
  isPermanentLivoformError,
  livoformClientFrom,
  livoformImportMessage,
  LivoformImportStopped,
  type LivoformClient,
  type LivoformImportPort,
  type LivoformSealed,
} from "@climbos/insights/livoform";
import type { Database } from "../db";
import { redactString } from "../log";
import { open, parseKey, seal } from "../secrets";
import { PermanentError, runRequest, stopping, type JobContext } from "./context";
import { isPermanentDbError } from "./leads-import";

export type LivoformImportDeps = {
  db: Database;
  /** CONNECTIONS_KEY. Without it the tokens can't be opened and every request fails. */
  connectionsKey?: Buffer;
  /** Where Livoform is and climbOS's client id there; tests pass a fake fetch here. */
  client?: LivoformClient;
  now?: () => number;
};

export const LIVOFORM_NOT_SET_UP = "Importing from Livoform isn't set up on the background worker yet.";

/** Reads CONNECTIONS_KEY, LIVOFORM_URL, LIVOFORM_CLIENT_ID and APP_URL, as the web app does. Never logged. */
export function livoformDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<LivoformImportDeps, "db"> {
  const raw = env.CONNECTIONS_KEY?.trim() ?? "";
  let connectionsKey: Buffer | undefined;
  try {
    connectionsKey = raw ? parseKey(raw) : undefined;
  } catch {
    connectionsKey = undefined;
  }
  return { connectionsKey, client: livoformClientFrom(env) };
}

type ConnRow = { id: string; external_id: string | null; account_label: string | null; scopes: string[] | null; settings: Record<string, unknown> | null };

const errorText = (e: unknown) => redactString(e instanceof Error ? e.message : String(e));

export function makeLivoformImport(deps: LivoformImportDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "livoform_import", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const user = request.requestedBy;
      if (!user) throw new PermanentError("This import has no owner.");
      const key = deps.connectionsKey;
      const client = deps.client;
      if (!key || !client?.clientId) throw new PermanentError(LIVOFORM_NOT_SET_UP);
      const db = deps.db;

      const conn = await db.asUser(user, async (q) =>
        (
          await q.query<ConnRow>(
            "select id, external_id, account_label, scopes, settings from public.connections where workspace_id = $1 and provider = 'livoform'",
            [ws],
          )
        ).rows[0],
      );
      if (!conn) throw new PermanentError("Connect Livoform first.");
      const settings = conn.settings ?? {};
      const log = ctx.log.child({ connection_id: conn.id });

      const port: LivoformImportPort = {
        async tokens() {
          const sealed = await db.asUser(user, async (q) => (await q.query<{ s: string | null }>("select public.connection_secret($1) as s", [conn.id])).rows[0]?.s);
          if (!sealed) throw new Error("secret");
          return JSON.parse(open(sealed, key)) as LivoformSealed;
        },
        async saveTokens(next) {
          await db.asUser(user, (q) =>
            q.query("select public.save_connection($1, 'livoform', $2, $3, $4, $5, '{}'::jsonb)", [ws, conn.external_id, conn.account_label, conn.scopes, seal(JSON.stringify(next), key)]),
          );
        },
        async contactsByEmail(emails) {
          // Matches lower(email), so it uses the index and finds mixed-case addresses too.
          const m = await db.asUser(user, async (q) => (await q.query<{ m: Record<string, string> | null }>("select public.contacts_by_email($1, $2::text[]) as m", [ws, emails])).rows[0]?.m);
          return m ?? {};
        },
        async insertContacts(rows) {
          // One insert, as the web app does; when it fails the answers still go in, unlinked.
          try {
            return await db.asUser(user, async (q) =>
              (
                await q.query<{ id: string; email: string | null }>(
                  `insert into public.contacts (workspace_id, email, full_name, kind, consent, consent_source, consent_at, source)
                   select $1, x.email, x.full_name, x.kind, x.consent::public.consent_basis, x.consent_source, x.consent_at, x.source
                   from jsonb_to_recordset($2::jsonb) as x(email text, full_name text, kind text, consent text, consent_source text, consent_at timestamptz, source jsonb)
                   returning id, email`,
                  [ws, JSON.stringify(rows)],
                )
              ).rows,
            );
          } catch (e) {
            log.warn("livoform contacts insert failed", { error: errorText(e) });
            return [];
          }
        },
        importFeedback: (rows) =>
          db.asUser(user, async (q) => Number((await q.query<{ n: number }>("select public.import_feedback($1, $2::jsonb) as n", [ws, JSON.stringify(rows)])).rows[0]?.n ?? 0)),
        async markImported(patch) {
          await db.asUser(user, (q) => q.query("select public.set_connection_settings($1, $2::jsonb)", [conn.id, JSON.stringify({ ...settings, ...patch })]));
        },
      };

      const since = typeof settings.lastImportAt === "string" ? settings.lastImportAt : null;
      let result;
      try {
        progress.report({ stage: "Importing Livoform responses", detail: since ? "new answers since the last import" : "all answers" });
        result = await importLivoformResponses({ client, port, since, now: deps.now, shouldStop: () => stopping(ctx) });
      } catch (e) {
        if (e instanceof LivoformImportStopped) throw e;
        log.warn("livoform import failed", { error: errorText(e) });
        if (isPermanentDbError(e)) throw new PermanentError("The import couldn't be saved. Check you can still edit this workspace.");
        throw new Error("The import couldn't be saved. Try again.");
      }
      const message = livoformImportMessage(result);
      if ("error" in message) {
        const cause = "error" in result ? result.error : undefined;
        log.warn(result.kind === "unreachable" ? "livoform unreachable" : "livoform feedback import failed", { error: errorText(cause) });
        // A refused grant or token won't work next time either; a network blip or a rate limit might.
        if (isPermanentLivoformError(cause) || isPermanentDbError(cause)) throw new PermanentError(message.error);
        throw new Error(message.error);
      }
      const counts = result.kind === "done" ? { responses: result.responses, contacts: result.added, feedback: result.feedback } : { responses: 0, contacts: 0, feedback: 0 };
      log.info("livoform import done", counts);
      return { ...counts, message: message.ok };
    });
}
