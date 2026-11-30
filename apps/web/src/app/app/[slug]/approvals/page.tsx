import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { decideApproval } from "@/app/actions";
import Link from "next/link";
import { EmptyState, Pill } from "@/components/ui";
import { IconArrowRight, IconCheck, IconInbox, IconX } from "@/components/icons";
import { formatDateTime } from "@/lib/format";
import { toFriendly } from "../journeys/[id]/personal-details";
import { composeEmails, itemSteps, replySubject, waitLabel, type OutreachStep, type OutreachVars, type PersonalMessage } from "@climbos/leads/outreach";
import { OutreachPeople, type OutreachPerson } from "./outreach-people";
import { Avatar } from "@/components/avatar";
import { SubmitButton } from "@/components/submit-button";
import { myTimeZone } from "@/lib/me";
import { createClient } from "@/lib/supabase/server";
import { personName, type Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";

export const metadata: Metadata = { title: "Approvals" };

export default function Approvals({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ApprovalsContent params={params} />
    </Suspense>
  );
}

type Approval = {
  id: string;
  kind: string;
  title: string;
  summary: string | null;
  estimated_cost_cents: number;
  status: "pending" | "approved" | "rejected" | "expired";
  created_at: string;
  decided_at: string | null;
  requested_by: string | null;
  decided_by: string | null;
  payload: Record<string, unknown> | null;
};

/** Times in the viewer's own time zone (Settings › Your profile), and teammates by id. */
type View = { tz: string | undefined; people: Map<string, Person> };

/** Plain names for what each approval does; never the internal key. */
const KIND_LABELS: Record<string, string> = {
  "journey.activate": "Turn on journey",
  "content.publish": "Schedule post",
  "page.publish": "Publish page",
  "ads.launch": "Launch ad campaign",
  "ads.budget": "Raise ad budget",
  "outreach.email": "Send outreach",
  "experiment.start": "Start experiment",
};
const kindLabel = (k: string) => KIND_LABELS[k] ?? "Change";

type Preview = { href: string | null; label: string; lines: string[]; people?: OutreachPerson[] };

const str = (v: unknown) => (typeof v === "string" ? v : null);
const excerpt = (t: string | null | undefined, n = 220) => {
  const s = toFriendly((t ?? "").replace(/\s+/g, " ").trim());
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
/** Approval summaries are written by the database; keep them free of vendor and time-zone jargon. */
const plainSummary = (s: string, tz: string | undefined) =>
  s
    .replace(/ from your own mailbox through OpenOutreach/g, " from your own mailbox")
    .replace(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/g, (_, d: string, t: string) => formatDateTime(`${d}T${t}:00Z`, { timeZone: tz }));

const statusTone = { pending: "warn", approved: "good", rejected: "bad", expired: "neutral" } as const;

async function ApprovalsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("approvals")
    .select("id, kind, title, summary, estimated_cost_cents, status, created_at, decided_at, requested_by, decided_by, payload")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(100);
  const rows = (data ?? []) as Approval[];
  const [tz, { data: members }] = await Promise.all([myTimeZone(), supabase.rpc("workspace_member_profiles", { ws: ws.id })]);
  const view: View = { tz, people: new Map(((members ?? []) as (Person & { id: string })[]).map((m) => [m.id, m])) };
  const pending = rows.filter((r) => r.status === "pending");
  const done = rows.filter((r) => r.status !== "pending");
  const canDecide = ws.role !== "viewer";
  const previews = await loadPreviews(supabase, ws.id, slug, pending);

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle="Everything climbOS wants to send or change waits here until an owner or editor approves it."
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<IconInbox />}
          title="Nothing waiting"
          body="When climbOS prepares an email, a post, an ad change or a store change, it appears here with its cost and what it will do."
        />
      ) : (
        <div className="flex flex-col">
          <Section title="Waiting" count={pending.length}>
            {pending.map((a) => (
              <Row key={a.id} a={a} view={view} preview={previews.get(a.id)} extra={previews.get(a.id)?.people?.length ? <OutreachPeople slug={slug} people={previews.get(a.id)!.people!} canEdit={canDecide} /> : null}>
                {canDecide ? (
                  <div className="flex gap-1.5 opacity-80 group-hover:opacity-100">
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="decision" value="reject" />
                      <SubmitButton variant="secondary" size="sm" icon={<IconX />}>Reject</SubmitButton>
                    </form>
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="decision" value="approve" />
                      <SubmitButton size="sm" icon={<IconCheck />}>Approve</SubmitButton>
                    </form>
                  </div>
                ) : (
                  <Pill tone="warn">Waiting</Pill>
                )}
              </Row>
            ))}
          </Section>
          {done.length > 0 ? (
            <Section title="Decided" count={done.length}>
              {done.map((a) => (
                <Row key={a.id} a={a} view={view} preview={linkOnly(slug, a)}>
                  <Pill tone={statusTone[a.status]}>{a.status[0].toUpperCase() + a.status.slice(1)}</Pill>
                </Row>
              ))}
            </Section>
          ) : null}
        </div>
      )}
    </>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="sticky top-0 flex items-center gap-2 border-b border-line bg-surface-2 px-6 py-2 text-xs font-medium text-fg-2">
        {title} <span className="tnum rounded-full bg-hover px-1.5 text-[11px]">{count}</span>
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

