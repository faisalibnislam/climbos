// The site and Search Console services for playbook runs (growth plan and
// Measure playbooks): the stored site audit, a fresh audit through the
// site_audit job, PageSpeed Insights with its findings, safe link checks,
// climbOS landing pages (changed as drafts by the run's owner, publishing
// through request_page_publish), AI titles paid from the run's reservation,
// and Search Console read live through the workspace's Google connection,
// paging through every row (daily_facts hold no per-page numbers).

import { checkLinkStatus, isCrawlableUrl, normaliseSiteUrl, pageSpeedReport } from "@climbos/seo";
import type { BusinessDetails, LandingPage, PuckData, SearchConsoleService, SearchRow, SiteAudit, SiteIssue, SitePage, SiteService, SpeedReport, TitleInput, TitleOutcome } from "@climbos/runs";
import type { Database, Queryable } from "./db";
import type { RunIdentity } from "./playbook-services";
import { open, parseKey } from "./secrets";

export type GoogleEnv = { connectionsKey?: string; clientId?: string; clientSecret?: string };

export type SiteServiceDeps = {
  /** PageSpeed with findings; defaults to Google's API with PAGESPEED_API_KEY. */
  pageSpeed?: (url: string) => Promise<SpeedReport>;
  /** One link's final status; defaults to an SSRF-checked request. */
  checkLink?: (url: string) => Promise<number>;
  /** Runs a queued site_audit request. Tests run the task inline; by default the worker picks it up and this waits. */
  runAuditJob?: (requestId: string) => Promise<void>;
  /** How long to wait for an audit (default 6 minutes) and how often to look. */
  auditWaitMs?: number;
  pollMs?: number;
  /** AI titles (makeRunTitleWriter); without it every title is written from a plain pattern. */
  titles?: (input: TitleInput) => Promise<TitleOutcome>;
  /** CONNECTIONS_KEY and GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; default from the environment. */
  google?: GoogleEnv;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type AuditRow = { id: string; url: string; finished_at: string; pages: unknown; issues: unknown; pagespeed: { performance?: number | null; lcpMs?: number | null } | null; stats: { stoppedBecause?: string } | null };

const strs = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);

function toAudit(r: AuditRow): SiteAudit {
  const pages: SitePage[] = (Array.isArray(r.pages) ? r.pages : []).slice(0, 200).map((p: Record<string, unknown>) => {
    const c = (p.contact ?? null) as Record<string, unknown> | null;
    return {
      url: String(p.url ?? ""),
      status: Number(p.status) || 0,
      finalUrl: String(p.finalUrl ?? p.url ?? ""),
      title: typeof p.title === "string" ? p.title : null,
      metaDescription: typeof p.metaDescription === "string" ? p.metaDescription : null,
      h1: strs(p.h1, 5),
      wordCount: Number(p.wordCount) || 0,
      noindex: p.noindex === true,
      responseMs: Number(p.responseMs) || 0,
      ...(p.inSitemap === true ? { inSitemap: true } : {}),
      ...(c ? { contact: { phones: strs(c.phones), emails: strs(c.emails), addresses: strs(c.addresses), names: strs(c.names), schemaTypes: strs(c.schemaTypes) } } : {}),
    };
  });
  const issues: SiteIssue[] = (Array.isArray(r.issues) ? r.issues : []).map((i: Record<string, unknown>) => ({
    code: String(i.code ?? ""),
    severity: String(i.severity ?? ""),
    title: String(i.title ?? ""),
    pages: strs(i.pages, 500),
    count: Number(i.count) || 0,
    ...(Array.isArray(i.links)
      ? { links: (i.links as Record<string, unknown>[]).slice(0, 200).map((l) => ({ from: String(l.from ?? ""), to: String(l.to ?? ""), text: typeof l.text === "string" ? l.text : null, status: Number(l.status) || 0 })) }
      : {}),
  }));
  return {
    id: r.id,
    url: r.url,
    finishedAt: new Date(r.finished_at).toISOString(),
    pages,
    issues,
    mobile: r.pagespeed ? { performance: r.pagespeed.performance ?? null, lcpMs: r.pagespeed.lcpMs ?? null } : null,
    stoppedBecause: r.stats?.stoppedBecause ?? null,
  };
}

const AUDIT_COLUMNS = "id, url, finished_at, pages, issues, pagespeed, stats";

type PageRow = { id: string; slug: string; title: string; status: "draft" | "published"; seo_title: string | null; seo_description: string | null; data: PuckData; updated_at: string; ws_slug: string };

