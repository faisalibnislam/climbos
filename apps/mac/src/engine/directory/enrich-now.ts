import {
  checkEmail as defaultCheckEmail,
  findLinkedInProfile,
  nodeMxResolver,
  splitName,
  toDbStatus,
  type EmailCheck,
  type MxRecord,
  type ReacherVerdict,
  type WebSearch,
  type WebSearchService,
} from "@climbos/leads";
import {
  CallAllowance,
  MANUAL_RUN_MAX,
  addCalls,
  ageDays,
  buildEstimate,
  isFresh,
  outcome,
  paidLine,
  runSentence,
  totalsOf,
  type PaidCalls,
  type PartOutcome,
  type ProviderBudget,
  type TargetResult,
} from "@climbos/leads/manual-run";
import { runGate } from "../../../../worker/src/run-gate";
import { searchesLeft } from "../../../../worker/src/search";
import type { Queryable } from "../../../../worker/src/db";
import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import { rows } from "./duck";
import { directoryFindings, PoliteQueue, type LocalEnrichDeps } from "./enrich";
import { LINKEDIN_SAVE_MIN, LINKEDIN_SEARCH_FIELD, linkedInStates, searchReusable } from "./linkedin-review";
import { personKey, type ChangeInput, type DirectoryModel } from "./merged";

// "Enrich" on Directory people in Find (docs/intelligence-reference.md,
// "Manual runs"): the job request directory_enrich_now updates the Directory
// record itself, so the whole team sees it, and never adds anyone to leads.
// Per person: other records of the same person fill missing fields (phone,
// title, LinkedIn, company; free, local), the email is checked again (syntax,
// mail servers, then Reacher; free) unless it was checked within the
// freshness window, and the LinkedIn profile is looked up by web search only
// with "Include paid lookups" (an Owner or Admin), within the estimate.
// Findings are change rows (directory_changes, synced to the team) folded
// into the merged records here; teammates' Macs fold them in as they arrive.
// The dialog says exactly what was stored (docs/action-results.md): "LinkedIn
// saved" (a confident match, folded in at once), "Possible LinkedIn: review"
// (a weaker one, kept as a note for Accept / Reject) or "No LinkedIn found";
// every paid search is kept (linkedin-review.ts) and reused within 30 days
// instead of paying again; an email no server would confirm is "can't verify",
// stored with its date, never "not checked".
//
//   rpc climbos_directory_enrich_now { ws, person_ids?: number[] | filters + max, include_paid?, force?, dry_run? }
//     -> { job_request_id }

export const DIRECTORY_ENRICH_NOW_KIND = "directory_enrich_now";

export type EnrichNowContext = {
  pg: LocalPg;
  model: DirectoryModel | null;
  requireMember: (caller: RpcCaller, ws: unknown) => Promise<unknown>;
  canEdit: (caller: RpcCaller, ws: string) => Promise<boolean>;
  isTeamAdmin: (caller: RpcCaller) => Promise<boolean>;
  /** Everyone a Find search matches, by id (for "all matching"). */
  matchingIds?: (ws: string, filters: Record<string, unknown>, max: number) => Promise<number[]>;
  /** Mailbox checks and web search (the Directory's enrichment settings). */
  enrich?: Omit<LocalEnrichDeps, "db" | "model">;
  now?: () => number;
  progressEveryMs?: number;
};

type Person = {
  id: number;
  email: string | null;
  linkedin_url: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  company_domain: string | null;
  phone: string | null;
  title: string | null;
};

type MxCache = Map<string, Promise<MxRecord[] | null | false>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 200;

