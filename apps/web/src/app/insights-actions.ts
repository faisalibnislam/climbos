"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { openConnector, pullRecentOrders, segmentsErrorMessage } from "@climbos/commerce/sync";
import { analyseOne, buildSnapshot, parseDate, parseFeedbackCsv, parseRating, segmentsDoneMessage } from "@climbos/insights";
import { commerceApps } from "@/lib/commerce-connect";
import { commerceSecretPort } from "@/lib/commerce-store";
import { userMessage } from "@/lib/db-errors";
import { isFeedbackSource, sourceFrom, type FeedbackSource } from "@/lib/insights";
import { refreshFeedbackSnapshot } from "@/lib/feedback-snapshot-store";
import { workerEnabled } from "@/lib/jobs";
import { DAY_MS, isCommerceProvider, type CommerceSettings } from "@/lib/money";
import { sha256Hex } from "@/lib/sha256";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import { trashOne, withTrashed } from "@/lib/trash";

type Supabase = Awaited<ReturnType<typeof createClient>>;

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

const MAX_TEXT = 10_000;
const MAX_CSV_BYTES = 2_000_000;
const IMPORT_BATCH = 1_000;

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

/**
 * Rebuilds the saved analysis (themes, sentiment, and each row's sentiment
 * and themes) after the response, so adding, importing or deleting answers
 * at once. The client is made before after(): request data isn't readable there.
 */
function reanalyseLater(supabase: Supabase, workspaceId: string): void {
  after(() =>
    refreshFeedbackSnapshot(supabase, workspaceId).catch((e: unknown) => {
      console.error("[insights] reanalyse failed", e instanceof Error ? e.message : e);
    }),
  );
}

/** Adds one piece of feedback typed in by hand. */
export async function addFeedback(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can add feedback." };
  const body = String(fd.get("text") ?? "").trim();
  if (!body) return { error: "Write or paste what the customer said." };
  if (body.length > MAX_TEXT) return { error: "That's longer than 10,000 characters. Split it into separate pieces." };
  const source = text(fd, "source");
  if (!isFeedbackSource(source)) return { error: "Choose where the feedback came from." };
  const rawRating = text(fd, "rating", 20);
  const rating = rawRating ? parseRating(rawRating) : null;
  if (rawRating && rating === null) return { error: "Ratings are 1 to 5 stars." };
  const rawDate = text(fd, "date", 40);
  const createdAt = rawDate ? parseDate(rawDate) : new Date().toISOString();
  if (!createdAt) return { error: "Use a date like 2026-11-29." };
  if (Date.parse(createdAt) > Date.now() + DAY_MS) return { error: "The date can't be in the future." };
  const a = analyseOne({ text: body, rating });

  const supabase = await createClient();
  const { error } = await supabase.rpc("import_feedback", {
    ws: ws.id,
    rows: [{ source, text: body, rating, author: text(fd, "author", 200) || null, created_at: createdAt, sentiment: a.sentiment, themes: a.keyphrases }],
  });
  if (error) {
    console.error("[insights] add feedback failed", error.message);
    return { error: "We couldn't save that. Please try again." };
  }
  reanalyseLater(supabase, ws.id);
  refresh();
  return { ok: `Added. It reads as ${a.label}.` };
}

const hashId = (parts: (string | null)[]) => `csv:${sha256Hex(parts.map((p) => p ?? "").join("\u0000")).slice(0, 32)}`;

