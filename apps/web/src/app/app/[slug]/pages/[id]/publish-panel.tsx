"use client";

// Publishing in the Mac app (docs/gaps-2026-12.md G34): the approved version is rendered here with the editor's own
// renderer (components/landing/static-page.tsx) and uploaded through the team's relay to climbOS cloud
// (POST /__climbos/pages/publish, src-tauri/src/api/endpoints/pages.rs). Owners and Admins publish straight away
// (publish_page_now asks and approves in one step); others ask in Approvals, and anyone who can edit can then put the
// approved version on the web. Unpublish takes it off the web and back to a draft.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, toast, useConfirm } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { ProgressBar } from "@/components/progress";
import { IconArrowUpRight } from "@/components/icons";
import { buildStaticPage } from "@/components/landing/static-page";
import { createClient } from "@/lib/supabase/client";
import { openInBrowser } from "@/lib/open-external";
import { EngineError, engineApi } from "@/desktop/data/engine";
import type { PageData } from "@/lib/landing";
import { PublishForm } from "./forms";

export type PublishState = {
  status: "draft" | "published";
  draftHash: string;
  approvedHash: string | null;
  liveHash: string | null;
  liveUrl: string | null;
  livePath: string | null;
  liveAt: string | null;
  liveError: string | null;
  canApprove: boolean;
};

type Step = { label: string; percent: number };

const STEPS = {
  approve: { label: "Approving this version", percent: 10 },
  pull: { label: "Reading the approved version", percent: 25 },
  build: { label: "Building the page and its styles", percent: 45 },
  upload: { label: "Uploading to climbOS cloud", percent: 75 },
  down: { label: "Taking the page off the web", percent: 50 },
} satisfies Record<string, Step>;

const message = (e: unknown, fallback: string) => (e instanceof EngineError || e instanceof Error ? e.message || fallback : fallback);

/** Where the page stands, in one line. */
export function publishSummary(s: PublishState, blocks: number, waiting: boolean, when: (iso: string | null) => string): string {
  const onWeb = Boolean(s.livePath);
  const changed = onWeb && s.draftHash !== s.liveHash;
  const approvedNotLive = s.status === "published" && s.approvedHash !== s.liveHash;
  if (waiting) return "Waiting in Approvals. Editing the page now cancels the request.";
  if (onWeb && s.status !== "published") return "Still on the web, though it's no longer approved. Unpublish to take it down.";
  if (approvedNotLive && onWeb) return "A newer version is approved but isn't on the web yet.";
  if (approvedNotLive) return "Approved, not on the web yet.";
  if (changed) return `Changes not published yet. Visitors see the version published ${when(s.liveAt)}.`;
  if (onWeb) return `Published ${when(s.liveAt)}.`;
  if (blocks === 0) return "The page is empty. Open the editor, add a few blocks, then publish.";
  return s.canApprove ? "Not on the web yet. Publishing puts this exact version online." : "Not on the web yet. Asking to publish sends this exact version to Approvals.";
}