function Row({ a, view, preview, extra, children }: { a: Approval; view: View; preview?: Preview | null; extra?: React.ReactNode; children: React.ReactNode }) {
  const who = a.status === "pending" ? a.requested_by : a.decided_by;
  const person = who ? view.people.get(who) : undefined;
  return (
    <li className="group flex flex-wrap items-start gap-3 border-b border-line px-4 py-3 hover:bg-hover sm:px-6">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[13px] font-medium [overflow-wrap:anywhere]">
          {preview?.href ? (
            <Link href={preview.href} className="hover:underline">
              {a.title}
            </Link>
          ) : (
            a.title
          )}
        </p>
        <p className="text-xs text-fg-2">
          {kindLabel(a.kind)} · {formatDateTime(a.status === "pending" ? a.created_at : (a.decided_at ?? a.created_at), { timeZone: view.tz })}
          {a.estimated_cost_cents > 0 ? ` · up to ${(a.estimated_cost_cents / 100).toFixed(2)} spend` : ""}
        </p>
        {person ? (
          <p className="mt-1 flex items-center gap-1.5 text-xs text-fg-2">
            <Avatar person={person} size={16} />
            {a.status === "pending" ? "Asked by" : a.status === "approved" ? "Approved by" : a.status === "rejected" ? "Turned down by" : "Decided by"} {personName(person)}
          </p>
        ) : null}
        {a.summary ? <p className="mt-1 text-xs text-fg-2">{plainSummary(a.summary, view.tz)}</p> : null}
        {preview?.lines.length ? (
          <div className="mt-2 flex max-h-96 flex-col gap-1 overflow-y-auto rounded-[8px] border border-line bg-surface p-2.5 text-xs text-fg-2">
            {preview.lines.map((l, i) => (
              <p key={i} className={i === 0 || /^Step \d+ · /.test(l) ? "font-medium text-fg" : "whitespace-pre-wrap"}>{l}</p>
            ))}
          </div>
        ) : null}
        {extra}
        {preview?.href ? (
          <Link href={preview.href} className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-sage hover:text-fg">
            {preview.label} <IconArrowRight />
          </Link>
        ) : null}
      </div>
      <div className="self-center">{children}</div>
    </li>
  );
}