function googleEnv(deps: SiteServiceDeps): GoogleEnv {
  const env = deps.env ?? process.env;
  return deps.google ?? { connectionsKey: env.CONNECTIONS_KEY?.trim() || undefined, clientId: env.GOOGLE_CLIENT_ID?.trim() || undefined, clientSecret: env.GOOGLE_CLIENT_SECRET?.trim() || undefined };
}

const hostOf = (u: string | null | undefined) => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "").toLowerCase() : null;
  } catch {
    return null;
  }
};

/** The Search Console property for the business's website: the one chosen in Measure, else the one matching the site, else the only one. */
export function pickSearchSite(settings: { searchConsoleSite?: unknown; searchConsoleSites?: unknown }, website: string | null): string | null {
  if (typeof settings.searchConsoleSite === "string" && settings.searchConsoleSite) return settings.searchConsoleSite;
  const sites = strs(settings.searchConsoleSites, 200);
  const host = hostOf(website);
  const match = host ? sites.find((s) => s === `sc-domain:${host}`) ?? sites.find((s) => hostOf(s) === host) : undefined;
  return match ?? (sites.length === 1 ? sites[0]! : null);
}

export function siteServices(db: Database, deps: SiteServiceDeps, run: RunIdentity & { appUrl: string }): { site: SiteService; searchConsole: SearchConsoleService } {
  const ws = run.workspaceId;
  const asUser = <T>(fn: (q: Queryable) => Promise<T>) => db.asUser(run.userId, fn);
  const asService = <T>(fn: (q: Queryable) => Promise<T>) => db.asService(fn);
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);

  const audit = async (id?: string): Promise<SiteAudit | null> => {
    const r = (
      await asService((q) =>
        q.query<AuditRow>(
          `select ${AUDIT_COLUMNS} from public.site_audits where workspace_id = $1 and status = 'done' and ($2::uuid is null or id = $2) order by started_at desc limit 1`,
          [ws, id ?? null],
        ),
      )
    ).rows[0];
    return r ? toAudit(r) : null;
  };

  const business = async (): Promise<BusinessDetails> => {
    const r = (
      await asService((q) =>
        q.query<{ name: string; sender: string | null; address: string | null; website: string | null; locations: string[] | null; offerings: string | null; customers: string | null; model: string | null }>(
          `select w.name, b.sender_name as sender, b.postal_address as address, b.website_url as website, b.locations, b.offerings, b.customers, b.business_model::text as model
           from public.workspaces w left join public.business_profiles b on b.workspace_id = w.id where w.id = $1`,
          [ws],
        ),
      )
    ).rows[0];
    return { name: r?.sender?.trim() || r?.name || "Your business", website: r?.website ?? null, address: r?.address ?? null, locations: r?.locations ?? [], offerings: r?.offerings ?? null, customers: r?.customers ?? null, businessModel: r?.model ?? null };
  };

  const backupHash = async (pageId: string) => {
    await asService((q) =>
      q.query(
        "update public.playbook_page_backups b set after_hash = public.landing_page_hash(p) from public.landing_pages p where b.run_id = $1 and b.page_id = $2 and p.id = b.page_id",
        [run.runId, pageId],
      ),
    );
  };

  // Search Console: one access token per run.
  let token: { value: string; until: number } | null = null;
  let conn: { id: string; site: string; sealed: string } | null = null;

  const searchStatus = async (): Promise<{ ok: true; site: string } | { ok: false; reason: string }> => {
    const row = (
      await asService((q) =>
        q.query<{ id: string; status: string; settings: Record<string, unknown>; secret_ciphertext: string | null }>(
          "select id, status::text, settings, secret_ciphertext from public.connections where workspace_id = $1 and provider = 'google' order by (status = 'connected') desc, updated_at desc limit 1",
          [ws],
        ),
      )
    ).rows[0];
    if (!row) return { ok: false, reason: "Connect Google Search Console first: it's the only place Google shares search clicks per page." };
    if (row.status !== "connected" || !row.secret_ciphertext) return { ok: false, reason: "Reconnect Google in Measure: the connection stopped working." };
    const env = googleEnv(deps);
    if (!env.connectionsKey || !env.clientId || !env.clientSecret) return { ok: false, reason: "Search Console can't be read from this climbOS server yet (its Google sign-in keys aren't set). The climbOS team has to add them." };
    const site = pickSearchSite(row.settings ?? {}, (await business()).website);
    if (!site) return { ok: false, reason: "Choose your Search Console site in Measure, then run this again." };
    conn = { id: row.id, site, sealed: row.secret_ciphertext };
    return { ok: true, site };
  };

  const accessToken = async (): Promise<string> => {
    if (token && token.until > Date.now()) return token.value;
    if (!conn) {
      const s = await searchStatus();
      if (!s.ok) throw new Error(s.reason);
    }
    const env = googleEnv(deps);
    const refresh = open(conn!.sealed, parseKey(env.connectionsKey!));
    const res = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: env.clientId!, client_secret: env.clientSecret!, refresh_token: refresh }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !body?.access_token) {
      await asUser((q) => q.query("select public.record_connection_error($1, $2)", [conn!.id, "Google sign-in failed during a run. Reconnect Google."])).catch(() => undefined);
      throw new Error("Google didn't accept the saved sign-in. Reconnect Google in Measure, then run this again.");
    }
    token = { value: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 };
    return token.value;
  };

  return {
    site: {
      business,
      latestAudit: () => audit(),
      async runAudit(onProgress) {
        const site = normaliseSiteUrl((await business()).website ?? "");
        if (!site) throw new Error("Add your website in Business profile first, then run this again.");
        // Wait for an audit that's already running instead of starting a second one.
        const running = (await asService((q) => q.query<{ id: string }>("select id from public.site_audits where workspace_id = $1 and status = 'running' and started_at > now() - interval '15 minutes' limit 1", [ws]))).rows[0];
        let auditId = running?.id ?? null;
        let requestId: string | null = null;
        if (!auditId) {
          const started = await asUser(async (q) => {
            const id = (await q.query<{ id: string }>("select public.start_site_audit($1, $2) as id", [ws, site])).rows[0]!.id;
            const job = (await q.query<{ id: string }>("select public.enqueue_job($1, 'site_audit', $2::jsonb) as id", [ws, JSON.stringify({ audit_id: id })])).rows[0]!.id;
            return { id, job };
          });
          auditId = started.id;
          requestId = started.job;
        }
        onProgress?.(`reading ${hostOf(site) ?? "your website"}`, 5);
        if (deps.runAuditJob && requestId) await deps.runAuditJob(requestId);
        const until = Date.now() + (deps.auditWaitMs ?? 6 * 60_000);
        for (;;) {
          const r = (
            await asService((q) =>
              q.query<{ status: string; error: string | null; progress: { detail?: string; percent?: number } | null }>(
                `select a.status::text, a.error, j.progress from public.site_audits a
                 left join public.job_requests j on j.workspace_id = a.workspace_id and j.kind = 'site_audit' and j.payload ->> 'audit_id' = a.id::text
                 where a.id = $1 and a.workspace_id = $2 order by j.created_at desc nulls last limit 1`,
                [auditId, ws],
              ),
            )
          ).rows[0];
          if (r?.status === "done") break;
          if (!r || r.status === "failed") throw new Error(`The website audit didn't finish${r?.error ? `: ${r.error}` : ""}.`);
          if (Date.now() > until) throw new Error("The website audit is taking longer than usual. It carries on by itself; run this again in a few minutes.");
          if (r.progress?.detail) onProgress?.(r.progress.detail, Math.min(95, r.progress.percent ?? 50));
          await sleep(deps.pollMs ?? 2000);
        }
        const done = await audit(auditId);
        if (!done) throw new Error("The website audit finished but couldn't be read.");
        return done;
      },
      async pageSpeed(url) {
        if (deps.pageSpeed) return deps.pageSpeed(url);
        const r = await pageSpeedReport(url, { strategy: "mobile", apiKey: (deps.env ?? process.env).PAGESPEED_API_KEY?.trim() || undefined });
        return { url: r.url, performance: r.performance, lcpMs: r.lcpMs, fcpMs: r.fcpMs, cls: r.cls, totalBytes: r.totalBytes, serverMs: r.serverMs, lcpElement: r.lcpElement, findings: r.findings };
      },
      async checkLinks(urls) {
        const out: Record<string, number> = {};
        const list = [...new Set(urls)].slice(0, 60);
        for (let i = 0; i < list.length; i += 4) {
          await Promise.all(
            list.slice(i, i + 4).map(async (u) => {
              out[u] = !isCrawlableUrl(u) ? 0 : await (deps.checkLink ?? ((x: string) => checkLinkStatus(x)))(u).catch(() => 0);
            }),
          );
        }
        return out;
      },
      async landingPages() {
        const rows = (
          await asService((q) =>
            q.query<PageRow>(
              `select p.id, p.slug, p.title, p.status::text as status, p.seo_title, p.seo_description, p.data, p.updated_at, w.slug as ws_slug
               from public.landing_pages p join public.workspaces w on w.id = p.workspace_id where p.workspace_id = $1 order by p.created_at limit 50`,
              [ws],
            ),
          )
        ).rows;
        const base = run.appUrl.replace(/\/+$/, "");
        return rows.map((r): LandingPage => ({ id: r.id, slug: r.slug, title: r.title, status: r.status, seoTitle: r.seo_title, seoDescription: r.seo_description, data: r.data, updatedAt: new Date(r.updated_at).toISOString(), publicUrl: `${base}/p/${r.ws_slug}/${r.slug}` }));
      },
      async updateLandingPage(id, change, expectUpdatedAt) {
        // Keep the draft as it was (once per run and page), so undo can put it back.
        await asService((q) =>
          q.query(
            `insert into public.playbook_page_backups (run_id, page_id, workspace_id, data, seo_title, seo_description)
             select $1, p.id, p.workspace_id, p.data, p.seo_title, p.seo_description from public.landing_pages p where p.id = $2 and p.workspace_id = $3
             on conflict (run_id, page_id) do nothing`,
            [run.runId, id, ws],
          ),
        );
        const updated = await asUser(async (q) => {
          const sets: string[] = [];
          const args: unknown[] = [id, ws, expectUpdatedAt];
          if (change.data !== undefined) sets.push(`data = $${args.push(JSON.stringify(change.data))}::jsonb`);
          if (change.seoTitle !== undefined) sets.push(`seo_title = $${args.push(change.seoTitle?.slice(0, 70) ?? null)}`);
          if (change.seoDescription !== undefined) sets.push(`seo_description = $${args.push(change.seoDescription?.slice(0, 200) ?? null)}`);
          if (!sets.length) throw new Error("Nothing to change on the page.");
          return (
            await q.query<{ updated_at: string }>(
              `update public.landing_pages set ${sets.join(", ")} where id = $1 and workspace_id = $2 and date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $3::timestamptz) returning updated_at`,
              args,
            )
          ).rows[0];
        });
        if (!updated) throw new Error("A landing page changed while the run was working. Run this again.");
        await backupHash(id);
        return { updatedAt: new Date(updated.updated_at).toISOString() };
      },
      async requestPublish(pageId) {
        const approvalId = (await asUser((q) => q.query<{ id: string }>("select public.request_page_publish($1) as id", [pageId]))).rows[0]!.id;
        await asService((q) => q.query("update public.playbook_page_backups set approval_id = $3 where run_id = $1 and page_id = $2", [run.runId, pageId, approvalId]));
        return { approvalId };
      },
      writeTitles: async (input) => (deps.titles ? deps.titles(input) : { ok: false, reason: "AI isn't set up for runs on this server." }),
      async lastRun(key) {
        const r = (
          await asService((q) =>
            q.query<{ id: string; finished_at: string; outputs: Record<string, unknown> | null }>(
              `select id, finished_at, state -> 'outputs' as outputs from public.playbook_runs
               where workspace_id = $1 and playbook_key = $2 and status = 'done' and id <> $3 order by finished_at desc nulls last limit 1`,
              [ws, key, run.runId],
            ),
          )
        ).rows[0];
        return r ? { runId: r.id, finishedAt: new Date(r.finished_at).toISOString(), outputs: r.outputs ?? {} } : null;
      },
    },

    searchConsole: {
      status: searchStatus,
      async query(sq) {
        if (!conn) {
          const s = await searchStatus();
          if (!s.ok) throw new Error(s.reason);
        }
        const max = Math.max(1, Math.min(sq.max ?? 1000, 100_000));
        const rows: SearchRow[] = [];
        for (let startRow = 0; rows.length < max; ) {
          const rowLimit = Math.min(25_000, max - rows.length);
          const res = await fetchImpl(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(conn!.site)}/searchAnalytics/query`, {
            method: "POST",
            headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
            body: JSON.stringify({
              startDate: sq.start,
              endDate: sq.end,
              dimensions: sq.dimensions,
              rowLimit,
              startRow,
              ...(sq.page ? { dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: sq.page }] }] } : {}),
            }),
            signal: AbortSignal.timeout(30_000),
          });
          if (res.status === 401 || res.status === 403) throw new Error("Google refused access to this Search Console site. Check you still have access, or reconnect Google in Measure.");
          if (!res.ok) throw new Error(`Search Console didn't answer (${res.status}). Try again in a few minutes.`);
          const body = (await res.json()) as { rows?: { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }[] };
          const page = body.rows ?? [];
          for (const r of page) rows.push({ keys: (r.keys ?? []).map(String), clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 });
          if (page.length < rowLimit) break;
          startRow += page.length;
        }
        return rows;
      },
    },
  };
}
