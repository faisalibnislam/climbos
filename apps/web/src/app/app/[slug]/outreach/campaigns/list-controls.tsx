"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { FormState } from "@/app/actions";
import { archiveCampaign, createCampaign, deleteCampaignDraft, duplicateCampaign, setCampaignPaused, setWorkspaceOutreachPaused } from "@/app/outreach-campaign-actions";
import { Button, DropdownMenu, ErrorText, MenuItem, MenuLink, MenuSeparator, Switch, buttonClass, inputClass, toast, useConfirm } from "@/components/ui";
import { IconEllipsis, IconSearch } from "@/components/icons";
import { SaveStatus, useAutosave } from "@/components/autosave";

/** "New campaign": a name, then straight into writing the emails. */
export function NewCampaignForm({ slug, primary = false }: { slug: string; primary?: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createCampaign, undefined);
  const [name, setName] = useState("");
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-center gap-2">
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          placeholder="Campaign name, e.g. Leeds dentists"
          aria-label="Campaign name"
          className={`${inputClass} w-64 max-w-full`}
        />
        <Button type="submit" variant={primary ? "primary" : "secondary"} disabled={pending}>
          {pending ? "Starting…" : "New campaign"}
        </Button>
      </div>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

/** Pause every campaign's sending at once (owners). Saves straight away. */
export function PauseAllSwitch({ slug, paused }: { slug: string; paused: boolean }) {
  const [on, setOn] = useState(paused);
  const auto = useAutosave<boolean>({
    initial: paused,
    delay: 0,
    save: async (v) => {
      const r = await setWorkspaceOutreachPaused(slug, v);
      return r.ok ? { ok: true } : { error: r.error };
    },
  });
  return (
    <div className="flex items-center gap-2">
      <Switch
        checked={on}
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
        label="Pause all outreach"
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </div>
  );
}

/** Search campaigns by name: updates ?q= a moment after typing stops (back to page 1). */
export function CampaignSearch({ initial }: { initial: string }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(initial);
  const [pending, start] = useTransition();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      const next = new URLSearchParams(params.toString());
      if (q.trim()) next.set("q", q.trim().slice(0, 100));
      else next.delete("q");
      next.delete("page");
      start(() => router.replace(`${path}${next.size ? `?${next}` : ""}`));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only typing starts a search
  }, [q]);
  return (
    <label className="relative flex items-center">
      <IconSearch width={14} height={14} className="pointer-events-none absolute left-2.5 text-fg-3" aria-hidden />
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        maxLength={100}
        placeholder="Search campaigns"
        aria-label="Search campaigns by name"
        aria-busy={pending}
        className={`${inputClass} w-56 max-w-full pl-8`}
      />
    </label>
  );
}

type RowProps = { slug: string; id: string; name: string; status: string; archived: boolean; canEdit: boolean };

/**
 * The "⋯" menu on a campaign (and its right-click menu in the Mac app): open a tab, duplicate, archive or bring
 * back (with Undo), and delete a draft that never sent (after asking).
 */
export function CampaignRowActions({ slug, id, name, status, archived, canEdit }: RowProps) {
  const router = useRouter();
  const ask = useConfirm();
  const [, start] = useTransition();
  const href = `/app/${slug}/outreach/campaigns/${id}`;

  const duplicate = () =>
    start(async () => {
      const r = await duplicateCampaign(slug, id);
      if ("error" in r) return void toast(r.error, { tone: "error" });
      toast(`Copied to "${name.slice(0, 115)} copy"`, { tone: "success", action: { label: "Open", onClick: () => router.push(`/app/${slug}/outreach/campaigns/${r.id}`) } });
    });

  const setArchived = (to: boolean) =>
    start(async () => {
      const r = await archiveCampaign(slug, id, to);
      if ("error" in r) return void toast(r.error, { tone: "error" });
      const paused = r.paused;
      toast(to ? (paused ? "Archived and paused" : "Archived") : "Back from the archive", {
        tone: "success",
        action: {
          label: "Undo",
          onClick: () =>
            start(async () => {
              const back = await archiveCampaign(slug, id, !to);
              // Archiving paused a live campaign: Undo resumes it too.
              const resumed = "error" in back || !paused ? back : await setCampaignPaused(slug, id, false);
              if ("error" in resumed) toast(resumed.error, { tone: "error" });
            }),
        },
      });
    });

  const remove = async () => {
    const ok = await ask({
      title: `Delete the draft "${name}"?`,
      body: "Its emails and the people in it go. No one has been sent anything. This can't be undone.",
      confirmLabel: "Delete draft",
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      const r = await deleteCampaignDraft(slug, id);
      toast("error" in r ? r.error : "Draft deleted", { tone: "error" in r ? "error" : "success" });
    });
  };

  return (
    <DropdownMenu
      align="end"
      contextMenu="row"
      trigger={
        <button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
          <IconEllipsis width={16} height={16} />
        </button>
      }
    >
      <MenuLink href={href}>Open</MenuLink>
      <MenuLink href={`${href}/sequence`}>Sequence</MenuLink>
      <MenuLink href={`${href}/people`}>People</MenuLink>
      <MenuLink href={`${href}/schedule`}>Schedule</MenuLink>
      <MenuLink href={`${href}/settings`}>Settings</MenuLink>
      {canEdit ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={duplicate}>Duplicate</MenuItem>
          <MenuItem onClick={() => setArchived(!archived)}>{archived ? "Bring back from archive" : "Archive"}</MenuItem>
          {status === "draft" ? (
            <MenuItem tone="danger" onClick={() => void remove()}>
              Delete draft
            </MenuItem>
          ) : null}
        </>
      ) : null}
    </DropdownMenu>
  );
}
