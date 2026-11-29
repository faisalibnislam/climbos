"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { shopify, stripe, woocommerce, type Connector, type Order } from "@climbos/commerce";
import { analyseFeedback, analyseOne, parseDate, parseFeedbackCsv, parseRating } from "@climbos/insights";
import { buildSnapshot } from "@/lib/customer-snapshot";
import { ANALYSIS_ROWS, isFeedbackSource, sourceFrom, type FeedbackSource } from "@/lib/insights";
import { DAY_MS, isCommerceProvider, isoDay, PROVIDER_LABELS, type CommerceProvider, type CommerceSettings } from "@/lib/money";
import { open, WOO_SECRET_PURPOSE } from "@/lib/secrets";
import { selectAll } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Secret = { accessToken?: string; consumerKey?: string; consumerSecret?: string; siteUrl?: string; secretKey?: string };

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

const MAX_TEXT = 10_000;
const MAX_CSV_BYTES = 2_000_000;
const IMPORT_BATCH = 1_000;
// Order pull for segments: same bounds as the Money sync.
const PULL_BUDGET_MS = 230_000;
const MAX_ORDERS = 25_000;

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

/**
 * Recomputes themes over the workspace's recent feedback and writes each
 * row's sentiment and theme keys back, so the stored columns match the page.
 */
async function reanalyse(supabase: Supabase, workspaceId: string): Promise<void> {
  const since = new Date(Date.now() - 365 * DAY_MS).toISOString();
  const data = await selectAll(
    (start, end) =>
      supabase
        .from("feedback")
        .select("id, text, rating, created_at, source")
        .eq("workspace_id", workspaceId)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, end),
    { max: ANALYSIS_ROWS },
  ).catch((e: unknown) => {
    throw new Error(`load feedback: ${e instanceof Error ? e.message : e}`);
  });
  const a = analyseFeedback(data.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })));
  const rows = a.items.map((i) => ({ id: i.id, sentiment: i.sentiment, themes: i.themes }));
  if (!rows.length) return;
  const { error: e2 } = await supabase.rpc("set_feedback_analysis", { ws: workspaceId, rows });
  if (e2) throw new Error(`set_feedback_analysis: ${e2.message}`);
}

/** Adds one piece of feedback typed in by hand. */
export async function addFeedback(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add feedback." };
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
  try {
    await reanalyse(supabase, ws.id);
  } catch (e) {
    console.error("[insights] reanalyse failed", e instanceof Error ? e.message : e);
  }
  refresh();
  return { ok: `Added. It reads as ${a.label}.` };
}

const hashId = (parts: (string | null)[]) => `csv:${createHash("sha256").update(parts.map((p) => p ?? "").join("\u0000")).digest("hex").slice(0, 32)}`;

/** Imports feedback pasted from a spreadsheet or uploaded as a CSV file. Importing the same rows again skips them. */
export async function importFeedback(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can import feedback." };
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
      if (added) refresh();
      return { error: added ? `Imported ${added} rows, then something went wrong. Import again to add the rest.` : "We couldn't import those rows. Check the file and try again." };
    }
    added += Number(data ?? 0);
  }
  try {
    await reanalyse(supabase, ws.id);
  } catch (e) {
    console.error("[insights] reanalyse failed", e instanceof Error ? e.message : e);
  }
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
  const { error } = await supabase.from("feedback").delete().eq("id", text(fd, "id", 60)).eq("workspace_id", ws.id);
  if (error) console.error("[insights] delete failed", error.message);
  else
    await reanalyse(supabase, ws.id).catch((e) => console.error("[insights] reanalyse failed", e instanceof Error ? e.message : e));
  refresh();
}

function connectorFor(provider: CommerceProvider, s: Secret, settings: CommerceSettings): Connector {
  if (provider === "shopify") return shopify({ shop: settings.shop ?? "", accessToken: s.accessToken ?? "" });
  if (provider === "woocommerce") {
    // The store address is sealed with the keys (see the WooCommerce callback).
    if (!s.siteUrl) throw new Error("Disconnect WooCommerce and connect it again so climbOS can read it.");
    return woocommerce({ siteUrl: s.siteUrl, consumerKey: s.consumerKey ?? "", consumerSecret: s.consumerSecret ?? "" });
  }
  return stripe({ secretKey: s.secretKey ?? "" });
}

/**
 * Pulls the last 12 months of orders from a store connection (read-only),
 * works out RFM segments and monthly cohorts, and saves them as a snapshot.
 * Orders themselves aren't stored.
 */
export async function buildSegments(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can build segments." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, provider, settings").eq("id", text(fd, "id", 60)).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Store connection not found." };
  const provider = conn.provider;
  const settings = (conn.settings ?? {}) as CommerceSettings;
  const name = PROVIDER_LABELS[provider];

  try {
    const { data: sealed, error: secretError } = await supabase.rpc("connection_secret", { conn: conn.id });
    if (secretError || !sealed) throw new Error(secretError?.message ?? "No secret stored");
    const c = connectorFor(provider, JSON.parse(open(String(sealed), provider === "woocommerce" ? WOO_SECRET_PURPOSE : undefined)) as Secret, settings);
    const started = Date.now();
    const since = `${isoDay(new Date(started - 365 * DAY_MS))}T00:00:00Z`;
    const orders: Order[] = [];
    let partial = false;
    for await (const o of c.fetchOrders(since)) {
      // Orders changed recently but created earlier come back too; keep the 12-month window.
      if (o.createdAt >= since) orders.push(o);
      if (orders.length >= MAX_ORDERS || Date.now() - started > PULL_BUDGET_MS) {
        partial = true;
        break;
      }
    }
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
    const cut = partial ? " The store is large, so only part of the year's orders were read." : "";
    return { ok: `Built segments for ${snapshot.customers.toLocaleString("en-GB")} customers from ${snapshot.orders.toLocaleString("en-GB")} orders.${cut}` };
  } catch (e) {
    console.error(`[insights] ${provider} segments failed`, e instanceof Error ? e.message : e);
    return { error: `We couldn't read orders from ${name}. Check the connection on the Money page, then try again.` };
  }
}
