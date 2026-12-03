"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import type { FormState } from "@/app/actions";
import { cancelCampaign, requestCampaignApproval, setCampaignPaused } from "@/app/outreach-campaign-actions";
import { Button, toast, useConfirm } from "@/components/ui";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/sequence", label: "Sequence" },
  { href: "/people", label: "People" },
  { href: "/schedule", label: "Schedule" },
  { href: "/settings", label: "Settings" },
];

/** The campaign's sections, as links flush with the header divider. */
export function CampaignTabs({ slug, id }: { slug: string; id: string }) {
  const path = usePathname();
  const base = `/app/${slug}/outreach/campaigns/${id}`;
  return (
    <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:-mx-6 sm:px-6 [&::-webkit-scrollbar]:hidden">
      <nav aria-label="Campaign" className="-mb-px flex w-max gap-1">
        {TABS.map((t) => {
          const to = base + t.href;
          const active = t.href === "" ? path === base : path.startsWith(to);
          return (
            <Link
              key={t.label}
              href={to}
              aria-current={active ? "page" : undefined}
              className={`flex h-9 items-center border-b-2 px-2 text-ui transition-colors duration-150 ${active ? "border-fg text-fg" : "border-transparent text-fg-2 hover:text-fg"}`}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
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