export function PublishPanel({
  slug,
  id,
  pageSlug,
  canEdit,
  blocks,
  waiting,
  state,
  liveAtText,
}: {
  slug: string;
  id: string;
  pageSlug: string;
  canEdit: boolean;
  blocks: number;
  waiting: boolean;
  state: PublishState;
  liveAtText: string;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(state.liveError);
  const onWeb = Boolean(state.livePath);
  const changed = state.draftHash !== (onWeb ? state.liveHash : state.approvedHash);
  const approvedNotLive = state.status === "published" && state.approvedHash !== state.liveHash;
  const busy = step !== null;

  /** Builds the approved version and puts it on the web. */
  const upload = async (approvedHash: string) => {
    const supabase = createClient();
    setStep(STEPS.pull);
    const [pageRes, footerRes] = await Promise.all([
      supabase.rpc("get_published_page", { ws_slug: slug, page_slug: pageSlug }),
      supabase.rpc("get_published_page_footer", { ws_slug: slug, page_slug: pageSlug }),
    ]);
    const live = Array.isArray(pageRes.data) ? (pageRes.data[0] as { data: PageData; seo: Record<string, string | null> | null; workspace_name: string } | undefined) : undefined;
    if (pageRes.error || !live) throw new Error("We couldn't read the approved version. Try again.");
    const footer = Array.isArray(footerRes.data) ? (footerRes.data[0] as { sender_name: string | null; postal_address: string | null } | undefined) : undefined;
    setStep(STEPS.build);
    const built = await buildStaticPage({
      data: live.data,
      seo: live.seo,
      workspaceName: live.workspace_name,
      senderName: footer?.sender_name,
      postalAddress: footer?.postal_address,
      ws: slug,
      page: pageSlug,
    });
    setStep(STEPS.upload);
    return engineApi<{ url: string; liveAt: string }>("/__climbos/pages/publish", { pageId: id, html: built.html, assets: built.assets, forms: built.forms, approvedHash });
  };

  const publish = async () => {
    setError(null);
    try {
      let hash = state.approvedHash;
      if (state.canApprove) {
        setStep(STEPS.approve);
        const { data, error: e } = await createClient().rpc("publish_page_now", { page: id });
        if (e) throw new Error(e.message);
        hash = data as string;
      }
      if (!hash) throw new Error("This version isn't approved yet.");
      const r = await upload(hash);
      toast("Your page is on the web", { description: r.url, tone: "success" });
      router.refresh();
    } catch (e) {
      setError(message(e, "We couldn't publish the page. Try again."));
      router.refresh();
    } finally {
      setStep(null);
    }
  };

  const unpublish = async () => {
    const yes = await confirm({ title: "Unpublish this page?", body: "Visitors will see a not-found page until it's published again. Responses already sent are kept.", confirmLabel: "Unpublish", destructive: true });
    if (!yes) return;
    setError(null);
    setStep(STEPS.down);
    try {
      await engineApi("/__climbos/pages/unpublish", { pageId: id });
      toast("The page is off the web", { tone: "success" });
      router.refresh();
    } catch (e) {
      setError(message(e, "We couldn't take the page down. Try again."));
    } finally {
      setStep(null);
    }
  };

  // What the main button does here.
  const primary = !canEdit || waiting || blocks === 0
    ? null
    : state.canApprove
      ? !onWeb || changed || approvedNotLive
        ? { label: onWeb ? "Publish changes" : "Publish", run: publish }
        : null
      : approvedNotLive
        ? { label: "Put the approved version on the web", run: publish }
        : null;
  const ask = canEdit && !state.canApprove && !waiting && blocks > 0 && changed && !(state.status === "published" && state.approvedHash === state.draftHash);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-fg-2">{publishSummary(state, blocks, waiting, () => liveAtText)}</p>
      {onWeb && state.liveUrl ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-meta text-fg-2">Live address</span>
          <CopyValue value={state.liveUrl} label="live address" className="text-ui font-medium text-fg" />
        </div>
      ) : null}
      {step ? (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={step.percent} label={step.label} />
          <p aria-live="polite" className="text-meta text-fg-2">{step.label}…</p>
        </div>
      ) : null}
      {error && !busy ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {primary ? (
          <Button onClick={() => void primary.run()} pending={busy && step !== STEPS.down} disabled={busy}>
            {primary.label}
          </Button>
        ) : null}
        {ask ? <PublishForm slug={slug} id={id} label={state.status === "published" ? "Ask to publish changes" : "Ask to publish"} /> : null}
        {onWeb && state.liveUrl ? (
          <Button variant="secondary" onClick={() => void openInBrowser(state.liveUrl!)} disabled={busy}>
            <IconArrowUpRight /> View live
          </Button>
        ) : null}
        {onWeb && canEdit ? (
          <Button variant="danger" size="sm" onClick={() => void unpublish()} pending={step === STEPS.down} disabled={busy}>
            Unpublish
          </Button>
        ) : null}
      </div>
    </div>
  );
}
