import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { CHANNEL_LABEL, managedFromName } from "@climbos/leads/outreach";
import { Card, EmptyState, Pill, buttonClass } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { disconnectMailbox } from "@/app/outreach-actions";
import { mailboxOptions } from "@/lib/outreach-mailbox";
import { visibleSending } from "@/lib/outreach-managed";
import { SenderDetailsPrompt } from "@/components/sender-details-prompt";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { BATCH_STATUS } from "./status";
import { NewBatchForm, OutreachSettingsForm } from "./outreach-forms";

export const metadata: Metadata = { title: "Outreach" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ mailbox?: string }> };

export default function Outreach(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}

type Sending = {
  mode: "own" | "managed" | "unavailable";
  provider: "gmail" | "outlook" | null;
  address: string | null;
  needs_reconnect: boolean;
  managed_available: boolean;
  daily_limit: number;
  daily_max: number;
  sender_name: string;
  has_postal_address: boolean;
};

const MAILBOX_MESSAGE: Record<string, { tone: "good" | "bad"; text: string }> = {
  "connected-gmail": { tone: "good", text: "Gmail connected. New batches send from your mailbox." },
  "connected-outlook": { tone: "good", text: "Outlook connected. New batches send from your mailbox." },
  permission: { tone: "bad", text: "climbOS needs permission to send and to see replies, so it can stop follow-ups. Try again and allow both." },
  "no-refresh": { tone: "bad", text: "The mailbox didn't stay connected. Try again." },
  "no-address": { tone: "bad", text: "We couldn't tell which address to send from. Try again with a mailbox that has an email address." },
  cancelled: { tone: "bad", text: "Connecting was cancelled." },
  expired: { tone: "bad", text: "That took too long. Try connecting again." },
  failed: { tone: "bad", text: "We couldn't connect the mailbox. Please try again." },
};

