// RunServices for the worker: everything a playbook run does to a workspace,
// through the same database functions and code the app already uses
// (add_companies, lists, enrichment, scoring, import_lead_batch,
// merge_companies, deals, create_outreach_batch, request_outreach_approval,
// partners and tracked links). Writes run as the person who started the run,
// so row-level security and every function's own checks apply; reads that
// only look up the run's own workspace use the service role with a
// workspace filter.

import { randomBytes } from "node:crypto";
import type { Company } from "@climbos/leads";
import { hostOf, politeMap, scoreStoredCompany, type StoredCompany } from "@climbos/leads";
import { looksLikeInjection } from "@climbos/plan/ai";
import type { BatchItem, CompanyFacts, CompanySummary, CopyService, DealSummary, DraftService, RunServices } from "@climbos/runs";
import type { Database, Queryable } from "./db";
import { enrichOneCompany, loadPaidBudget, type EnrichDeps } from "./tasks/enrich-company";
import { searchCached, type LeadSearchDeps } from "./tasks/lead-search";
import { loadProfile } from "./tasks/rescore";
import { BULK_CONCURRENCY, BULK_DOMAIN_GAP_MS } from "./tasks/bulk-enrich";
import { contentServices } from "./playbook-services-content";

export type PlaybookServiceDeps = {
  db: Database;
  leads: Omit<LeadSearchDeps, "db">;
  enrich: Omit<EnrichDeps, "db">;
  drafts: DraftService;
  /** AI copy for the content, ads, experiments and insights playbooks (posts, replies, offers). */
  copy?: CopyService;
  /** The app's public address, for referral links (APP_URL). */
  appUrl: string;
  /** Enrichment politeness (tests set these to zero). */
  enrichGapMs?: number;
};

export type RunIdentity = { workspaceId: string; userId: string; runId: string; requestId: string | null };

const host = (d: string | null | undefined) => (d ? d.toLowerCase().replace(/^www\./, "").replace(/\/.*$/, "") : null);

const companyRow = (c: Company) => ({
  name: c.name,
  domain: host(c.domain),
  website: c.website,
  phone: c.phone,
  email: c.email,
  address: c.address,
  city: c.city,
  postcode: c.postcode,
  country: c.country,
  category: c.category,
  lat: c.lat,
  lon: c.lon,
  source: c.source,
});

type Found = { id: string; domain: string | null; lname: string; sid: string | null; addr: string };

async function matching(q: Queryable, ws: string, rows: { domain: string | null; name: string }[]): Promise<Found[]> {
  const domains = [...new Set(rows.map((r) => host(r.domain)).filter((d): d is string => !!d))];
  const names = [...new Set(rows.map((r) => r.name.trim().toLowerCase()).filter(Boolean))];
  return (
    await q.query<Found>(
      `select id, domain, lower(name) as lname, source ->> 'id' as sid, lower(coalesce(address, '')) as addr
       from public.companies where workspace_id = $1 and (domain = any($2::text[]) or lower(name) = any($3::text[]))`,
      [ws, domains, names],
    )
  ).rows;
}

function pick(found: Found[], c: { domain: string | null; name: string; address?: string | null; source?: Company["source"] }): Found | undefined {
  const d = host(c.domain);
  if (d) return found.find((f) => f.domain === d);
  const n = c.name.trim().toLowerCase();
  const sid = c.source && "id" in c.source ? c.source.id : null;
  return (
    found.find((f) => !f.domain && f.lname === n && ((sid && f.sid === sid) || f.addr === (c.address ?? "").toLowerCase())) ??
    found.find((f) => !f.domain && f.lname === n)
  );
}

const ROLE_RANK = `case p.seniority when 'owner' then 0 when 'director' then 1 when 'manager' then 2 else 3 end`;

