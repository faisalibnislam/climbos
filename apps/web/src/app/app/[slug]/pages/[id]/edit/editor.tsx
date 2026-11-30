"use client";

import "@puckeditor/core/puck.css";
import { Puck, type Data, type Overrides } from "@puckeditor/core";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { requestPublish, savePageData } from "@/app/page-actions";
import { Tooltip, buttonClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconX } from "@/components/icons";
import { pageConfig, type PageMetadata } from "@/components/landing/puck-config";

type SaveState = {
  canEdit: boolean;
  dirty: boolean;
  saving: boolean;
  error?: string;
  savedAt?: string;
  save: () => void;
  publish: () => void;
  publishing: boolean;
  published?: string;
  empty: boolean;
  backHref: string;
  liveHref?: string;
  live: boolean;
};

const SaveContext = createContext<SaveState | null>(null);
const noop = () => () => {};

/** Replaces Puck's Publish button: saving keeps a draft; publishing goes through Approvals on the page screen. */
function HeaderActions() {
  const s = useContext(SaveContext);
  if (!s) return null;
  const label = s.saving ? "Saving…" : s.dirty ? "Save draft" : "Saved";
  return (
    <div className="flex items-center gap-2 font-sans">
      {s.error ? (
        <span role="alert" className="max-w-56 truncate text-xs text-red">{s.error}</span>
      ) : s.published ? (
        <Tooltip content={s.published}>
          <span role="status" className="max-w-64 truncate text-xs text-sage">Sent to Approvals</span>
        </Tooltip>
      ) : s.canEdit ? (
        <span className="hidden text-xs text-fg-2 sm:inline" aria-live="polite">
          {s.dirty ? "Unsaved changes" : s.savedAt ? `Saved ${new Date(s.savedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "Draft"}
        </span>
      ) : (
        <span className="text-xs text-fg-2">View only</span>
      )}
      {s.liveHref ? (
        <a href={s.liveHref} target="_blank" rel="noreferrer" className={buttonClass("ghost", "sm")}>
          <IconArrowUpRight /> Live<span className="sr-only"> page (opens in a new tab)</span>
        </a>
      ) : null}
      <Link href={s.backHref} className={buttonClass("secondary", "sm")}>
        <IconX /> Close
      </Link>
      {s.canEdit ? (
        // The span keeps the tooltip working while the button is disabled.
        <Tooltip content="Save (⌘S)">
          <span className="inline-flex">
            <button type="button" onClick={s.save} disabled={s.saving || !s.dirty} className={buttonClass("secondary", "sm")}>
              <IconCheck /> {label}
            </button>
          </span>
        </Tooltip>
      ) : null}
      {s.canEdit ? (
        <Tooltip content={s.empty ? "Add a block first" : "Saves the draft and sends it to Approvals"}>
          <span className="inline-flex">
            <button type="button" onClick={s.publish} disabled={s.publishing || s.saving || s.empty} className={buttonClass("primary", "sm")}>
              {s.publishing ? "Sending…" : s.live ? "Publish changes" : "Publish"}
            </button>
          </span>
        </Tooltip>
      ) : null}
    </div>
  );
}

const overrides: Partial<Overrides> = { headerActions: () => <HeaderActions /> };

export function PageEditor({
  slug,
  id,
  title,
  path,
  live,
  canEdit,
  initialData,
  metadata,
}: {
  slug: string;
  id: string;
  title: string;
  path: string;
  live: boolean;
  canEdit: boolean;
  initialData: Data;
  metadata: PageMetadata;
}) {
  const latest = useRef<Data>(initialData);
  const savedJson = useRef(JSON.stringify(initialData));
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string>();
  const [savedAt, setSavedAt] = useState<string>();
  const [saving, startSaving] = useTransition();
  const [publishing, startPublishing] = useTransition();
  const [published, setPublished] = useState<string>();
  const [empty, setEmpty] = useState(() => !(Array.isArray(initialData.content) && initialData.content.length));
  // Puck makes random ids while rendering, so it runs in the browser only (no server render to mismatch).
  const mounted = useSyncExternalStore(noop, () => true, () => false);

  const onChange = useCallback((d: Data) => {
    latest.current = d;
    setDirty(JSON.stringify(d) !== savedJson.current);
    setEmpty(!(Array.isArray(d.content) && d.content.length));
    setPublished(undefined);
  }, []);

  const save = useCallback(() => {
    if (!canEdit) return;
    const snapshot = latest.current;
    startSaving(async () => {
      const res = await savePageData(slug, id, snapshot);
      if (res.error) {
        setError(res.error);
        return;
      }
      setError(undefined);
      savedJson.current = JSON.stringify(snapshot);
      setSavedAt(res.savedAt);
      setDirty(JSON.stringify(latest.current) !== savedJson.current);
    });
  }, [canEdit, slug, id]);

  // Publishing saves the latest draft first, then asks for approval of that exact version.
  const publish = useCallback(() => {
    if (!canEdit) return;
    const snapshot = latest.current;
    startPublishing(async () => {
      if (JSON.stringify(snapshot) !== savedJson.current) {
        const saved = await savePageData(slug, id, snapshot);
        if (saved.error) {
          setError(saved.error);
          return;
        }
        savedJson.current = JSON.stringify(snapshot);
        setSavedAt(saved.savedAt);
        setDirty(false);
      }
      const fd = new FormData();
      fd.set("slug", slug);
      fd.set("id", id);
      const res = await requestPublish(undefined, fd);
      if (res?.error) {
        setError(res.error);
        return;
      }
      setError(undefined);
      setPublished(res?.ok ?? "Sent to Approvals.");
    });
  }, [canEdit, slug, id]);

  // ⌘S / Ctrl+S saves; leaving with unsaved changes asks first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [save, dirty]);

  const ctx = useMemo<SaveState>(
    () => ({ canEdit, dirty, saving, error, savedAt, save, publish, publishing, published, empty, live, backHref: `/app/${slug}/pages/${id}`, liveHref: live ? path : undefined }),
    [canEdit, dirty, saving, error, savedAt, save, publish, publishing, published, empty, slug, id, live, path],
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      {mounted ? (
        <SaveContext.Provider value={ctx}>
          <Puck
            config={pageConfig}
            data={initialData}
            onChange={onChange}
            metadata={metadata}
            overrides={overrides}
            headerTitle={title}
            headerPath={path}
            height="100dvh"
            permissions={canEdit ? undefined : { drag: false, duplicate: false, delete: false, edit: false, insert: false }}
            iframe={{ enabled: true, waitForStyles: true }}
            viewports={[
              { width: 375, height: "auto", label: "Phone", icon: "Smartphone" },
              { width: 768, height: "auto", label: "Tablet", icon: "Tablet" },
              { width: 1280, height: "auto", label: "Desktop", icon: "Monitor" },
            ]}
          />
          {empty && canEdit ? (
            <div className="pointer-events-none fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg border border-line bg-surface px-4 py-2.5 text-center text-[13px] text-fg-2 shadow-md">
              Your page is empty. Drag a block from the left onto the page to start, for example a Hero, then a Lead form.
            </div>
          ) : null}
        </SaveContext.Provider>
      ) : (
        <p className="m-auto text-[13px] text-fg-2">Opening the editor…</p>
      )}
    </div>
  );
}