/** Imports feedback pasted from a spreadsheet or uploaded as a CSV file. Importing the same rows again skips them. */
export async function importFeedback(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can import feedback." };
  const fallback = text(fd, "source");
  if (!isFeedbackSource(fallback)) return { error: "Choose where the feedback came from." };

  let csv = String(fd.get("csv") ?? "");
  const file = fd.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_CSV_BYTES) return { error: "The file is over 2 MB. Split it, or keep the date, rating and text columns only." };
    csv = await file.text();
  }
  if (!csv.trim()) return { error: "Paste rows or choose a CSV file." };
  if (csv.length > MAX_CSV_BYTES) return { error: "That's over 2 MB of text. Import it in parts." };

  const parsed = parseFeedbackCsv(csv);
  if (!parsed.rows.length) return { error: parsed.errors[0] ?? "No rows with feedback text were found." };
  const tooLong = parsed.rows.filter((r) => r.text.length > MAX_TEXT).length;
  const now = Date.now();

  const supabase = await createClient();
  // Link rows to existing contacts by email (contacts_by_email matches lower(email), so it uses the index).
  const emails = [...new Set(parsed.rows.map((r) => r.email).filter((e): e is string => !!e))];
  const contacts = new Map<string, string>();
  if (emails.length) {
    const { data: found } = await supabase.rpc("contacts_by_email", { ws: ws.id, emails });
    for (const [email, id] of Object.entries((found ?? {}) as Record<string, string>)) contacts.set(email, id);
  }

  const rows = parsed.rows
    .filter((r) => r.text.length <= MAX_TEXT)
    .map((r) => {
      const source: FeedbackSource = sourceFrom(r.source, fallback);
      const createdAt = r.createdAt && Date.parse(r.createdAt) <= now + DAY_MS ? r.createdAt : new Date(now).toISOString();
      const a = analyseOne({ text: r.text, rating: r.rating });
      return {
        source,
        text: r.text,
        rating: r.rating,
        author: r.author,
        contact_id: r.email ? (contacts.get(r.email) ?? null) : null,
        created_at: createdAt,
        sentiment: a.sentiment,
        themes: a.keyphrases,
        external_id: r.externalId ?? hashId([r.text, r.createdAt, r.author, r.email]),
      };
    });

  let added = 0;
  for (let i = 0; i < rows.length; i += IMPORT_BATCH) {
    const { data, error } = await supabase.rpc("import_feedback", { ws: ws.id, rows: rows.slice(i, i + IMPORT_BATCH) });
    if (error) {
      console.error("[insights] import failed", error.message);
      if (added) {
        reanalyseLater(supabase, ws.id);
        refresh();
      }
      return { error: added ? `Imported ${added} rows, then something went wrong. Import again to add the rest.` : "We couldn't import those rows. Check the file and try again." };
    }
    added += Number(data ?? 0);
  }
  reanalyseLater(supabase, ws.id);
  refresh();
  const skipped = rows.length - added;
  const notes = [
    skipped ? `${skipped.toLocaleString("en-GB")} already imported, skipped.` : "",
    tooLong ? `${tooLong} over 10,000 characters left out.` : "",
    parsed.errors.length ? `${parsed.errors.length} note${parsed.errors.length === 1 ? "" : "s"}: ${parsed.errors.slice(0, 3).join(" ")}` : "",
  ].filter(Boolean);
  return { ok: `Imported ${added.toLocaleString("en-GB")} piece${added === 1 ? "" : "s"} of feedback.${notes.length ? ` ${notes.join(" ")}` : ""}` };
}

/** Deletes one piece of feedback (audited). */
export async function deleteFeedback(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const supabase = await createClient();
  const id = text(fd, "id", 60);
  // To the Trash for 30 days (migration 20261226500400); the page shows Undo.
  const item = /^[0-9a-f-]{36}$/i.test(id) ? await trashOne(supabase, ws.id, "feedback", id) : null;
  if (!item) return refresh();
  reanalyseLater(supabase, ws.id);
  redirect(withTrashed(`/app/${ws.slug}/insights`, item));
}

/** With the worker on, segments are built there and the page follows the job request. */
export type SegmentsState = (NonNullable<FormState> & { requestId?: string }) | undefined;

/**
 * Pulls the last 12 months of orders from a store connection (read-only),
 * works out RFM segments and monthly cohorts, and saves them as a snapshot.
 * Orders themselves aren't stored. With WORKER_ENABLED=true the worker does
 * the same (commerce_sync job with mode "segments") as the person who asked.
 */
export async function buildSegments(_: SegmentsState, fd: FormData): Promise<SegmentsState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can build segments." };
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("id, provider, settings, external_id, account_label, scopes")
    .eq("id", text(fd, "id", 60))
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Store connection not found." };
  const provider = conn.provider;
  const settings = (conn.settings ?? {}) as CommerceSettings;

  if (workerEnabled()) {
    // enqueue_job also limits each workspace to 200 background jobs an hour.
    const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "commerce_sync", payload: { connection_id: conn.id, mode: "segments" } });
    if (error || !requestId) {
      if (error) console.error("[insights] enqueue_job failed", error.code ?? "", error.message);
      return { error: userMessage(error, "We couldn't start building segments. Try again.") };
    }
    return { ok: "Reading orders in the background.", requestId: String(requestId) };
  }

  try {
    const c = await openConnector({ provider, settings, apps: commerceApps(), port: commerceSecretPort(supabase, ws, { ...conn, provider }) });
    const { orders, since, partial } = await pullRecentOrders(c);
    const snapshot = buildSnapshot(orders, { asOf: new Date().toISOString(), since, currency: settings.currency ?? null, partial });
    const { error } = await supabase.from("customer_snapshots").upsert(
      {
        connection_id: conn.id,
        workspace_id: ws.id,
        computed_at: new Date().toISOString(),
        orders: snapshot.orders,
        customers: snapshot.customers,
        currency: snapshot.currency,
        data: snapshot,
      },
      { onConflict: "connection_id" },
    );
    if (error) throw new Error(`save snapshot: ${error.message}`);
    refresh();
    return { ok: segmentsDoneMessage(snapshot) };
  } catch (e) {
    console.error(`[insights] ${provider} segments failed`, e instanceof Error ? e.message : e);
    return { error: segmentsErrorMessage(provider) };
  }
}
