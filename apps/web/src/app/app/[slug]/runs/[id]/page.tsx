import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connected, creditsText, describeRun, durationText, fixBriefMailto, fixBriefText, ITEM_LABELS, missingInputs, runDisplay, type FixBrief, type InputSpec, type RunStatus } from "@climbos/runs";
import { cancelRun, setSchedule, tickStep } from "@/app/run-actions";
import { IconArrowRight, IconCheck } from "@/components/icons";
import { aiStatus } from "@/lib/ai";
import { formatDateTime } from "@/lib/format";
import { loadPlanFacts, recipeForRec, type RecRow } from "@/lib/runs";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { decideApproval, remindApprovers } from "@/app/actions";
import { DetailsList, PageBody, PageHeader, PageSkeleton, Section } from "@/components/ui";
import { ApprovalCard } from "@/components/ui/approval-card";
import { loadApprovalCards, PENDING_COLUMNS, type ApprovalRow } from "@/lib/approvals";
import { myTimeZone } from "@/lib/me";
import type { Person } from "@/lib/user-settings";
import { OutreachPeople } from "../../approvals/outreach-people";
import { StatusTag } from "../status-tag";
import { approvalNote, contentConnectLinks, editorsConnect } from "../content-connect";
import { AnswerForm, ConnectionInput, CopyButton, FileInput, InputsForm, LiveProgress, RepeatForm, StartForm, UndoForm, type ConnectLink } from "./parts";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

export const metadata: Metadata = { title: "Make it happen" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Run = {
  id: string;
  recommendation_id: string | null;
  schedule_id: string | null;
  playbook_key: string;
  title: string;
  status: RunStatus;
  checklist: boolean;
  params: Record<string, unknown>;
  guessed: string[];
  estimate: { credits?: number; ai_credits?: number; seconds?: number; approval?: boolean; steps?: { id: string; text: string }[] };
  state: { steps?: { id: string; status: string; summary?: string; error?: string }[]; waiting?: InputSpec | null; briefs?: FixBrief[]; checked?: boolean[] } | null;
  reserved_credits: number;
  used_credits: number;
  refunded_credits: number;
  job_request_id: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
};

type Item = { id: number; kind: string; ref: string; label: string; link: string | null; reversible: boolean; state: "made" | "undone" | "kept"; note: string | null };

const card = "rounded-card border border-line bg-surface";

export default function RunPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <RunContent params={params} />
    </Suspense>
  );
}