export function playbookServices(deps: PlaybookServiceDeps, run: RunIdentity): RunServices {
  const { db } = deps;
  const ws = run.workspaceId;
  const asUser = <T>(fn: (q: Queryable) => Promise<T>) => db.asUser(run.userId, fn);
  const asService = <T>(fn: (q: Queryable) => Promise<T>) => db.asService(fn);

  const companies = async (ids: string[]): Promise<CompanySummary[]> => {
    if (!ids.length) return [];
    const rows = (
      await asService((q) =>
        q.query<{ id: string; name: string; website: string | null; domain: string | null; category: string | null; city: string | null; fit_score: number | null; enriched: boolean; has_details: boolean; with_email: number }>(
          `select c.id, c.name, c.website, c.domain, c.category, c.city, c.fit_score, c.enriched_at is not null as enriched,
             (c.phone is not null or c.email is not null or c.website is not null) as has_details,
             (select count(*) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id and p.email is not null
                and p.kind = 'business' and coalesce(p.email_status, 'unverified') <> 'invalid' and p.unsubscribed_at is null)::integer as with_email
           from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
          [ws, ids],
        ),
      )
    ).rows;
    const by = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const r = by.get(id);
      return r ? [{ id: r.id, name: r.name, website: r.website, domain: r.domain, category: r.category, city: r.city, fitScore: r.fit_score, enriched: r.enriched, hasDetails: r.has_details, contactsWithEmail: r.with_email }] : [];
    });
  };

  const deals = async (ids: string[]): Promise<DealSummary[]> => {
    if (!ids.length) return [];
    return (
      await asService((q) =>
        q.query<DealSummary>(
          `select d.id, d.title, d.stage::text as stage, d.company_id as "companyId", co.name as "companyName", d.contact_id as "contactId",
             p.full_name as "contactName", p.email, floor(extract(epoch from now() - d.updated_at) / 86400)::integer as "idleDays",
             to_char(d.expected_close_on, 'YYYY-MM-DD') as "closeOn"
           from public.deals d
           left join public.companies co on co.id = d.company_id and co.workspace_id = d.workspace_id
           left join public.contacts p on p.id = d.contact_id and p.workspace_id = d.workspace_id
           where d.workspace_id = $1 and d.id = any($2::uuid[])`,
          [ws, ids],
        ),
      )
    ).rows;
  };

  return {
    leads: {
      scoreProfile: () => asUser((q) => loadProfile(q, ws)),
      async search(q, onProgress) {
        const r = await searchCached({ db, ...deps.leads }, q.category, q.place, (u) => onProgress?.(u.detail ? `${u.stage.toLowerCase()}: ${u.detail}` : u.stage.toLowerCase()));
        return { companies: r.companies.slice(0, q.limit), ...(r.notice ? { notice: r.notice } : {}) };
      },
      async existing(cands) {
        if (!cands.length) return [];
        const found = await asService((q) => matching(q, ws, cands));
        return cands.map((c) => !!pick(found, c));
      },
      async addCompanies(rows) {
        if (!rows.length) return [];
        return asUser(async (q) => {
          const before = new Set((await matching(q, ws, rows)).map((f) => f.id));
          for (let i = 0; i < rows.length; i += 500) {
            await q.query("select public.add_companies($1, $2::jsonb)", [ws, JSON.stringify(rows.slice(i, i + 500).map(companyRow))]);
          }
          const after = await matching(q, ws, rows);
          return rows.map((c) => {
            const f = pick(after, c);
            return f ? { id: f.id, created: !before.has(f.id) } : null;
          });
        });
      },
      list: (name) =>
        asUser(async (q) => {
          const clean = name.trim().slice(0, 80) || "Prospects";
          const found = (await q.query<{ id: string; kind: string }>("select id, kind from public.lead_lists where workspace_id = $1 and name = $2", [ws, clean])).rows[0];
          if (found?.kind === "static") return { id: found.id, created: false };
          const use = found ? `${clean.slice(0, 70)} (list)` : clean;
          const again = found ? (await q.query<{ id: string; kind: string }>("select id, kind from public.lead_lists where workspace_id = $1 and name = $2", [ws, use])).rows[0] : undefined;
          if (again?.kind === "static") return { id: again.id, created: false };
          const id = (await q.query<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, $2, 'static') returning id", [ws, use])).rows[0]!.id;
          return { id, created: true };
        }),
      addToList: (listId, ids) =>
        ids.length
          ? asUser(async (q) =>
              (
                await q.query<{ company_id: string }>(
                  `insert into public.lead_list_members (list_id, company_id, workspace_id)
                   select $1, c.id, $3 from public.companies c where c.workspace_id = $3 and c.id = any($2::uuid[])
                   on conflict (list_id, company_id) do nothing returning company_id`,
                  [listId, ids, ws],
                )
              ).rows.map((r) => r.company_id),
            )
          : Promise.resolve([]),
      async enrich(ids, onProgress) {
        if (!ids.length) return { done: 0, failed: 0, skipped: 0 };
        const enrichDeps: EnrichDeps = { db, ...deps.enrich };
        const rows = (await asService((q) => q.query<{ id: string; website: string | null; domain: string | null }>("select id, website, domain from public.companies where workspace_id = $1 and id = any($2::uuid[])", [ws, ids]))).rows;
        const paid = await asService((q) => loadPaidBudget(q, ws, enrichDeps.paidCostCredits));
        let finished = 0;
        const results = await politeMap(
          rows,
          async (c) => {
            const r = await enrichOneCompany(enrichDeps, ws, c.id, { trigger: "bulk", requestId: run.requestId, requestedBy: run.userId, ...paid });
            onProgress?.(++finished, rows.length);
            return r;
          },
          { concurrency: BULK_CONCURRENCY, gapMs: deps.enrichGapMs ?? BULK_DOMAIN_GAP_MS, keyOf: (c) => (c.domain || (c.website ? hostOf(c.website) : c.id)).toLowerCase() },
        );
        const done = results.filter((r) => r.ok && r.value.ok).length;
        const skipped = results.filter((r) => !r.ok && !("error" in r)).length;
        return { done, failed: results.length - done - skipped, skipped };
      },
      async rescore(ids) {
        if (!ids.length) return;
        await asUser(async (q) => {
          const profile = await loadProfile(q, ws);
          const rows = (
            await q.query<StoredCompany & { id: string }>(
              `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring,
                 coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                           from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts
               from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
              [ws, ids],
            )
          ).rows;
          const scores = rows.map((c) => ({ id: c.id, ...scoreStoredCompany(c, profile) }));
          if (scores.length) await q.query("select public.apply_fit_scores($1, $2::jsonb)", [ws, JSON.stringify(scores)]);
        });
      },
      companies,
      importBatch: (batchId) =>
        asUser(async (q) => {
          const r = (await q.query<{ r: { added: number; skipped: unknown[] } }>("select public.import_lead_batch($1, $2) as r", [ws, batchId])).rows[0]?.r;
          // import_leads() records the import in this transaction: same timestamp, same person.
          const importId = (await q.query<{ id: string }>("select id from public.lead_imports where workspace_id = $1 and created_by = $2 and created_at = now() order by id limit 1", [ws, run.userId])).rows[0]?.id;
          if (!r || !importId) throw new Error("The import didn't return a result.");
          const companyIds = (await q.query<{ id: string }>("select id from public.companies where workspace_id = $1 and source ->> 'import_id' = $2", [ws, importId])).rows.map((x) => x.id);
          const contacts = (
            await q.query<{ id: string; email: string | null; companyId: string | null }>(
              `select id, lower(email) as email, company_id as "companyId" from public.contacts where workspace_id = $1 and source ->> 'import_id' = $2`,
              [ws, importId],
            )
          ).rows;
          return { importId, added: Number(r.added) || 0, skipped: Array.isArray(r.skipped) ? r.skipped.length : 0, companyIds, contacts };
        }),
      mergeDuplicates: ({ companyIds, contactIds }) =>
        asUser(async (q) => {
          const out: { keep: string; merged: string[]; kind: "company" | "contact"; label: string }[] = [];
          const scope = new Set([...companyIds, ...contactIds]);
          for (const kind of ["company", "contact"] as const) {
            const groups = (await q.query<{ members: string[]; confidence: number }>(`select members, confidence from public.duplicate_${kind === "company" ? "companies" : "contacts"}($1, 200)`, [ws])).rows;
            for (const g of groups) {
              if (Number(g.confidence) < 0.95 || !g.members.some((m) => scope.has(m))) continue;
              const table = kind === "company" ? "companies" : "contacts";
              const rows = (await q.query<{ id: string; label: string | null }>(`select id, ${kind === "company" ? "name" : "coalesce(full_name, email)"} as label from public.${table} where workspace_id = $1 and id = any($2::uuid[]) order by created_at, id`, [ws, g.members])).rows;
              if (rows.length < 2) continue;
              // Keep the oldest row that wasn't just imported (else the oldest).
              const keep = rows.find((r) => !scope.has(r.id)) ?? rows[0]!;
              const others = rows.filter((r) => r.id !== keep.id).map((r) => r.id);
              await q.query(`select public.merge_${kind === "company" ? "companies" : "contacts"}($1, $2::uuid[])`, [keep.id, others]);
              out.push({ keep: keep.id, merged: others, kind, label: `Merged ${others.length} duplicate ${kind === "company" ? (others.length === 1 ? "company" : "companies") : others.length === 1 ? "person" : "people"} into ${keep.label ?? "the older record"}` });
            }
          }
          return out;
        }),
    },

    pipeline: {
      async openDeals(ids) {
        if (!ids.length) return new Set();
        const rows = (await asService((q) => q.query<{ company_id: string }>("select distinct company_id from public.deals where workspace_id = $1 and company_id = any($2::uuid[]) and stage not in ('won', 'lost')", [ws, ids]))).rows;
        return new Set(rows.map((r) => r.company_id));
      },
      createDeals: (rows) =>
        rows.length
          ? asUser(async (q) =>
              (
                await q.query<{ id: string; companyId: string; title: string }>(
                  `insert into public.deals (workspace_id, title, company_id, contact_id, source, created_by)
                   select $1, x.title, x.company_id, x.contact_id, 'make_it_happen', $3
                   from jsonb_to_recordset($2::jsonb) as x(title text, company_id uuid, contact_id uuid)
                   returning id, company_id as "companyId", title`,
                  [ws, JSON.stringify(rows.map((r) => ({ title: r.title.slice(0, 200), company_id: r.companyId, contact_id: r.contactId ?? null }))), run.userId],
                )
              ).rows,
            )
          : Promise.resolve([]),
      deals,
      setStage: (id, stage) =>
        asUser(async (q) => {
          const prev = (await q.query<{ stage: DealSummary["stage"] }>("select stage::text as stage from public.deals where id = $1 and workspace_id = $2 for update", [id, ws])).rows[0];
          if (!prev) return null;
          await q.query("update public.deals set stage = $3::public.deal_stage where id = $1 and workspace_id = $2", [id, ws, stage]);
          return { previous: prev.stage };
        }),
    },

    outreach: {
      async sendingProblem() {
        const r = (
          await asService((q) =>
            q.query<{ provider: string | null; status: string | null; postal: string | null }>(
              "select m.provider, m.status::text as status, s.postal_address as postal from public.outreach_sender($1) s left join lateral public.outreach_own_mailbox($1) m on true",
              [ws],
            ),
          )
        ).rows[0];
        if (!r?.provider) return "Connect your Gmail or Outlook first, then try again.";
        if (r.status !== "connected") return `Reconnect your ${r.provider === "gmail" ? "Gmail" : "Outlook"} mailbox, then try again.`;
        if (!r.postal) return "Add your business's postal address in Business profile first: every outreach email has to show it.";
        return null;
      },
      createBatch: async ({ name, companies: targets }) => {
        const ids = [...new Set(targets.map((t) => t.companyId))];
        if (!ids.length) return null;
        try {
          return await asUser(async (q) => {
            const listName = `${name.slice(0, 50)} · ${new Date().toISOString().slice(0, 10)} ${randomBytes(2).toString("hex")}`;
            const listId = (await q.query<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, $2, 'static') returning id", [ws, listName])).rows[0]!.id;
            await q.query(
              `insert into public.lead_list_members (list_id, company_id, workspace_id)
               select $1, c.id, $3 from public.companies c where c.workspace_id = $3 and c.id = any($2::uuid[]) on conflict do nothing`,
              [listId, ids, ws],
            );
            const batchId = (await q.query<{ id: string }>("select public.create_outreach_batch($1, $2, $3, false) as id", [ws, name.slice(0, 120), listId])).rows[0]!.id;
            // One person per company: the one asked for, else the most senior with the best-checked address.
            const wanted = targets.filter((t) => t.contactId).map((t) => t.contactId as string);
            await q.query(
              `delete from public.outreach_items i using (
                 select x.id, row_number() over (partition by x.company_id order by (x.contact_id = any($3::uuid[])) desc,
                   (p.email_status = 'valid') desc, ${ROLE_RANK}, x.created_at, x.id) as n
                 from public.outreach_items x join public.contacts p on p.id = x.contact_id
                 where x.batch_id = $1 and x.workspace_id = $2
               ) r where i.id = r.id and r.n > 1`,
              [batchId, ws, wanted],
            );
            const items = (
              await q.query<BatchItem>(
                `select i.id as "itemId", i.contact_id as "contactId", i.company_id as "companyId", i.email,
                   p.full_name as name, coalesce(nullif(btrim(p.first_name), ''), split_part(nullif(btrim(p.full_name), ''), ' ', 1)) as "firstName", p.role
                 from public.outreach_items i join public.contacts p on p.id = i.contact_id
                 where i.batch_id = $1 and i.workspace_id = $2 order by i.created_at, i.id`,
                [batchId, ws],
              )
            ).rows;
            return { batchId, listId, items };
          });
        } catch (e) {
          // "No one on this list can be contacted": nothing was made (the transaction rolled back).
          if ((e as { code?: string }).code === "P0001") return null;
          throw e;
        }
      },
      setSteps: (batchId, steps) =>
        asUser(async (q) => {
          await q.query("update public.outreach_batches set steps = $3::jsonb where id = $1 and workspace_id = $2", [batchId, ws, JSON.stringify(steps)]);
        }),
      setMessage: (itemId, m, sendAfter) =>
        asUser(async (q) => {
          await q.query("select public.set_outreach_item_message($1, $2, $3, $4::timestamptz)", [itemId, m.subject, m.body, sendAfter ? `${sendAfter}T09:00:00Z` : null]);
        }),
      requestApproval: (batchId) =>
        asUser(async (q) => ({ approvalId: (await q.query<{ id: string }>("select public.request_outreach_approval($1) as id", [batchId])).rows[0]!.id })),
      async companyFacts(ids): Promise<CompanyFacts[]> {
        if (!ids.length) return [];
        const rows = (
          await asService((q) =>
            q.query<{ id: string; name: string; website: string | null; category: string | null; city: string | null; tech: { name?: string }[] | null; hiring: { open_roles?: number } | null; signals: string[] | null; employees: string | null }>(
              `select c.id, c.name, c.website, c.category, c.city, c.tech, c.hiring, c.facts -> 'employees' ->> 'count' as employees,
                 (select array_agg(s.title order by s.detected_at desc) from (select title, detected_at from public.company_signals s
                    where s.company_id = c.id and s.workspace_id = c.workspace_id order by detected_at desc limit 3) s) as signals
               from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
              [ws, ids],
            ),
          )
        ).rows;
        const clean = (s: string) => (looksLikeInjection(s) ? null : s.replace(/\s+/g, " ").trim().slice(0, 160));
        return rows.map((r) => {
          const facts: string[] = [];
          if (r.category) facts.push(`${r.name} is a ${r.category.replace(/_/g, " ")}${r.city ? ` in ${r.city}` : ""}`);
          const tech = (Array.isArray(r.tech) ? r.tech : []).map((t) => t?.name).filter((t): t is string => !!t).slice(0, 3);
          if (tech.length) facts.push(`Their website uses ${tech.join(", ")}`);
          const open = Number(r.hiring?.open_roles ?? 0);
          if (open > 0) facts.push(`They are hiring (${open} open ${open === 1 ? "role" : "roles"})`);
          if (r.employees && Number(r.employees) > 0) facts.push(`About ${Number(r.employees)} employees`);
          for (const s of r.signals ?? []) facts.push(`Recent change: ${s}`);
          return { companyId: r.id, name: r.name, website: r.website, category: r.category, city: r.city, facts: facts.map(clean).filter((f): f is string => !!f).slice(0, 6) };
        });
      },
    },

    partners: {
      createPartner: (input) =>
        asUser(async (q) => ({
          id: (
            await q.query<{ id: string }>(
              `insert into public.partners (workspace_id, kind, name, email, niche, location, stage, notes, created_by)
               values ($1, 'referrer', $2, $3, $4, $5, 'prospect', $6, $7) returning id`,
              [ws, input.name.slice(0, 200), input.email, input.niche, input.location, input.website ? `Website: ${input.website}` : null, run.userId],
            )
          ).rows[0]!.id,
        })),
      createReferralLink: ({ partnerId, destination, label, prefix }) =>
        asUser(async (q) => {
          for (let i = 0; i < 5; i++) {
            const code = `${prefix}-${randomBytes(3).toString("hex")}`;
            const row = (
              await q.query<{ id: string }>(
                "insert into public.tracked_links (workspace_id, code, destination, partner_id, label, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (code) do nothing returning id",
                [ws, code, destination, partnerId, label, run.userId],
              )
            ).rows[0];
            if (row) return { id: row.id, code, url: `${deps.appUrl.replace(/\/+$/, "")}/l/${code}` };
          }
          throw new Error("Couldn't make a referral code. Try again.");
        }),
    },

    drafts: deps.drafts,
    ...contentServices({ db, ...(deps.copy ? { copy: deps.copy } : {}) }, run),

    async sender() {
      const r = (
        await asService((q) =>
          q.query<{ business: string; offerings: string | null; customers: string | null; website: string | null }>(
            `select s.sender_name as business, b.offerings, b.customers, b.website_url as website
             from public.outreach_sender($1) s left join public.business_profiles b on b.workspace_id = $1`,
            [ws],
          ),
        )
      ).rows[0];
      return { business: r?.business ?? "our team", offerings: r?.offerings ?? null, customers: r?.customers ?? null, website: r?.website ?? null };
    },
  };
}
