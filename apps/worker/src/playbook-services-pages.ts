// RunServices.pages and RunServices.commerce for the worker (pages and money
// playbooks). Writes run as the person who started the run, through
// save_playbook_page_draft() and request_page_publish(); reads of the run's own
// workspace use the service role with a workspace filter. The owner's website
// is read with @climbos/seo's guarded fetch (public addresses only), and the
// store with the same read-only connectors and secrets as commerce_sync.

import { createHash } from "@climbos/platform/crypto";
import { customerKey, isSale, type Order } from "@climbos/commerce";
import { isCommerceProvider, type CommerceSettings } from "@climbos/commerce/providers";
import { openConnector, type CommerceApps } from "@climbos/commerce/sync";
import { summarizeStore, type CommerceService, type FeedbackQuote, type LandingPage, type OrderLite, type PagesService, type PuckData, type SitePageElements } from "@climbos/runs";
import { readPageElements } from "@climbos/seo";
import type { Database, Queryable } from "./db";
import type { RunIdentity } from "./playbook-services";
import { secretPort } from "./tasks/commerce-sync";

export type PagesServiceDeps = {
  /** Reads one page of the owner's site; tests replace it. Defaults to the guarded fetch. */
  readPage?: (url: string) => Promise<SitePageElements>;
  /** CONNECTIONS_KEY and the store apps, as commerce_sync has them. Without a key, orders can't be read live. */
  commerce?: { connectionsKey?: Buffer; apps?: CommerceApps; fetch?: typeof fetch };
};

const STORES = ["shopify", "woocommerce", "stripe"] as const;
const ORDER_LIMITS = { orders: 25_000, budgetMs: 200_000 } as const;

type ConnRow = { id: string; provider: string; settings: CommerceSettings | null; status: string; external_id: string | null; account_label: string | null; scopes: string[] | null; last_synced_at: string | null };

const opaque = (k: string | null) => (k ? createHash("sha256").update(k).digest("hex").slice(0, 24) : null);

/** A sale without personal data. */
export function orderLite(o: Order): OrderLite {
  return {
    createdAt: o.createdAt,
    currency: o.currency,
    subtotal: o.subtotal,
    discounts: o.discounts,
    shipping: o.shipping,
    tax: o.tax,
    total: o.total,
    customer: opaque(customerKey(o)),
    lines: o.lines.map((l) => ({ productId: l.productId, title: l.title.slice(0, 120), quantity: l.quantity, unitPrice: l.unitPrice })),
  };
}