const idsOf = (raw: unknown): number[] =>
  Array.isArray(raw) ? [...new Set(raw.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, MANUAL_RUN_MAX) : [];

const nameOf = (p: Person) => {
  const n = p.full_name ? splitName(p.full_name) : null;
  const first = p.first_name ?? n?.first ?? null;
  const last = p.last_name ?? n?.last ?? null;
  return { first, last, full: p.full_name ?? [first, last].filter(Boolean).join(" ") };
};

export function directoryEnrichNow(ctx: EnrichNowContext): { rpc: RpcOverride; task: (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }) => Promise<void> } {
  const { pg } = ctx;
  const db = pg.db;
  const now = ctx.now ?? Date.now;

  const rpc: RpcOverride = async (a, caller) => {
    const ws = a.ws;
    if (typeof ws !== "string" || !UUID.test(ws)) throw new RestError(403, "42501", "Workspace not found.");
    await ctx.requireMember(caller, ws);
    if (!(await ctx.canEdit(caller, ws))) throw new RestError(403, "42501", "You can't enrich Directory records in this workspace.");
    if (!ctx.model) throw new RestError(400, "P0001", "The Directory isn't set up on this Mac yet.");
    const includePaid = a.include_paid === true;
    if (includePaid && !(await ctx.isTeamAdmin(caller))) throw new RestError(403, "42501", "Only an Owner or Admin can include paid lookups. Run it with free sources, or ask one of them.");
    const ids = idsOf(a.person_ids);
    const filters = a.filters && typeof a.filters === "object" && !Array.isArray(a.filters) ? (a.filters as Record<string, unknown>) : null;
    if (!ids.length && !filters) throw new RestError(400, "22023", "Pick at least one person.");
    const max = Math.min(Math.max(Math.floor(Number(a.max) || MANUAL_RUN_MAX), 1), MANUAL_RUN_MAX);
    const payload = { ...(ids.length ? { person_ids: ids } : { filters, max }), include_paid: includePaid, force: a.force === true, dry_run: a.dry_run === true };
    if (JSON.stringify(payload).length > 60_000) throw new RestError(400, "22023", "Pick fewer people, or use all matching.");
    const id = (
      await db.query<{ id: string }>(
        "insert into public.job_requests (workspace_id, kind, payload, requested_by, progress) values ($1, $2, $3::jsonb, $4, $5::jsonb) returning id",
        [ws, DIRECTORY_ENRICH_NOW_KIND, JSON.stringify(payload), caller.claims.sub ?? null, JSON.stringify({ stage: "Waiting to start", history: [] })],
      )
    ).rows[0]!.id;
    await db.query("select public.dispatch_job_request($1)", [id]);
    return { job_request_id: id };
  };

  const task = async (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }): Promise<void> => {
    const rid = (payload as { request_id?: unknown } | null)?.request_id;
    if (typeof rid !== "string" || !UUID.test(rid)) return;
    const job = (
      await db.query<{ id: string; workspace_id: string; payload: Record<string, unknown>; requested_by: string | null }>(
        `update public.job_requests set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = $2 and status in ('queued', 'running') returning id, workspace_id, payload, requested_by`,
        [rid, DIRECTORY_ENRICH_NOW_KIND],
      )
    ).rows[0];
    if (!job) return;
    const ws = job.workspace_id;
    const model = ctx.model;
    const progress = { stage: "Finding the people", detail: "", percent: 0, history: [] as string[] };
    const to = (stage: string, detail: string, percent?: number) => {
      if (progress.stage !== stage && !progress.history.includes(progress.stage)) progress.history.push(progress.stage);
      Object.assign(progress, { stage, detail, ...(percent !== undefined ? { percent } : {}) });
    };
    let last = 0;
    const save = async (force = false) => {
      if (!force && now() - last < (ctx.progressEveryMs ?? 500)) return;
      last = now();
      await db.query("update public.job_requests set progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify({ ...progress, at: new Date().toISOString() })]);
    };
    const finish = (status: "done" | "failed", result: unknown, error?: string) =>
      db.query("update public.job_requests set status = $2, result = $3::jsonb, error = $4, finished_at = now(), updated_at = now() where id = $1 and status = 'running'", [
        job.id,
        status,
        JSON.stringify(result ?? null),
        error ?? null,
      ]);
    try {
      if (!model) return void (await finish("failed", null, "The Directory isn't set up on this Mac yet."));
      const p = job.payload;
      const force = p.force === true;
      const role = job.requested_by ? (await db.query<{ role: string | null }>("select public.team_role_of($1) as role", [job.requested_by])).rows[0]?.role : null;
      const mayPay = role === "owner" || role === "admin";
      const paid = p.include_paid === true && mayPay;
      let ids = idsOf(p.person_ids);
      if (!ids.length && p.filters && ctx.matchingIds) ids = await ctx.matchingIds(ws, p.filters as Record<string, unknown>, Math.min(Number(p.max) || MANUAL_RUN_MAX, MANUAL_RUN_MAX));
      if (!ids.length) return void (await finish("failed", null, "None of those people are in the Directory any more."));

      // What's known: the people, and when each email was last checked (change rows, any Mac).
      const people = await readPeople(model, ids);
      const keys = people.map((x) => personKey(x)).filter((k): k is string => !!k);
      const checked = new Map(
        (
          await db.query<{ k: string; at: string }>(
            `select record_key as k, max(made_at)::text as at from public.directory_changes
              where record_key = any($1::text[]) and kind = 'finding' and field = 'email_status' and source in ('email_check', 'reacher') group by 1`,
            [keys],
          )
        ).rows.map((r) => [r.k, r.at]),
      );
      // Earlier LinkedIn searches (paid, any Mac) and the decisions on possible matches.
      const li = await linkedInStates(db, keys);
      const svc: WebSearchService | null = ctx.enrich?.searchService ? await ctx.enrich.searchService().catch(() => null) : null;
      const canSearch = !!svc?.available;
      const t = now();
      const calls: PaidCalls = {};
      let fresh = 0;
      let toRun = 0;
      const preview: string[] = [];
      for (const x of people) {
        toRun++;
        const at = checked.get(personKey(x) ?? "") ?? null;
        if (x.email && isFresh("verify", at, t, force)) {
          fresh++;
          if (people.length === 1) preview.push(outcome("verify", "fresh", undefined, ageDays(at, t)).text);
        }
        const n = nameOf(x);
        if (canSearch && !x.linkedin_url && n.first && (x.company_name || x.company_domain) && !searchReusable(li.get(personKey(x) ?? "")?.search, t)) addCalls(calls, { web_search: 1 });
      }
      const budgets: ProviderBudget[] = canSearch ? [{ provider: "web_search", remaining: await searchesLeft(db as unknown as Queryable, ws), cap: null, source: "workspace", perCall: 1 }] : [];
      const estimate = buildEstimate({ targets: people.length, toRun, fresh, calls, budgets });
      if (p.dry_run === true) {
        const n = (v: number) => v.toLocaleString("en-GB");
        return void (await finish("done", { dry_run: true, kind: "enrich", estimate, include_paid_allowed: mayPay, preview, message: `${n(people.length)} Directory ${people.length === 1 ? "record" : "records"} to update for the whole team.` }));
      }
      if (paid && !estimate.fits) return void (await finish("failed", null, estimate.refusal ?? "This would go over the paid budget."));
      const allowance = new CallAllowance(paid ? Object.fromEntries(estimate.rows.map((r) => [r.provider, r.calls])) : {});
      const search: WebSearch | null = paid && svc?.available ? svc.forPurpose("profile") : null;

      const check = ctx.enrich?.checkEmail ?? ((email: string, mxCache: MxCache) => defaultCheckEmail(email, { resolveMx: nodeMxResolver, mxCache }));
      const reacher: ((email: string) => Promise<ReacherVerdict>) | null = ctx.enrich?.reacher ?? (ctx.enrich?.loadReacher ? await ctx.enrich.loadReacher().catch(() => null) : null);
      const mxCache: MxCache = new Map();
      const queue = new PoliteQueue(ctx.enrich?.domainGapMs ?? 5000, Math.min(Math.max(ctx.enrich?.verifierConcurrency ?? 4, 1), 32));
      const items: TargetResult[] = [];
      // What each paid call bought, for the cost line ("Paid: 1 web search: LinkedIn saved.").
      const bought: string[] = [];
      const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      let cancelled = false;
      const slow = { directory: 0, mail: 0, search: 0, saving: 0 };
      const timed = async <T>(k: keyof typeof slow, fn: () => Promise<T>) => {
        const s = now();
        try {
          return await fn();
        } finally {
          slow[k] += now() - s;
        }
      };
      const slowText = () => {
        const total = Object.values(slow).reduce((a, b) => a + b, 0);
        const [k, v] = Object.entries(slow).sort((a, b) => b[1] - a[1])[0]!;
        return total > 2000 && v / total > 0.5 ? { directory: "matching other records is the slow part", mail: "waiting on mail servers is the slow part", search: "the web searches are the slow part", saving: "saving findings is the slow part" }[k as keyof typeof slow] : "";
      };

      for (let i = 0; i < people.length; i += CHUNK) {
        if (helpers.abortSignal?.aborted) throw new Error("Paused while climbOS closes; it carries on at the next launch.");
        const state = (await db.query<{ c: boolean; status: string }>("select cancel_requested_at is not null as c, status from public.job_requests where id = $1", [job.id])).rows[0];
        if (state?.status !== "running") return;
        if (state.c) {
          cancelled = true;
          break;
        }
        for (;;) {
          const why = await runGate()?.paused().catch(() => null);
          if (!why) break;
          to("Paused", `${why} It carries on when resumed.`);
          await save(true);
          await new Promise((r) => setTimeout(r, 5000));
        }
        const batch = people.slice(i, i + CHUNK);
        to("Matching other records", [`${items.length} of ${people.length} people`, slowText()].filter(Boolean).join(" · "), Math.round((items.length / people.length) * 90));
        await save();
        // 1. Other records of the same person fill missing fields (free, local).
        const found = await timed("directory", async () => {
          const c = await model.connect();
          try {
            await c.run(`create or replace temp table e_batch as select * from ${model.store.visibleSql()} where id in (${batch.map((x) => x.id).join(", ")})`);
            return await directoryFindings(c, model);
          } finally {
            await c.run("drop table if exists e_batch").catch(() => {});
            c.closeSync();
          }
        });
        const changes: ChangeInput[] = [];
        for (const person of batch) {
          const key = personKey(person)!;
          const out: PartOutcome[] = [];
          const used: PaidCalls = {};
          const mine = found.filter((f) => f.id === person.id);
          for (const f of mine) {
            changes.push({ record_key: key, person_id: person.id, kind: "finding", field: f.field, value: f.value, source: "directory", confidence: f.confidence, detail: { from_id: f.from, key: f.ix }, made_by: job.requested_by, workspace_id: ws });
            (person as Record<string, unknown>)[f.field] = f.value;
          }
          out.push(mine.length ? outcome("directory_keys", "updated", `From other records: ${mine.map((f) => f.field.replace(/_/g, " ")).join(", ")}`) : outcome("directory_keys", "unchanged", "Other records: nothing to add"));
          // 2. The email, checked again unless it was checked within the window.
          const at = checked.get(key) ?? null;
          let status: string | null = null;
          if (!person.email) out.push(outcome("verify", "not_applicable", "No email on file"));
          else if (isFresh("verify", at, now(), force)) out.push(outcome("verify", "fresh", undefined, ageDays(at, now())));
          else {
            to("Checking emails", [`${items.length} of ${people.length} people`, slowText()].filter(Boolean).join(" · "));
            await save();
            const ch: EmailCheck = await timed("mail", () => check(person.email!, mxCache));
            status = toDbStatus(ch.status);
            let source = "email_check";
            let verified = false;
            if (reacher && (ch.status === "valid" || ch.status === "unknown")) {
              try {
                const host = (ch.checks.mxHosts[0] ?? person.email.split("@")[1] ?? "").toLowerCase();
                status = toDbStatus((await timed("mail", () => queue.run(host, () => reacher(person.email!)))).status);
                source = "reacher";
                verified = status === "valid";
              } catch {
                // The free checks stand.
              }
            }
            changes.push({
              record_key: key,
              person_id: person.id,
              kind: "finding",
              field: "email_status",
              value: status,
              source,
              verified,
              confidence: status === "valid" ? (verified ? 0.98 : 0.7) : status === "invalid" ? 0.95 : 0.5,
              // result: what the check said, so "unknown" (catch-all, or the server won't say) is told apart from never checked.
              detail: { result: status === "unverified" ? "unknown" : status, reason: ch.reason.slice(0, 120), mx: ch.checks.mx, disposable: ch.checks.disposable, role: ch.checks.role },
              made_by: job.requested_by,
              workspace_id: ws,
            });
            out.push(outcome("verify", "updated", status === "unverified" ? "Email checked: can't verify (catch-all, or the server won't say)" : `Email checked: ${status}`));
          }
          // 3. LinkedIn by web search: paid, only with the tick and within the estimate. A search made within the
          //    last 30 days (on any Mac) is reused instead: it was kept even when nothing was saved.
          const n = nameOf(person);
          if (!person.linkedin_url && n.first && (person.company_name || person.company_domain) && status !== "invalid") {
            const state = li.get(key);
            let found: { url: string | null; confidence: number; title: string | null } | undefined;
            let reusedAt: string | null = null;
            if (searchReusable(state?.search, now())) {
              found = state!.search!;
              reusedAt = state!.search!.at;
            } else if (!canSearch) out.push(outcome("linkedin", "not_set_up"));
            else if (!paid || !search) out.push(outcome("linkedin", "paid_off"));
            else if (!allowance.take("web_search")) out.push(outcome("linkedin", "capped"));
            else {
              used.web_search = 1;
              to("Searching the web for LinkedIn profiles", [`${items.length} of ${people.length} people`, slowText()].filter(Boolean).join(" · "));
              await save();
              try {
                const match = await timed("search", () => findLinkedInProfile({ fullName: n.full, first: n.first!, last: n.last }, { name: person.company_name, domain: person.company_domain }, search));
                found = match ? { url: match.url, confidence: match.confidence, title: match.title } : { url: null, confidence: 0, title: null };
                // The paid answer is kept whatever happens next, so nobody pays for it again.
                changes.push({
                  record_key: key,
                  person_id: person.id,
                  kind: "note",
                  field: LINKEDIN_SEARCH_FIELD,
                  value: found.url ?? "",
                  source: "web_search",
                  confidence: found.confidence,
                  detail: { paid: true, ...(found.title ? { title: found.title.slice(0, 200) } : {}) },
                  made_by: job.requested_by,
                  workspace_id: ws,
                });
              } catch (e) {
                out.push(outcome("linkedin", "failed", `LinkedIn search failed: ${e instanceof Error ? e.message.slice(0, 160) : "error"}`));
              }
            }
            if (found) {
              const reused = reusedAt ? `LinkedIn search from ${day(reusedAt)} reused, no new charge: ` : "";
              let said: string;
              if (found.url && state?.decided.get(found.url) === "rejected") {
                said = "No LinkedIn found";
                out.push(outcome("linkedin", "unchanged", `${reused}No LinkedIn found (the possible match was rejected)`));
              } else if (found.url && found.confidence >= LINKEDIN_SAVE_MIN) {
                said = "LinkedIn saved";
                changes.push({ record_key: key, person_id: person.id, kind: "finding", field: "linkedin_url", value: found.url, source: "web_search", confidence: found.confidence, made_by: job.requested_by, workspace_id: ws });
                out.push(outcome("linkedin", "updated", `${reused}LinkedIn saved`));
              } else if (found.url) {
                said = "Possible LinkedIn to review";
                out.push(outcome("linkedin", "updated", `${reused}Possible LinkedIn: review`));
              } else {
                said = "No LinkedIn found";
                out.push(outcome("linkedin", "unchanged", `${reused}No LinkedIn found`));
              }
              if (!reusedAt) bought.push(said);
            }
          }
          items.push({ ref: `directory:${person.id}`, label: [person.full_name, person.company_name].filter(Boolean).join(", ") || person.email || `Person ${person.id}`, outcomes: out, paid: used });
        }
        // 4. Change rows (synced to the team), folded into this Mac's merged records.
        if (changes.length) {
          to("Saving findings", `${changes.length} ${changes.length === 1 ? "finding" : "findings"}`);
          await save();
          await timed("saving", async () => {
            await model.addChanges(changes);
            await model.applyPending();
          });
        }
      }
      const totals = totalsOf(items);
      const cost = paidLine(allowance.used(), bought);
      await finish("done", {
        kind: "enrich",
        directory: true,
        message: runSentence("enrich", totals, { cancelled, done: items.length, paidLine: cost }),
        cost,
        // The records this run changed, so every view showing them reloads (docs/action-results.md).
        touched: { directory_person_ids: items.map((i) => Number(i.ref.slice("directory:".length))) },
        totals,
        estimate: paid ? estimate.rows : [],
        paid_used: allowance.used(),
        include_paid: paid,
        ...(p.include_paid === true && !mayPay ? { paid_note: "Paid lookups weren't included: only an Owner or Admin can include them." } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        items: items.slice(0, 1000),
      });
    } catch (e) {
      const paused = !!helpers.abortSignal?.aborted;
      const final = !paused && helpers.job.attempts >= helpers.job.max_attempts;
      await db.query("update public.job_requests set status = $2, error = left($3, 1000), finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'", [
        job.id,
        final ? "failed" : "queued",
        e instanceof Error ? e.message : String(e),
      ]);
      if (!final) throw e;
    }
  };

  return { rpc, task };
}

async function readPeople(model: DirectoryModel, ids: number[]): Promise<Person[]> {
  const out: Person[] = [];
  const c = await model.connect();
  try {
    for (let i = 0; i < ids.length; i += 1000) {
      const part = ids.slice(i, i + 1000);
      out.push(
        ...(await rows<Person>(
          c,
          `select id, email, linkedin_url, full_name, first_name, last_name, company_name, company_domain, phone, title
           from ${model.store.visibleSql()} where id in (${part.join(", ")}) order by id`,
        )),
      );
    }
  } finally {
    c.closeSync();
  }
  return out.map((x) => ({ ...x, id: Number(x.id) }));
}
