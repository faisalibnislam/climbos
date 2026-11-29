"use client";

import "@puckeditor/core/puck.css";
import { Puck, type Data, type Overrides } from "@puckeditor/core";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { savePageData } from "@/app/page-actions";
import { buttonClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconX } from "@/components/icons";
import { pageConfig, type PageMetadata } from "@/components/landing/puck-config";

type SaveState = {
  canEdit: boolean;
  dirty: boolean;
  saving: boolean;
  error?: string;
  savedAt?: string;
  save: () => void;
  backHref: string;
  liveHref?: string;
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
      ) : s.canEdit ? (
        <span className="hidden text-xs text-fg-3 sm:inline" aria-live="polite">
          {s.dirty ? "Unsaved changes" : s.savedAt ? `Saved ${new Date(s.savedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "Draft"}
        </span>
      ) : (
        <span className="text-xs text-fg-3">View only</span>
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
        <button type="button" onClick={s.save} disabled={s.saving || !s.dirty} className={buttonClass("primary", "sm")} title="Save (⌘S)">
          <IconCheck /> {label}
        </button>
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
  // Puck makes random ids while rendering, so it runs in the browser only (no server render to mismatch).
  const mounted = useSyncExternalStore(noop, () => true, () => false);

  const onChange = useCallback((d: Data) => {
    latest.current = d;
    setDirty(JSON.stringify(d) !== savedJson.current);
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
    () => ({ canEdit, dirty, saving, error, savedAt, save, backHref: `/app/${slug}/pages/${id}`, liveHref: live ? path : undefined }),
    [canEdit, dirty, saving, error, savedAt, save, slug, id, live, path],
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
        </SaveContext.Provider>
      ) : (
        <p className="m-auto text-[13px] text-fg-3">Opening the editor…</p>
      )}
    </div>
  );
}
