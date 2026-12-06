"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import type { FormState } from "@/app/actions";
import { cancelCampaign, discardCampaignChanges, requestCampaignApproval, requestCampaignChanges, setCampaignPaused } from "@/app/outreach-campaign-actions";
import { Button, toast, useConfirm } from "@/components/ui";
import { Banner } from "@/components/ui/page";
import { LinkTabs } from "@/components/ui/link-tabs";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/sequence", label: "Sequence" },
  { href: "/people", label: "People" },
  { href: "/schedule", label: "Schedule" },
  { href: "/settings", label: "Settings" },
];

/** The campaign's sections, as page tabs flush with the header divider. */
export function CampaignTabs({ slug, id }: { slug: string; id: string }) {
  const path = usePathname();
  const base = `/app/${slug}/outreach/campaigns/${id}`;
  return <LinkTabs aria-label="Campaign" items={TABS.map((t) => ({ href: base + t.href, label: t.label, active: t.href === "" ? path === base : path.startsWith(base + t.href) }))} />;
}

/** Send for approval (drafts), pause or resume (approved), cancel (behind a confirmation). */
export function CampaignActions({ slug, id, status, paused, hasSteps }: { slug: string; id: string; status: string; paused: boolean; hasSteps: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(requestCampaignApproval, undefined);
  const [busy, start] = useTransition();
  const [doing, setDoing] = useState<"pause" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  const running = status === "approved" || status === "sending";
  const open = status === "draft" || status === "pending" || running;

  const pause = () =>
    start(async () => {
      setDoing("pause");
      setError(null);
      const r = await setCampaignPaused(slug, id, !paused);
      if (!r.ok) setError(r.error);
      else toast(paused ? "Resumed the campaign" : "Paused the campaign", { tone: "success" });
    });
  const cancel = async () => {
    const ok = await confirm({
      title: "Cancel this campaign?",
      body: running ? "No one else gets an email from it, and follow-ups stop. This can't be undone." : "The campaign and its approval request stop. This can't be undone.",
      confirmLabel: "Cancel campaign",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      setDoing("cancel");
      const r = await cancelCampaign(slug, id);
      if (!r.ok) setError(r.error);
      else toast("Cancelled the campaign", { tone: "success" });
    });
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {open ? (
          <Button type="button" variant="danger" onClick={() => void cancel()} disabled={busy} pending={busy && doing === "cancel"}>
            Cancel campaign
          </Button>
        ) : null}
        {running ? (
          <Button type="button" variant="secondary" onClick={pause} disabled={busy} pending={busy && doing === "pause"}>
            {paused ? "Resume" : "Pause"}
          </Button>
        ) : null}
        {status === "draft" || status === "pending" ? (
          <form action={action}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="batch_id" value={id} />
            <Button type="submit" pending={pending} disabled={pending || !hasSteps}>
              {status === "pending" ? "Ask again for approval" : "Send for approval"}
            </Button>
          </form>
        ) : null}
      </div>
      {!hasSteps && (status === "draft" || status === "pending") && !(state?.error || error) ? <p className="text-meta text-fg-2">Write the first email to send it for approval.</p> : null}
      {state?.error || error ? (
        <p role="alert" className="max-w-md text-right text-xs text-red">
          {state?.error ?? error}
          {state?.link ? (
            <>
              {" "}
              <Link href={state.link} className="underline underline-offset-2">
                Go there
              </Link>
            </>
          ) : null}
        </p>
      ) : state?.ok ? (
        <p role="status" className="max-w-md text-right text-xs text-sage">
          {state.ok}{" "}
          {state.link ? (
            <Link href={state.link} className="underline underline-offset-2">
              Open Approvals
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/** A running campaign's pending changes and new people (gap G7): ask an Owner or Admin to approve them, or discard them. */
export function CampaignChanges({ slug, id, changed, asked, canEdit }: { slug: string; id: string; changed: string[]; asked: boolean; canEdit: boolean }) {
  const [busy, start] = useTransition();
  const [doing, setDoing] = useState<"ask" | "discard" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  const what = changed.length > 1 ? `${changed.slice(0, -1).join(", ")} and ${changed[changed.length - 1]}` : changed[0];
  const ask = () =>
    start(async () => {
      setDoing("ask");
      setError(null);
      const r = await requestCampaignChanges(slug, id);
      if (!r.ok) setError(r.error);
      else toast("Asked for approval", { tone: "success", description: "An Owner or Admin approves it in Approvals." });
    });
  const discard = async () => {
    const ok = await confirm({
      title: "Discard these changes?",
      body: `This drops ${what}. The approved version keeps sending.`,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep them",
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      setDoing("discard");
      setError(null);
      const r = await discardCampaignChanges(slug, id);
      if (!r.ok) setError(r.error);
      else toast("Discarded the changes", { tone: "success" });
    });
  };
  return (
    <Banner
      tone="warn"
      action={
        canEdit ? (
          <span className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void discard()} disabled={busy} pending={busy && doing === "discard"}>
              Discard
            </Button>
            {!asked ? (
              <Button type="button" size="sm" onClick={ask} disabled={busy} pending={busy && doing === "ask"}>
                Ask for approval
              </Button>
            ) : null}
          </span>
        ) : undefined
      }
    >
      <p>
        {asked ? `Waiting for an Owner or Admin to approve ${what}.` : `Not live yet: ${what}.`} The approved version keeps sending.
      </p>
      {error ? (
        <p role="alert" className="text-xs text-red">
          {error}
        </p>
      ) : null}
    </Banner>
  );
}
