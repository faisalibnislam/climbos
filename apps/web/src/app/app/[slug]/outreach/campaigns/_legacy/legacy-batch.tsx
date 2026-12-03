// A batch made before the outreach engine (engine = 'legacy'): it finishes on
// the code that started it, and keeps its own page (people, step results,
// stop one person, "check the Sent folder").
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  CHANNEL_LABEL,
  composeEmails,
  itemSteps,
  type PersonalMessage,
  ITEM_STATUS_LABEL,
  itemProgress,
  managedFromName,
  missingCounts,
  outcomeLabel,
  replySubject,
  waitLabel,
  type OutreachChannel,
  type OutreachItemStatus,
  type OutreachStep,
  type OutreachVars,
} from "@climbos/leads/outreach";
import { Card, Pill, Tooltip } from "@/components/ui";
import { cancelBatch, deleteBatch, removeFromBatch } from "@/app/outreach-actions";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { RequestApprovalButton, StepsForm, StopRecipientButton } from "./outreach-forms";
import { BATCH_STATUS, ITEM_TONE } from "./status";
import { SendCheck } from "./send-check";
import { managedOutreachEnabled } from "@/lib/outreach-managed";


type Item = {
  id: string;
  contact_id: string;
  email: string;
  linkedin_url: string | null;
  vars: OutreachVars;
  message: PersonalMessage | null;
  status: OutreachItemStatus;
  outcome: string | null;
  send_token: string | null;
  reply_excerpt: string | null;
  emailed_at: string | null;
  replied_at: string | null;
  steps_sent: number;
  next_send_at: string | null;
};

type StepStats = { step: number; sent: number; waiting: number; replied: number; bounced: number; opted_out: number; stopped: number; finished: number };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : null);