function linkOnly(slug: string, a: Approval): Preview | null {
  const p = a.payload ?? {};
  const base = `/app/${slug}`;
  const id = (k: string) => str(p[k]);
  switch (a.kind) {
    case "content.publish":
      return id("content_id") ? { href: `${base}/calendar/${id("content_id")}`, label: "Open post", lines: [] } : null;
    case "journey.activate":
      return id("journey_id") ? { href: `${base}/journeys/${id("journey_id")}`, label: "Open journey", lines: [] } : null;
    case "page.publish":
      return id("page_id") ? { href: `${base}/pages/${id("page_id")}`, label: "Open page", lines: [] } : null;
    case "ads.launch":
    case "ads.budget":
      return id("campaign_id") ? { href: `${base}/ads/${id("campaign_id")}`, label: "Open campaign", lines: [] } : null;
    case "outreach.email":
      return id("batch_id") ? { href: `${base}/outreach/campaigns/${id("batch_id")}`, label: "Open campaign", lines: [] } : null;
    case "experiment.start":
      return id("experiment_id") ? { href: `${base}/experiments/${id("experiment_id")}`, label: "Open experiment", lines: [] } : null;
    default:
      return null;
  }
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** A short look at what will actually go out, for the approvals still waiting. */
async function loadPreviews(supabase: Supabase, workspaceId: string, slug: string, pending: Approval[]): Promise<Map<string, Preview | null>> {
  const ids = (kind: string, key: string) => [...new Set(pending.filter((a) => a.kind === kind).map((a) => str(a.payload?.[key])).filter((v): v is string => !!v))];
  const contentIds = ids("content.publish", "content_id");
  const journeyIds = ids("journey.activate", "journey_id");
  const batchIds = ids("outreach.email", "batch_id");
  const pageIds = ids("page.publish", "page_id");
  const none = Promise.resolve({ data: [] as never[] });
  const [content, steps, batches, pages, people] = await Promise.all([
    contentIds.length ? supabase.from("content_items").select("id, body").eq("workspace_id", workspaceId).in("id", contentIds) : none,
    journeyIds.length ? supabase.from("journey_steps").select("journey_id, position, subject, body").in("journey_id", journeyIds).order("position") : none,
    batchIds.length ? supabase.from("outreach_batches").select("id, steps").eq("workspace_id", workspaceId).in("id", batchIds) : none,
    pageIds.length ? supabase.from("landing_pages").select("id, title, slug").eq("workspace_id", workspaceId).in("id", pageIds) : none,
    batchIds.length ? supabase.from("outreach_items").select("id, batch_id, email, vars, message, send_after").eq("workspace_id", workspaceId).in("batch_id", batchIds).order("created_at").limit(600) : none,
  ]);
  const peopleBy = new Map<string, { id: string; email: string; vars: OutreachVars; message: PersonalMessage | null; send_after: string | null }[]>();
  for (const p of (people.data ?? []) as { id: string; batch_id: string; email: string; vars: OutreachVars; message: PersonalMessage | null; send_after: string | null }[]) {
    peopleBy.set(p.batch_id, [...(peopleBy.get(p.batch_id) ?? []), p]);
  }
  const body = new Map(((content.data ?? []) as { id: string; body: string }[]).map((c) => [c.id, c.body]));
  const stepsBy = new Map<string, { subject: string | null; body: string }[]>();
  for (const s of (steps.data ?? []) as { journey_id: string; subject: string | null; body: string }[]) stepsBy.set(s.journey_id, [...(stepsBy.get(s.journey_id) ?? []), s]);
  const batchSteps = new Map(((batches.data ?? []) as { id: string; steps: { subject?: string; body?: string }[] }[]).map((b) => [b.id, b.steps ?? []]));
  const pageBy = new Map(((pages.data ?? []) as { id: string; title: string; slug: string }[]).map((p) => [p.id, p]));

  const out = new Map<string, Preview | null>();
  for (const a of pending) {
    const link = linkOnly(slug, a);
    if (!link) {
      out.set(a.id, null);
      continue;
    }
    const p = a.payload ?? {};
    let lines: string[] = [];
    if (a.kind === "content.publish") {
      const b = body.get(str(p.content_id) ?? "");
      if (b) lines = [excerpt(b, 280)];
    } else if (a.kind === "journey.activate") {
      const list = stepsBy.get(str(p.journey_id) ?? "") ?? [];
      lines = list.slice(0, 3).map((s, i) => `Email ${i + 1}: ${excerpt(s.subject) || "(no subject)"} — ${excerpt(s.body, 120)}`);
      if (list.length > 3) lines.push(`…and ${list.length - 3} more`);
    } else if (a.kind === "outreach.email") {
      // Every step the approval covers, from the approval itself (the batch can't change once approved).
      const approved = Array.isArray(p.steps) ? (p.steps as OutreachStep[]) : null;
      const list = (approved ?? batchSteps.get(str(p.batch_id) ?? "") ?? []) as OutreachStep[];
      const first = list[0];
      if (first) {
        lines = [`Step 1 · ${excerpt(first.subject) || "(no subject)"}`, toFriendly(first.body ?? "")];
        list.slice(1).forEach((f, i) => {
          const subject = f.subject?.trim() ? `${excerpt(f.subject)} (new thread)` : `${replySubject(first.subject ?? "")} (same thread)`;
          lines.push(`Step ${i + 2} · ${waitLabel(f)} later, only if there's no reply · ${subject}`, toFriendly(f.body ?? ""));
        });
        if (list.length > 1) lines.push("Each person stops getting follow-ups as soon as they reply, bounce, unsubscribe or go on your do-not-contact list.");
        // Campaigns (the outreach engine): the other versions tested, and the mailboxes they go from.
        list.forEach((st, i) => {
          const vs = (st as OutreachStep & { variants?: { key: string; subject?: string | null; body: string }[] }).variants ?? [];
          for (const v of vs) lines.push(`Step ${i + 1}, version ${v.key} · ${excerpt(v.subject ?? "") || "same subject"}`, toFriendly(v.body ?? ""));
        });
        const boxes = Array.isArray(p.mailboxes) ? (p.mailboxes as string[]) : [];
        if (boxes.length) lines.push(`Sends from ${boxes.length === 1 ? boxes[0] : `${boxes.length} mailboxes in turn: ${boxes.join(", ")}`}.`);
      }
      // Every person's first email, exactly as it goes (their own when climbOS wrote one), to read, edit or remove.
      const footer = { senderName: str(p.sender_name) ?? "", postalAddress: str(p.postal_address) ?? "" };
      const who = peopleBy.get(str(p.batch_id) ?? "") ?? [];
      const outPeople: OutreachPerson[] = who.map((i) => {
        const own = !!i.message;
        const mail = composeEmails(itemSteps(list, i.message), i.vars ?? {}, footer);
        const subject = "missing" in mail ? (i.message?.subject ?? first?.subject ?? "") : mail.subject;
        const body = own ? (i.message?.body ?? "") : "missing" in mail ? (first?.body ?? "") : (mail.bodies[0] ?? "").split("\n\n--\n")[0]!;
        return { id: i.id, name: i.vars?.full_name ?? i.email, email: i.email, company: i.vars?.company ?? null, subject, body, own, sendAfter: i.send_after };
      });
      if (outPeople.some((x) => x.own)) {
        out.set(a.id, { ...link, lines: lines.slice(0, 0), people: outPeople });
        continue;
      }
      if (outPeople.length) {
        out.set(a.id, { ...link, lines, people: outPeople });
        continue;
      }
    } else if (a.kind === "page.publish") {
      const pg = pageBy.get(str(p.page_id) ?? "");
      if (pg) lines = [pg.title, `Goes live at /p/${slug}/${pg.slug}`];
    }
    out.set(a.id, { ...link, lines });
  }
  return out;
}
