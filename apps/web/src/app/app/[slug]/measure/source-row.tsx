"use client";

import { useState, useTransition } from "react";
import { chooseSources, disconnectGoogle, syncGoogle, type GoogleSyncState } from "@/app/measure-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";
import { useJobForm } from "@/lib/use-job-form";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { SubmitButton } from "@/components/submit-button";
import { IconEllipsis, IconGlobe } from "@/components/icons";
import { buttonClass, Checkbox, DropdownMenu, MenuItem, MenuLink, MenuSeparator, Pill, Select, toast, useConfirm } from "@/components/ui";

export type GoogleSource = {
  id: string;
  label: string;
  connected: boolean;
  /** "30 Nov 2026, 13:09", or null before the first sync. */
  syncedAt: string | null;
  site: string | null;
  property: string | null;
  sites: string[];
  properties: { id: string; name: string }[];
  /** The last sync's error, worded for people (connections.last_error), when the connection needs attention. */
  error: string | null;
  /** Google stopped accepting climbOS's access, or a permission is missing: Reconnect fixes it. */
  needsReconnect: boolean;
  /** The last sync stopped before reading everything (a big site, or it was stopped); the next one carries on. */
  partial: boolean;
};

const siteName = (s: string) => s.replace("sc-domain:", "").replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The Google connection as one row: what it reads and when it last synced,
 * "Sync now", and a menu for choosing the website and Analytics property
 * (saved as soon as you pick), reconnecting and disconnecting.
 */
export function GoogleSourceRow({ slug, source, canEdit, reconnectHref }: { slug: string; source: GoogleSource; canEdit: boolean; reconnectHref: string | null }) {
  const sync = useActionForm<GoogleSyncState>(syncGoogle);
  // In the Mac app the sync is a background job: follow it with a progress bar until it finishes.
  const synced = useJobForm(sync.state);
  const syncing = sync.pending || synced.waiting;
  const confirm = useConfirm();
  const [, startTransition] = useTransition();
  const unchosen = !source.site && !source.property;
  const [choosing, setChoosing] = useState(unchosen);
  const [choice, setChoice] = useState({ site: source.site ?? "", property: source.property ?? "" });
  const saver = useAutosave({
    initial: choice,
    save: async (v) => {
      const fd = new FormData();
      fd.set("slug", slug);
      fd.set("id", source.id);
      fd.set("site", v.site);
      fd.set("property", v.property);
      const r = await chooseSources(undefined, fd);
      return r?.error ? { error: r.error } : { ok: true };
    },
  });
  const pick = (next: Partial<typeof choice>) => {
    const v = { ...choice, ...next };
    setChoice(v);
    void saver.commit(v);
  };

  const disconnect = async () => {
    let deleteData = false;
    const yes = await confirm({
      title: "Disconnect Google?",
      body: (
        <span className="flex flex-col gap-3">
          <span>climbOS stops syncing and gives up its access. Numbers already synced stay unless you tick the box.</span>
          <label className="flex items-center gap-2 text-ui text-fg">
            <Checkbox onCheckedChange={(v) => (deleteData = v)} /> Also delete the numbers synced from Google
          </label>
        </span>
      ),
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!yes) return;
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", source.id);
    if (deleteData) fd.set("delete_data", "on");
    startTransition(async () => {
      const r = await disconnectGoogle(undefined, fd);
      toast(r?.error ?? r?.ok ?? "Google is disconnected.", { tone: r?.error ? "error" : "success" });
    });
  };

  const what = [source.site ? siteName(source.site) : null, source.properties.find((p) => p.id === source.property)?.name ?? null].filter(Boolean).join(" and ");

  return (
    <div className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="grid size-9 shrink-0 place-items-center self-start rounded-control border border-line bg-surface-2 text-fg-3"><IconGlobe /></span>
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
            Google Search Console and Analytics
            <Pill tone={source.connected ? "good" : "bad"}>{source.connected ? "Connected" : "Needs attention"}</Pill>
          </p>
          <p className="text-meta text-fg-2 [overflow-wrap:anywhere]">
            {what ? `Reads ${what}. ` : "Choose your website to start. "}
            {source.syncedAt ? `Synced ${source.syncedAt}.` : "Not synced yet."}
            {source.partial ? " Some of it is still to come; the next sync carries on." : null}
          </p>
          {!source.connected && source.error ? <p className="text-meta text-red [overflow-wrap:anywhere]">{source.error}</p> : null}
        </div>
        {canEdit ? (
          <div className="flex items-center gap-1">
            {source.needsReconnect && reconnectHref ? (
              <a href={reconnectHref} className={buttonClass("primary", "sm")}>
                Reconnect Google
              </a>
            ) : (
              <form {...sync.form}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={source.id} />
                <SubmitButton variant={source.syncedAt ? "ghost" : "primary"} size="sm" pending={syncing} pendingLabel="Syncing…" disabled={unchosen && !choice.site && !choice.property}>
                  {source.syncedAt ? "Sync now" : process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? "Sync last 12 months" : "Sync last 90 days"}
                </SubmitButton>
              </form>
            )}
            <DropdownMenu
              align="end"
              trigger={
                <button type="button" aria-label="Google connection options" className={buttonClass("ghost", "sm", "w-8 px-0")}>
                  <IconEllipsis />
                </button>
              }
            >
              <MenuItem onClick={() => setChoosing((c) => !c)}>{choosing ? "Hide website and property" : "Choose website and property"}</MenuItem>
              {reconnectHref ? <MenuLink href={reconnectHref}>Reconnect Google</MenuLink> : null}
              <MenuSeparator />
              <MenuItem tone="danger" onClick={() => void disconnect()}>
                Disconnect Google
              </MenuItem>
            </DropdownMenu>
          </div>
        ) : null}
      </div>
      {synced.waiting ? <JobProgressPanel job={synced.job} title="Syncing Google" stages={JOB_STAGES.google_sync} /> : <FormMessage state={synced} />}
      {canEdit && choosing ? (
        <div className="flex flex-col gap-3 border-t border-line pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta text-fg-2">Saved as soon as you choose.</span>
            <SaveStatus state={saver.state} onRetry={() => void saver.retry()} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5 text-ui font-medium">
              Website (from Search Console)
              <Select
                value={choice.site}
                onValueChange={(site) => pick({ site })}
                placeholder="Choose your website"
                options={source.sites.map((x) => ({ value: x, label: siteName(x) }))}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5 text-ui font-medium">
              Analytics property
              <Select
                value={choice.property}
                onValueChange={(property) => pick({ property })}
                placeholder="Choose a property"
                options={source.properties.map((p) => ({ value: p.id, label: p.name }))}
              />
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
}