export async function LegacyBatch({ slug, id }: { slug: string; id: string }) {
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: batch }, { data: rows }, { data: sendingData }, { data: statsData }] = await Promise.all([
    supabase.from("outreach_batches").select("id, name, status, steps, list_id, approval_id, last_error, approved_at, started_at, finished_at, channel, sender_address, lead_lists(name)").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("outreach_items")
      .select("id, contact_id, email, linkedin_url, vars, message, status, outcome, send_token, reply_excerpt, emailed_at, replied_at, steps_sent, next_send_at")
      .eq("batch_id", id)
      .eq("workspace_id", ws.id)
      .order("created_at")
      .limit(500),
    supabase.rpc("outreach_sending", { ws: ws.id }),
    supabase.rpc("outreach_step_stats", { b: id }),
  ]);
  const sending = (sendingData ?? {}) as { mode?: string; provider?: OutreachChannel | null; address?: string | null; daily_limit?: number; sender_name?: string; postal_address?: string | null };
  if (!batch) notFound();
  const items = (rows ?? []) as Item[];
  const steps = (batch.steps ?? []) as OutreachStep[];
  const editable = ws.role !== "viewer" && (batch.status === "draft" || batch.status === "pending");
  const status = BATCH_STATUS[batch.status as keyof typeof BATCH_STATUS] ?? BATCH_STATUS.draft;
  const listName = (batch.lead_lists as unknown as { name: string } | null)?.name;

  const footer = { senderName: sending.sender_name || "Your sender name", postalAddress: sending.postal_address || "Your postal address (add it in Business profile)" };
  const sample = items[0];
  const preview = steps.length && sample ? composeEmails(itemSteps(steps, sample.message), sample.vars ?? {}, footer, { unsubscribeUrl: "https://climbos.app/u/preview" }) : null;
  // Decided batches go out the way they were approved; drafts the way the workspace sends now.
  // Managed sending only counts for drafts while the platform has it switched on.
  const managedOn = sending.mode === "managed" && (await managedOutreachEnabled());
  const channel = (batch.channel as OutreachChannel | null) ?? (sending.mode === "own" ? (sending.provider ?? null) : managedOn ? "managed" : null);
  const fromLine =
    channel === "managed"
      ? `through ${CHANNEL_LABEL.managed}, as “${managedFromName(footer.senderName)}”`
      : channel
        ? `from ${batch.sender_address ?? sending.address ?? "your mailbox"} (${CHANNEL_LABEL[channel]})`
        : "once you connect Gmail or Outlook";
  const missing = steps.length ? Object.entries(missingCounts(steps, items.map((i) => i.vars ?? {}))) : [];
  const stats = ((statsData ?? []) as StepStats[]).filter((t) => t.step <= steps.length);
  // Own-mailbox batches track each person's step; managed sending reports only the overall result.
  const ownChannel = channel === "gmail" || channel === "outlook";
  const canStop = ws.role !== "viewer" && (batch.status === "approved" || batch.status === "sending");

  const byStatus = new Map<string, number>();
  for (const i of items) byStatus.set(i.status, (byStatus.get(i.status) ?? 0) + 1);

  return (
    <div className="flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav aria-label="Breadcrumb" className="text-meta text-fg-2">
            <Link href={`/app/${slug}/outreach/campaigns`} className="hover:text-fg hover:underline">
              Outreach
            </Link>
            <span aria-hidden="true" className="px-1 text-fg-3">/</span>
            <Link href={`/app/${slug}/outreach/campaigns`} className="hover:text-fg hover:underline">
              Campaigns
            </Link>
          </nav>
          {/* The batch is the page (December audit #38): its name is the page title. */}
          <h1 className="flex items-center gap-2 text-page-title [overflow-wrap:anywhere]">
            {batch.name} <Pill tone={status.tone}>{status.label}</Pill>
          </h1>
          <p className="text-ui text-fg-2">
            {items.length} {items.length === 1 ? "person" : "people"}
            {listName ? ` from “${listName}”` : ""}. At most {sending.daily_limit ?? 10} new people a day, {fromLine}.
          </p>
          {batch.last_error ? <p className="text-xs text-red">{batch.last_error}</p> : null}
        </div>
        {ws.role !== "viewer" ? (
          <div className="flex items-center gap-2">
            {["draft", "pending", "approved", "sending"].includes(batch.status) ? (
              <form action={cancelBatch}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="batch_id" value={batch.id} />
                <button type="submit" className="text-xs text-red hover:underline">
                  {batch.status === "sending" ? "Stop sending" : "Cancel batch"}
                </button>
              </form>
            ) : null}
            {["draft", "pending", "done", "cancelled"].includes(batch.status) ? (
              <form action={deleteBatch}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="batch_id" value={batch.id} />
                <button type="submit" className="text-xs text-fg-3 hover:text-red hover:underline">
                  Delete
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
        <div className="flex flex-col gap-4">
          {editable && items.some((i) => i.message) ? (
            <p className="rounded-control bg-surface-2 px-3 py-2 text-xs text-fg-2">
              climbOS wrote a personal first email for each person. Read, edit or remove them in Approvals; the follow-ups below go to everyone.
            </p>
          ) : null}
          {editable ? (
            <Card className="p-4">
              <StepsForm
                slug={slug}
                batchId={batch.id}
                values={{
                  name: batch.name,
                  subject: steps[0]?.subject ?? "",
                  body0: steps[0]?.body ?? "",
                  followUps: steps.slice(1).map((f) => ({ subject: f.subject ?? "", body: f.body, delay: f.delay_days ?? 3, businessDays: f.business_days !== false })),
                }}
              />
            </Card>
          ) : (
            <Card className="flex flex-col gap-3 p-4">
              <p className="text-ui font-medium">Approved sequence</p>
              {steps.map((s, n) => (
                <div key={n} className="flex flex-col gap-1">
                  <p className="text-xs text-fg-3">
                    {n === 0
                      ? `Step 1 · First email · ${s.subject}`
                      : `Step ${n + 1} · ${waitLabel(s)} later, if no reply · ${s.subject?.trim() ? `${s.subject} (new thread)` : `${replySubject(steps[0]?.subject ?? "")} (same thread)`}`}
                  </p>
                  <p className="whitespace-pre-wrap text-ui">{s.body}</p>
                </div>
              ))}
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-4">
          {preview ? (
            <Card className="flex flex-col gap-2 p-4">
              <p className="text-ui font-medium">Preview for {sample?.vars?.full_name ?? sample?.email}</p>
              {"missing" in preview ? (
                <p className="text-xs text-red">Missing {preview.missing.join(", ")} for this person. Add a fallback, like {"{{first_name|there}}"}.</p>
              ) : (
                <>
                  {preview.bodies.map((b, n) => (
                    <p key={n} className="whitespace-pre-wrap border-t border-line pt-2 text-ui">
                      <span className="block text-xs text-fg-3">
                        Step {n + 1}
                        {n > 0 ? ` · ${waitLabel(steps[n] ?? {})} later` : ""} · Subject: {preview.subjects[n] ?? preview.subject}
                        {n > 0 ? (preview.threaded[n] ? " (same thread)" : " (new thread)") : ""}
                      </span>
                      {b}
                      {"\n\n"}
                      {channel === "managed" ? <span className="text-fg-3">+ a “reply stop” line and “Sent with OpenOutreach”, added by the sending service.</span> : null}
                    </p>
                  ))}
                </>
              )}
            </Card>
          ) : null}
          {editable ? (
            <Card className="flex flex-col gap-2 p-4">
              <p className="text-ui font-medium">Approval</p>
              {missing.length ? (
                <p className="text-xs text-red">
                  {missing.map(([v, n]) => `${n} without ${v.replace("_", " ")}`).join(", ")}. Add fallbacks or remove those people.
                </p>
              ) : null}
              <p className="text-xs text-fg-2">
                {batch.status === "pending"
                  ? "Waiting for an Owner or Admin in Approvals. Changing anything here cancels the request."
                  : "An Owner or Admin approves the exact people and emails. After that nothing here can change."}
              </p>
              <RequestApprovalButton slug={slug} batchId={batch.id} again={batch.status === "pending"} />
            </Card>
          ) : (
            <>
              <Card className="flex flex-col gap-1 p-4">
                <p className="text-ui font-medium">Results</p>
                {[...byStatus.entries()].map(([s, n]) => (
                  <p key={s} className="flex justify-between text-xs">
                    <span className="text-fg-2">{ITEM_STATUS_LABEL[s as OutreachItemStatus] ?? s}</span>
                    <span className="tnum">{n}</span>
                  </p>
                ))}
              </Card>
              {ownChannel && stats.length ? (
                <Card className="overflow-x-auto p-4">
                  <p className="mb-2 text-ui font-medium">By step</p>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-fg-3">
                        <th className="pb-1 font-medium">Step</th>
                        <th className="pb-1 text-right font-medium">Sent</th>
                        <th className="pb-1 text-right font-medium">Waiting</th>
                        <th className="pb-1 text-right font-medium">Replied</th>
                        <th className="pb-1 text-right font-medium">Bounced</th>
                        <th className="pb-1 text-right font-medium"><Tooltip content="Unsubscribed or asked to stop"><span>Opted out</span></Tooltip></th>
                        <th className="pb-1 text-right font-medium"><Tooltip content="Stopped or skipped before this step"><span>Stopped before</span></Tooltip></th>
                      </tr>
                    </thead>
                    <tbody className="tnum">
                      {stats.map((t) => (
                        <tr key={t.step} className="border-t border-line">
                          <td className="py-1">{t.step}</td>
                          <td className="py-1 text-right">{t.sent}</td>
                          <td className="py-1 text-right">{t.waiting}</td>
                          <td className="py-1 text-right">{t.replied}</td>
                          <td className="py-1 text-right">{t.bounced}</td>
                          <td className="py-1 text-right">{t.opted_out}</td>
                          <td className="py-1 text-right">{t.stopped}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-2 text-xs text-fg-3">Replied, bounced and opted out count the step they came after.</p>
                </Card>
              ) : null}
            </>
          )}
        </div>
      </div>

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-ui">
          <thead>
            <tr className="border-b border-line text-left text-xs text-fg-3">
              <th className="px-4 py-2 font-medium">Person</th>
              <th className="px-4 py-2 font-medium">Company</th>
              <th className="px-4 py-2 font-medium">Status</th>
              {ownChannel ? <th className="px-4 py-2 font-medium">Sequence</th> : null}
              <th className="px-4 py-2 font-medium">Reply</th>
              {editable || canStop ? <th className="px-4 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="border-b border-line align-top last:border-0 hover:bg-hover">
                <td className="px-4 py-2.5">
                  <Link href={`/app/${slug}/leads/contacts/${i.contact_id}`} className="font-medium hover:underline">
                    {i.vars?.full_name ?? i.email}
                  </Link>
                  <p className="text-xs text-fg-3">
                    {i.email}
                    {i.linkedin_url ? (
                      <>
                        {" · "}
                        <a href={i.linkedin_url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                          LinkedIn
                        </a>
                      </>
                    ) : null}
                  </p>
                </td>
                <td className="px-4 py-2.5">
                  {i.vars?.company ?? "–"}
                  {i.vars?.title ? <p className="text-xs text-fg-3">{i.vars.title}</p> : null}
                </td>
                <td className="px-4 py-2.5">
                  <Pill tone={ITEM_TONE[i.status] ?? "neutral"}>{ITEM_STATUS_LABEL[i.status] ?? i.status}</Pill>
                  {i.send_token && i.outcome === "check_sent_folder" ? (
                    <SendCheck slug={slug} itemId={i.id} canEdit={ws.role !== "viewer"} />
                  ) : (
                    <p className="text-xs text-fg-3">{day(i.replied_at) ?? day(i.emailed_at) ?? outcomeLabel(i.outcome) ?? ""}</p>
                  )}
                </td>
                {ownChannel ? (
                  <td className="px-4 py-2.5 text-xs">
                    {(() => {
                      const p = itemProgress(i, steps.length);
                      return (
                        <>
                          <p>{p.label}</p>
                          {p.detail || p.next ? (
                            <p className="text-fg-3">
                              {p.detail}
                              {p.next ? ` on ${day(p.next)}` : ""}
                            </p>
                          ) : null}
                        </>
                      );
                    })()}
                  </td>
                ) : null}
                <td className="max-w-80 px-4 py-2.5 text-xs text-fg-2">{i.reply_excerpt ? <p className="line-clamp-3 whitespace-pre-wrap">{i.reply_excerpt}</p> : null}</td>
                {canStop ? (
                  <td className="px-4 py-2.5 text-right">
                    {i.status === "queued" || (ownChannel && i.status === "emailed") ? <StopRecipientButton slug={slug} itemId={i.id} /> : null}
                  </td>
                ) : null}
                {editable ? (
                  <td className="px-4 py-2.5 text-right">
                    <form action={removeFromBatch}>
                      <input type="hidden" name="slug" value={slug} />
                      <input type="hidden" name="item_id" value={i.id} />
                      <button type="submit" className="text-xs text-fg-3 hover:text-red hover:underline">
                        Remove
                      </button>
                    </form>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