async function RunContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("playbook_runs")
    .select("id, recommendation_id, schedule_id, playbook_key, title, status, checklist, params, guessed, estimate, state, reserved_credits, used_credits, refunded_credits, job_request_id, error, created_at, finished_at")
    .eq("workspace_id", ws.id)
    .eq("id", id)
    .maybeSingle();
  if (!data) notFound();
  const run = data as unknown as Run;
  const base = `/app/${slug}`;
  const canEdit = ws.role !== "viewer";
  const [{ data: rec }, { data: itemRows }, { data: schedules }] = await Promise.all([
    run.recommendation_id ? supabase.from("advisor_recommendations").select("id, title, why, steps, module, playbook_key, status, question_id").eq("id", run.recommendation_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("playbook_run_items").select("id, kind, ref, label, link, reversible, state, note").eq("run_id", run.id).order("id").limit(500),
    supabase.from("playbook_schedules").select("id, status, next_run_at, last_error").eq("workspace_id", ws.id).or(`source_run_id.eq.${run.id}${run.schedule_id ? `,id.eq.${run.schedule_id}` : ""}`).neq("status", "stopped").limit(1),
  ]);
  const items = (itemRows ?? []) as Item[];
  const schedule = schedules?.[0] ?? null;
  // What this run made that waits for approval: outreach campaigns, journeys and page drafts, in one round.
  const batchIds = items.filter((i) => i.kind === "outreach_batch" && i.state === "made").map((i) => i.ref);
  const journeyIds = items.filter((i) => i.kind === "journey" && i.state === "made").map((i) => i.ref);
  // Landing page drafts waiting in Approvals (the page id is in the item's link, pages/<id>/edit).
  const draftPages = items.filter((i) => i.kind === "page_draft" && i.state === "made").map((i) => /^pages\/([0-9a-f-]{36})\//.exec(i.link ?? "")?.[1]).filter((x): x is string => !!x);
  const none = Promise.resolve({ data: [] as { approval: string | null }[] });
  const [batches, journeys, draftRows, tz, membersRes, me] = await Promise.all([
    batchIds.length ? supabase.from("outreach_batches").select("approval:approval_id").in("id", batchIds).eq("status", "pending") : none,
    journeyIds.length ? supabase.from("journeys").select("approval:activation_approval_id").in("id", journeyIds) : none,
    draftPages.length ? supabase.from("landing_pages").select("approval:publish_approval_id").in("id", draftPages).not("publish_approval_id", "is", null) : none,
    myTimeZone(),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    currentUser(),
  ]);
  const waitingIds = [...batches.data ?? [], ...journeys.data ?? [], ...draftRows.data ?? []].map((r) => r.approval).filter((x): x is string => !!x);
  const { data: waitingRows } = waitingIds.length
    ? await supabase.from("approvals").select(PENDING_COLUMNS).eq("workspace_id", ws.id).in("id", waitingIds).eq("status", "pending").order("created_at")
    : { data: [] };
  const people = new Map(((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => [m.id, m]));
  const { cards: waiting, outreach } = await loadApprovalCards(supabase, ws, (waitingRows ?? []) as ApprovalRow[], { tz, people, me: me?.id ?? null });
  const recipe = recipeForRec({ playbook_key: run.playbook_key === "custom" ? null : run.playbook_key, title: run.title, steps: (rec?.steps as string[] | undefined) ?? [], module: (rec?.module as string | undefined) ?? "plan" }).recipe;
  const stageTexts = (run.estimate.steps ?? []).map((s) => s.text);
  const display = runDisplay({ status: run.status, pendingApprovals: waiting.length });

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Growth plan", href: `${base}/plan` }, { label: "Make it happen" }]}
        title={run.title}
        tags={
          <>
            <StatusTag tone={display.tone}>{display.label}</StatusTag>
            {schedule ? <StatusTag tone="info">{schedule.status === "paused" ? "Weekly, paused" : "Every week"}</StatusTag> : null}
          </>
        }
        description={rec ? String(rec.why) : undefined}
      />
      <PageBody width="form">
      {run.checklist ? (
        <Checklist slug={slug} run={run} canEdit={canEdit} />
      ) : run.status === "draft" ? (
        <Draft slug={slug} run={run} rec={rec as RecRow | null} recipe={recipe} ws={ws} canEdit={canEdit} />
      ) : (
        <>
            {run.status === "queued" || run.status === "running" ? (
              <section className={`${card} flex flex-col gap-3 p-4`}>
                <LiveProgress jobId={run.job_request_id} stages={stageTexts} title={run.title} />
                {canEdit ? (
                  <form action={cancelRun}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="run" value={run.id} />
                    <button type="submit" className="rounded-tiny text-meta text-fg-2 hover:text-red hover:underline">
                      Stop this run
                    </button>
                  </form>
                ) : null}
              </section>
            ) : null}
            {run.status === "needs_input" && run.state?.waiting ? (
              <section className={`${card} flex flex-col gap-3 border-amber p-4`}>
                <h2 className="text-section-title">climbOS needs your answer to carry on</h2>
                {canEdit ? <AnswerForm slug={slug} runId={run.id} spec={run.state.waiting} stages={stageTexts} title={run.title} /> : <p className="text-ui text-fg-2">Only people on the team can answer this.</p>}
              </section>
            ) : null}
            {run.status === "failed" ? (
              <section className={`${card} flex flex-col gap-2 border-red p-4`}>
                <h2 className="text-section-title">This run didn&apos;t finish</h2>
                <p className="text-ui text-red">{run.error ?? "Something went wrong."}</p>
                <p className="text-meta text-fg-2">What it made so far is listed below. Credits it didn&apos;t use came back.</p>
                {canEdit ? <StartForm slug={slug} runId={run.id} disabled={false} label="Try again from where it stopped" stages={stageTexts} title={run.title} /> : null}
              </section>
            ) : null}
            <Steps run={run} />
            {waiting.length ? (
              <section className="flex flex-col gap-3" aria-labelledby="waiting-title">
                <div className="flex flex-col gap-0.5">
                  <h2 id="waiting-title" className="text-section-title">Waiting for your yes</h2>
                  <p className="text-meta text-fg-2">Nothing here goes out until you approve it.</p>
                </div>
                {waiting.map((c) => (
                  <ApprovalCard key={c.id} data={c} canDecide={ws.role === "owner"} decide={decideApproval} remind={remindApprovers}>
                    {outreach.get(c.id)?.length ? <OutreachPeople slug={slug} people={outreach.get(c.id)!} canEdit={canEdit} /> : null}
                  </ApprovalCard>
                ))}
              </section>
            ) : null}
            <Made slug={slug} items={items} />
            {(run.state?.briefs ?? []).map((b, i) => (
              <Brief key={i} slug={slug} brief={b} />
            ))}
            <Section card title="Credits">
              <DetailsList
                items={[
                  { label: "Set aside", value: <span className="tnum">{run.reserved_credits.toLocaleString("en-GB")}</span> },
                  { label: "Used", value: <span className="tnum">{run.used_credits.toLocaleString("en-GB")}</span> },
                  ...(run.refunded_credits ? [{ label: "Given back", value: <span className="tnum text-sage">{run.refunded_credits.toLocaleString("en-GB")}</span> }] : []),
                  ...(run.finished_at ? [{ label: "Finished", value: formatDateTime(run.finished_at, { timeZone: tz }) }] : []),
                ]}
              />
            </Section>
            {canEdit && (run.status === "done" || run.status === "failed" || run.status === "cancelled") ? (
              <section className={`${card} flex flex-col gap-3 p-4`}>
                {run.status === "done" && recipe.repeatable && !schedule ? (
                  <div className="flex flex-col gap-1.5">
                    <RepeatForm slug={slug} runId={run.id} />
                    <p className="text-meta text-fg-2">{recipe.weeklyNote ?? "The same plan runs again every week."} Pause or stop it any time.</p>
                  </div>
                ) : null}
                {schedule ? <ScheduleControls slug={slug} schedule={schedule as { id: string; status: string; next_run_at: string; last_error: string | null }} /> : null}
                {items.some((i) => i.state === "made") ? (
                  <UndoForm slug={slug} runId={run.id} reversible={items.filter((i) => i.state === "made" && i.reversible).length} kept={items.filter((i) => i.state === "made" && !i.reversible).length} />
                ) : null}
              </section>
            ) : null}
        </>
      )}
      </PageBody>
    </>
  );
}

// ---------------------------------------------------------------------------
// Draft: the plan, what climbOS needs, Start
// ---------------------------------------------------------------------------

async function Draft({ slug, run, rec, recipe, ws, canEdit }: { slug: string; run: Run; rec: RecRow | null; recipe: ReturnType<typeof recipeForRec>["recipe"]; ws: { id: string; name: string; slug: string; role: string }; canEdit: boolean }) {
  const supabase = await createClient();
  const [facts, ai] = await Promise.all([loadPlanFacts(supabase, ws, rec), aiStatus(supabase, ws.id)]);
  let described;
  try {
    described = describeRun(recipe, run.params, run.guessed, { facts });
  } catch {
    return <p className="text-ui text-red">This plan&apos;s settings no longer work. Go back to the growth plan and press Make it happen again.</p>;
  }
  const { inputs, estimate, params } = described;
  const missing = missingInputs(inputs, params as Record<string, unknown>, facts);
  const reserve = estimate.reserve;
  const short = !facts.ownAiKey && reserve > ai.balance;
  const next = `/app/${slug}/runs/${run.id}`;
  const connectLinks = (s: InputSpec): ConnectLink[] => {
    const own = contentConnectLinks(s, slug);
    if (own) return own;
    return (s.providers ?? []).map((p) =>
      p === "gmail" || p === "outlook"
        ? { label: `Connect ${p === "gmail" ? "Gmail" : "Outlook"}`, href: `/api/connections/mailbox/${p}/start?ws=${encodeURIComponent(slug)}&next=${encodeURIComponent(next)}` }
        : p === "stripe"
          ? { label: "Connect Stripe", href: `/api/connections/stripe/start?ws=${encodeURIComponent(slug)}` }
          : p === "shopify" || p === "woocommerce"
            ? { label: `Connect ${p === "shopify" ? "Shopify" : "WooCommerce"}`, href: `/app/${slug}/money` }
            : p === "search_console"
              ? { label: "Connect Google", href: `/api/connections/google/start?ws=${encodeURIComponent(slug)}&next=${encodeURIComponent(next)}` }
              : { label: "Open Connected accounts", href: `/app/${slug}/settings/connections` },
    );
  };
  const file = inputs.find((s) => s.kind === "file");
  const connections = inputs.filter((s) => s.kind === "connection");
  const fileValue = params && (params as { file?: { filename: string; rows: number } | null }).file;

  return (
    <>
        <section className={`${card} flex flex-col gap-3 p-4`}>
          <h2 className="text-section-title">Here&apos;s what climbOS will do</h2>
          <ol className="flex flex-col gap-2">
            {estimate.steps.map((s, i) => (
              <li key={s.id} className="flex gap-3 text-ui">
                <span className="tnum grid size-5 shrink-0 place-items-center rounded-chip bg-surface-2 text-meta text-fg-2">{i + 1}</span>
                <span className="min-w-0 pt-px">
                  {s.text}
                  {s.approval ? <span className="ml-1.5 text-meta text-fg-2">Nothing is sent until you approve it.</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
        {inputs.length ? (
          <section className={`${card} flex flex-col gap-5 p-4`}>
            <div>
              <h2 className="text-section-title">Check the details</h2>
              <p className="text-meta text-fg-2">{run.guessed.length ? "climbOS filled these from your business profile and website. Change anything that's off." : "Change anything you like, then update the plan."}</p>
            </div>
            {canEdit && file ? <FileInput slug={slug} runId={run.id} spec={file} current={fileValue ?? null} /> : null}
            {connections.map((s) => (
              <ConnectionInput key={s.key} spec={s} connected={connected(s, facts)} links={connectLinks(s)} canConnect={ws.role === "owner" || (ws.role === "editor" && editorsConnect(s))} />
            ))}
            {canEdit ? <InputsForm slug={slug} runId={run.id} specs={inputs} params={params as Record<string, unknown>} /> : null}
          </section>
        ) : null}
        <section className={`${card} flex flex-col gap-3 p-4`}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-ui tnum">
            <dt className="text-fg-2">Credits</dt>
            <dd className="text-right">{BILLING_HIDDEN ? "Included" : creditsText(estimate.credits, facts.ownAiKey, estimate.aiCredits)}</dd>
            <dt className="text-fg-2">Time</dt>
            <dd className="text-right">{durationText(estimate.seconds)}</dd>
            <dt className="text-fg-2">Balance</dt>
            <dd className="tnum text-right">{facts.ownAiKey ? "Own AI key" : ai.balance.toLocaleString("en-US")}</dd>
          </dl>
          {estimate.approval ? <p className="text-meta text-fg-2">{approvalNote(estimate.steps.filter((x) => x.approval).map((x) => x.action))}</p> : null}
          {reserve > 0 ? <p className="text-meta text-fg-2">The credits are set aside when you start; whatever isn&apos;t used comes back.</p> : null}
          {missing.length ? (
            <div className="rounded-control bg-amber-soft px-3 py-2 text-meta text-amber">
              <p className="font-medium">Before you start</p>
              <ul className="mt-0.5 list-disc pl-4">
                {missing.map((m) => (
                  <li key={m.key}>{m.kind === "connection" ? m.label : m.kind === "file" ? "Upload your file" : m.label}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {short ? <p className="text-meta text-red">Not enough credits for this plan. Make it smaller, or ask the climbOS team for more.</p> : null}
          {canEdit ? <StartForm slug={slug} runId={run.id} disabled={missing.length > 0 || short} label="Start" stages={estimate.steps.map((s) => s.text)} title={run.title} /> : <p className="text-meta text-fg-2">Only people on the team can start this.</p>}
          {canEdit ? (
            <form action={cancelRun}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="run" value={run.id} />
              <button type="submit" className="rounded-tiny text-meta text-fg-2 hover:text-fg hover:underline">
                Not now
              </button>
            </form>
          ) : null}
        </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Result parts
// ---------------------------------------------------------------------------

function Steps({ run }: { run: Run }) {
  const texts = new Map((run.estimate.steps ?? []).map((s) => [s.id, s.text]));
  const steps = run.state?.steps ?? (run.estimate.steps ?? []).map((s) => ({ id: s.id, status: "pending" }));
  return (
    <section className={`${card} flex flex-col gap-2 p-4`}>
      <h2 className="text-section-title">Steps</h2>
      <ol className="flex flex-col gap-2.5">
        {steps.map((s, i) => (
          <li key={s.id} className="flex gap-3 text-ui">
            <span
              className={`tnum grid size-5 shrink-0 place-items-center rounded-chip text-meta ${s.status === "done" ? "bg-lime-soft text-sage" : s.status === "failed" ? "bg-red-soft text-red" : s.status === "running" ? "bg-blue-soft text-blue" : "bg-surface-2 text-fg-3"}`}
            >
              {s.status === "done" ? <IconCheck className="size-3" /> : i + 1}
            </span>
            <span className="min-w-0 pt-px">
              <span className={s.status === "pending" ? "text-fg-2" : ""}>{"summary" in s && s.summary ? String(s.summary) : texts.get(s.id)}</span>
              {"error" in s && s.error ? <span className="block text-meta text-red">{String(s.error)}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Made({ slug, items }: { slug: string; items: Item[] }) {
  if (!items.length) return null;
  const base = `/app/${slug}`;
  const shown = items.filter((i) => i.kind !== "list_member" && i.kind !== "fix_brief" && !(i.kind === "list" && i.label.startsWith("People for ")));
  const made = shown.filter((i) => i.state === "made");
  const kept = items.filter((i) => i.state === "kept");
  const undone = items.filter((i) => i.state === "undone").length;
  const groups = new Map<string, Item[]>();
  for (const i of made) groups.set(i.kind, [...(groups.get(i.kind) ?? []), i]);
  return (
    <section className={`${card} flex flex-col gap-4 p-4`}>
      {made.length ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-section-title">What climbOS made</h2>
          {[...groups.entries()].map(([kind, list]) => (
            <div key={kind} className="flex flex-col gap-1">
              <p className="text-meta font-medium text-fg-2">
                {list.length} {list.length === 1 ? ITEM_LABELS[kind]?.one : ITEM_LABELS[kind]?.many}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {list.slice(0, 30).map((i) =>
                  i.link ? (
                    <li key={i.id}>
                      <Link href={`${base}/${i.link}`} className="inline-flex max-w-72 truncate rounded-chip border border-line px-2 py-0.5 text-ui hover:border-line-3 hover:bg-hover">
                        {i.label}
                      </Link>
                    </li>
                  ) : (
                    <li key={i.id} className="rounded-chip border border-line px-2 py-0.5 text-ui text-fg-2">
                      {i.label}
                    </li>
                  ),
                )}
                {list.length > 30 ? <li className="px-1 text-meta text-fg-2">and {list.length - 30} more</li> : null}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
      {kept.length ? (
        <div className="flex flex-col gap-1">
          <h3 className="text-ui font-medium">Can&apos;t be undone</h3>
          <ul className="flex flex-col gap-0.5">
            {kept.map((i) => (
              <li key={i.id} className="text-meta text-fg-2">
                {i.label}
                {i.note ? <span className="text-fg-2"> · {i.note}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {undone ? <p className="text-meta text-fg-2">{undone} {undone === 1 ? "thing was" : "things were"} removed when this run was undone.</p> : null}
    </section>
  );
}

const BRIEF_HEADINGS: Record<NonNullable<FixBrief["kind"]>, string> = { fix: "Fix brief for your web person", copy: "Ready to copy", report: "Report" };

function Brief({ slug, brief }: { slug: string; brief: FixBrief }) {
  const kind = brief.kind ?? "fix";
  return (
    <section className={`${card} flex flex-col gap-3 p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-meta font-medium text-fg-2">{BRIEF_HEADINGS[kind]}</p>
          <h2 className="text-section-title">{brief.title}</h2>
          {brief.summary ? <p className="text-ui text-fg-2">{brief.summary}</p> : null}
        </div>
        <div className="flex gap-2">
          <a href={fixBriefMailto(brief)} className="inline-flex h-8 items-center rounded-control bg-lime px-3 text-ui font-medium text-lime-ink hover:bg-lime-hover">
            Email it
          </a>
          <CopyButton text={fixBriefText(brief)} label={kind === "copy" ? "Copy all" : "Copy"} />
        </div>
      </div>
      <ol className="flex flex-col gap-3">
        {brief.items.map((i, n) => (
          <li key={n} className="flex flex-col gap-1 text-ui">
            <p className="font-medium">
              {n + 1}. {i.what}
            </p>
            {kind === "fix" ? (
              <>
                <p className="text-fg-2">Where: {i.where}</p>
                <p className="text-fg-2">Why: {i.why}</p>
              </>
            ) : (
              <>
                <p className="text-fg-2">{i.why}</p>
                <p className="text-meta text-fg-2">{i.where}</p>
              </>
            )}
            {i.snippet ? (
              kind === "copy" ? (
                <div className="flex flex-col items-start gap-1.5">
                  <pre className="w-full overflow-x-auto whitespace-pre-wrap rounded-control bg-surface-2 p-2.5 text-meta">{i.snippet}</pre>
                  <CopyButton text={i.snippet} />
                </div>
              ) : (
                <pre className="overflow-x-auto rounded-control bg-surface-2 p-2.5 text-meta">{i.snippet}</pre>
              )
            ) : null}
            {i.href && /^[a-z0-9][a-zA-Z0-9/_?=&.%-]*$/.test(i.href) ? (
              <Link href={`/app/${slug}/${i.href}`} className="inline-flex items-center gap-1 text-meta text-sage hover:underline">
                Open <IconArrowRight />
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function ScheduleControls({ slug, schedule }: { slug: string; schedule: { id: string; status: string; next_run_at: string; last_error: string | null } }) {
  const button = (status: string, label: string, danger = false) => (
    <form action={setSchedule}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="schedule" value={schedule.id} />
      <input type="hidden" name="status" value={status} />
      <button type="submit" className={`inline-flex h-7 items-center rounded-control border border-line-2 bg-surface px-2.5 text-meta font-medium hover:bg-surface-2 ${danger ? "text-red" : ""}`}>
        {label}
      </button>
    </form>
  );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui">{schedule.status === "paused" ? "The weekly repeat is paused." : `Repeats every week. Next: ${formatDateTime(schedule.next_run_at)}.`}</p>
      {schedule.last_error ? <p className="text-meta text-amber">{schedule.last_error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {schedule.status === "paused" ? button("active", "Resume") : button("paused", "Pause")}
        {button("stopped", "Stop repeating", true)}
      </div>
    </div>
  );
}

function Checklist({ slug, run, canEdit }: { slug: string; run: Run; canEdit: boolean }) {
  const steps = ((run.params.steps as { text: string; href: string | null }[] | undefined) ?? []).slice(0, 8);
  const checked = run.state?.checked ?? [];
  const done = steps.filter((_, i) => checked[i]).length;
  return (
    <section className={`${card} flex max-w-3xl flex-col gap-3 p-4`}>
      <div>
        <h2 className="text-section-title">Work through these steps</h2>
        <p className="text-meta text-fg-2">
          climbOS can&apos;t do this one for you yet. Each step links to where it&apos;s done. {done} of {steps.length} done.
        </p>
      </div>
      <ol className="flex flex-col divide-y divide-line">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3 py-2.5">
            {canEdit ? (
              <form action={tickStep}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="run" value={run.id} />
                <input type="hidden" name="step" value={i} />
                <input type="hidden" name="checked" value={checked[i] ? "false" : "true"} />
                <button type="submit" role="checkbox" aria-checked={!!checked[i]} aria-label={`Step ${i + 1} done`} className={`mt-0.5 grid size-5 place-items-center rounded-chip border ${checked[i] ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface hover:border-fg-3"}`}>
                  {checked[i] ? <IconCheck className="size-3" /> : null}
                </button>
              </form>
            ) : (
              <span className="tnum mt-0.5 grid size-5 place-items-center text-meta text-fg-2">{i + 1}</span>
            )}
            <span className={`min-w-0 flex-1 text-ui ${checked[i] ? "text-fg-2 line-through" : ""}`}>{s.text}</span>
            {s.href ? (
              <Link href={`/app/${slug}/${s.href}`} className="inline-flex shrink-0 items-center gap-1 text-meta text-sage hover:underline">
                Open <IconArrowRight />
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