export function pagesServices(db: Database, deps: PagesServiceDeps, run: RunIdentity & { appUrl: string }): { pages: PagesService; commerce: CommerceService } {
  const ws = run.workspaceId;
  const asUser = <T>(fn: (q: Queryable) => Promise<T>) => db.asUser(run.userId, fn);
  const asService = <T>(fn: (q: Queryable) => Promise<T>) => db.asService(fn);
  const readPage = deps.readPage ?? ((url: string) => readPageElements(url));

  const connection = async (): Promise<ConnRow | null> =>
    (
      await asService((q) =>
        q.query<ConnRow>(
          `select id, provider, settings, status::text as status, external_id, account_label, scopes, last_synced_at
           from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'
           order by last_synced_at desc nulls last, updated_at desc limit 1`,
          [ws, STORES],
        ),
      )
    ).rows[0] ?? null;

  const pages: PagesService = {
    async landing(ids) {
      if (!ids.length) return [];
      const rows = (
        await asService((q) =>
          q.query<{ id: string; title: string; slug: string; status: "draft" | "published"; data: PuckData; seo_title: string | null; seo_description: string | null; updated_at: Date | string; ws_slug: string; views: number }>(
            `select p.id, p.title, p.slug, p.status::text as status, p.data, p.seo_title, p.seo_description, p.updated_at, w.slug as ws_slug,
               coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day > current_date - 30), 0)::integer as views
             from public.landing_pages p join public.workspaces w on w.id = p.workspace_id where p.workspace_id = $1 and p.id = any($2::uuid[])`,
            [ws, ids],
          ),
        )
      ).rows;
      const by = new Map(rows.map((r) => [r.id, r]));
      const base = run.appUrl.replace(/\/+$/, "");
      return ids.flatMap((id): LandingPage[] => {
        const r = by.get(id);
        return r
          ? [
              {
                id: r.id,
                title: r.title,
                slug: r.slug,
                status: r.status,
                data: r.data,
                seoTitle: r.seo_title,
                seoDescription: r.seo_description,
                updatedAt: new Date(r.updated_at).toISOString(),
                publicUrl: `${base}/p/${r.ws_slug}/${r.slug}`,
                views30: r.views,
              },
            ]
          : [];
      });
    },
    saveDraft: (pageId, data) =>
      asUser(async (q) => ({
        draftId: (await q.query<{ id: string }>("select public.save_playbook_page_draft($1, $2, $3::jsonb) as id", [run.runId, pageId, JSON.stringify(data)])).rows[0]!.id,
      })),
    async requestPublish(pageId) {
      try {
        const id = await asUser(async (q) => (await q.query<{ id: string }>("select public.request_page_publish($1) as id", [pageId])).rows[0]!.id);
        return { ok: true, approvalId: id };
      } catch (e) {
        // The page's own checks (no blocks, a form without a privacy link, already live) are for the owner to read.
        if ((e as { code?: string }).code === "P0001") return { ok: false, reason: e instanceof Error ? e.message.slice(0, 200) : "It can't be published yet." };
        throw e;
      }
    },
    async inspect(urls) {
      const out: SitePageElements[] = [];
      for (const url of urls.slice(0, 5)) out.push(await readPage(url));
      return out;
    },
    async quotes(ids) {
      if (!ids.length) return [];
      return (
        await asService((q) =>
          q.query<FeedbackQuote>(
            `select id, text, author, rating::float8 as rating, source, to_char(created_at, 'YYYY-MM-DD') as at
             from public.feedback where workspace_id = $1 and id = any($2::uuid[])`,
            [ws, ids],
          ),
        )
      ).rows;
    },
  };

  const commerce: CommerceService = {
    async store() {
      const c = await connection();
      if (!c) return null;
      const totals = (
        await asService((q) =>
          q.query<{ metric: string; v: number }>(
            `select metric, sum(value)::float8 as v from public.daily_facts
             where workspace_id = $1 and source = $2 and dimension = '' and date > current_date - 90 and metric = any($3::text[])
             group by metric`,
            [ws, c.provider, ["orders", "revenue", "discounts", "shipping"]],
          ),
        )
      ).rows;
      return summarizeStore(c, Object.fromEntries(totals.map((t) => [t.metric, t.v])));
    },
    async orders(days) {
      const c = await connection();
      if (!c || !isCommerceProvider(c.provider)) return { ok: false, reason: "No store is connected." };
      const key = deps.commerce?.connectionsKey;
      if (!key) return { ok: false, reason: "Reading orders isn't set up on climbOS's background worker yet." };
      try {
        const conn = { ...c, provider: c.provider };
        const connector = await openConnector({
          provider: c.provider,
          settings: c.settings ?? {},
          apps: deps.commerce?.apps ?? {},
          port: secretPort(db, run.userId, ws, conn, key),
          ...(deps.commerce?.fetch ? { http: { fetch: deps.commerce.fetch } } : {}),
        });
        const since = new Date(Date.now() - days * 86_400_000).toISOString();
        const started = Date.now();
        const out: OrderLite[] = [];
        let partial = false;
        for await (const o of connector.fetchOrders(since)) {
          if (o.createdAt >= since && isSale(o)) out.push(orderLite(o));
          if (out.length >= ORDER_LIMITS.orders || Date.now() - started > ORDER_LIMITS.budgetMs) {
            partial = true;
            break;
          }
        }
        return { ok: true, orders: out, partial };
      } catch {
        return { ok: false, reason: "The store didn't answer. Check the connection in Money and try again." };
      }
    },
  };

  return { pages, commerce };
}