async function Content({ params, searchParams }: Props) {
  const { slug } = await params;
  const { mailbox: mailboxResult } = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: sendingData }, { data: settings }, { data: batches }, { data: lists }, { data: counts }] = await Promise.all([
    supabase.rpc("outreach_sending", { ws: ws.id }),
    supabase.from("outreach_settings").select("paused").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("outreach_batches").select("id, name, status, created_at, last_error").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(50),
    supabase.from("lead_lists").select("id, name, kind").eq("workspace_id", ws.id).order("name"),
    // Counted in the database: fetching every item hit the API's 1,000-row cap.
    supabase.rpc("outreach_batch_counts", { ws: ws.id, max_batches: 50 }),
  ]);
  // Managed sending is off unless the platform turns it on: then only Gmail and Outlook are offered.
  const sending = await visibleSending((sendingData ?? { mode: "unavailable", daily_limit: 10, daily_max: 100, sender_name: ws.name, has_postal_address: false }) as Sending);
  const options = mailboxOptions();
  const canEdit = ws.role !== "viewer";
  const isOwner = ws.role === "owner";
  const notice = mailboxResult ? MAILBOX_MESSAGE[mailboxResult] : undefined;

  const tally = new Map<string, { people: number; emailed: number; replied: number }>();
  for (const c of (counts ?? []) as { batch_id: string; people: number; emailed: number; replied: number }[]) tally.set(c.batch_id, c);

  const connectLinks = (["gmail", "outlook"] as const).filter((p) => options[p] && !(sending.mode === "own" && sending.provider === p && !sending.needs_reconnect));

  return (
    <div className="grid gap-6 p-6 lg:grid-cols-[1fr_360px]">
      <div className="flex flex-col gap-4">
        <div>
          <h2 className="text-lg">Outreach</h2>
          <p className="max-w-2xl text-[13px] text-fg-2">
            Email business contacts from a lead list. You write the emails; the workspace owner approves each batch before anything is sent; follow-ups stop as soon as someone replies. climbOS never signs in to LinkedIn or messages anyone there.
          </p>
        </div>

        <SenderDetailsPrompt slug={slug} workspaceId={ws.id} businessName={ws.name} canEdit={canEdit} />
        {canEdit ? (
          <Card className="flex flex-col gap-3 p-4">
            <p className="text-[13px] font-medium">New batch</p>
            <NewBatchForm slug={slug} lists={lists ?? []} />
          </Card>
        ) : null}

        {!batches?.length ? (
          <EmptyState icon={<IconUsers />} title="No batches yet" body="Build one from a lead list. Nothing is sent until the owner approves it." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Batch</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">People</th>
                  <th className="px-4 py-2 text-right font-medium">Emailed</th>
                  <th className="px-4 py-2 text-right font-medium">Replied</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => {
                  const s = BATCH_STATUS[b.status as keyof typeof BATCH_STATUS] ?? BATCH_STATUS.draft;
                  const t = tally.get(b.id) ?? { people: 0, emailed: 0, replied: 0 };
                  return (
                    <tr key={b.id} className="border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5">
                        <Link href={`/app/${slug}/leads/outreach/${b.id}`} className="font-medium hover:underline">
                          {b.name}
                        </Link>
                        {b.last_error ? <p className="text-xs text-red">{b.last_error}</p> : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <Pill tone={s.tone}>{s.label}</Pill>
                      </td>
                      <td className="tnum px-4 py-2.5 text-right">{t.people}</td>
                      <td className="tnum px-4 py-2.5 text-right">{t.emailed}</td>
                      <td className="tnum px-4 py-2.5 text-right">{t.replied}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[13px] font-medium">Sending from</p>
            {sending.mode === "own" ? (
              sending.needs_reconnect ? <Pill tone="warn">Reconnect</Pill> : <Pill tone="good">Connected</Pill>
            ) : sending.mode === "managed" ? (
              <Pill tone="good">Ready</Pill>
            ) : (
              <Pill>Not connected</Pill>
            )}
          </div>
          {sending.mode === "own" && sending.provider ? (
            <p className="text-[13px]">
              <span className="font-medium">{sending.address}</span> <span className="text-fg-2">({CHANNEL_LABEL[sending.provider]})</span>
            </p>
          ) : sending.mode === "managed" ? (
            <>
              <p className="text-[13px] font-medium">{CHANNEL_LABEL.managed}</p>
              <p className="text-xs text-fg-2">
                Your emails show as “{managedFromName(sending.sender_name)}” and end with your postal address. Replies appear on each batch, and we let you know when someone answers.
              </p>
            </>
          ) : (
            <p className="text-xs text-fg-2">
              {!connectLinks.length
                ? "Sending from your own mailbox is coming soon. You can build and write batches meanwhile."
                : isOwner
                  ? "Connect your Gmail or Outlook to start sending. Emails go out from your own address, and replies land in your inbox."
                  : "Ask the workspace owner to connect their Gmail or Outlook to start sending. You can build and write batches meanwhile."}
            </p>
          )}
          {!sending.has_postal_address ? (
            <p className="text-xs text-red">
              Add your postal address in{" "}
              <Link href={`/app/${slug}/settings/business`} className="underline">
                Business profile
              </Link>{" "}
              before sending. The law needs it in every outreach email.
            </p>
          ) : null}
          {notice ? <p className={`text-xs ${notice.tone === "good" ? "text-sage" : "text-red"}`}>{notice.text}</p> : null}
          {isOwner ? (
            <div className="flex flex-wrap items-center gap-2">
              {connectLinks.map((p) => (
                // A plain link: the start route redirects to Google or Microsoft.
                <a key={p} href={`/api/connections/mailbox/${p}/start?ws=${encodeURIComponent(slug)}`} className={buttonClass("secondary", "sm")}>
                  {sending.mode === "own" && sending.provider === p ? "Reconnect" : "Connect"} {CHANNEL_LABEL[p]}
                </a>
              ))}
              {sending.mode === "own" ? (
                <form action={disconnectMailbox}>
                  <input type="hidden" name="slug" value={slug} />
                  <button type="submit" className="text-xs text-red hover:underline">
                    Disconnect{sending.managed_available ? " and use climbOS managed sending" : ""}
                  </button>
                </form>
              ) : null}
            </div>
          ) : sending.mode === "managed" && connectLinks.length ? (
            <p className="text-xs text-fg-3">The workspace owner can connect their own mailbox instead.</p>
          ) : null}
          {sending.mode === "own" && connectLinks.length ? (
            <p className="text-xs text-fg-3">Batches only go out the way they were approved. Switching mailboxes holds the ones approved for this one.</p>
          ) : null}
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[13px] font-medium">Settings</p>
          <OutreachSettingsForm
            slug={slug}
            isOwner={isOwner}
            values={{ dailyLimit: sending.daily_limit, dailyMax: sending.daily_max, paused: !!settings?.paused, managed: sending.mode === "managed" }}
          />
        </Card>
      </div>
    </div>
  );
}
