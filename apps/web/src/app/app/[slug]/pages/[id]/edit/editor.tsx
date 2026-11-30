"use client";

// Puck's styles without its external font request (the app already loads Inter), then the climbOS theme.
import "@puckeditor/core/no-external.css";
import "./puck-theme.css";
import { createUsePuck, Puck, type Data, type Overrides } from "@puckeditor/core";
import Link from "next/link";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal } from "react-dom";
import { requestPublish, savePageData } from "@/app/page-actions";
import { Tooltip, buttonClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconLayout, IconPlus, IconX } from "@/components/icons";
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
const usePuck = createUsePuck();

/** The empty canvas: a centred empty state whose one action adds a hero block to the page. */
function EmptyCanvas() {
  const s = use(SaveContext);
  const dispatch = usePuck((p) => p.dispatch);
  if (!s?.empty || !s.canEdit || typeof document === "undefined") return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[60] grid place-items-center p-4">
      <div className="enter-rise pointer-events-auto flex max-w-sm flex-col items-center gap-2 rounded-panel border border-line bg-surface px-6 py-8 text-center shadow-md">
        <div className="mb-1 grid size-10 place-items-center rounded-control border border-line bg-surface-2 text-fg-3">
          <IconLayout />
        </div>
        <h2 className="text-title">Your page is empty</h2>
        <p className="text-body text-fg-2">Start with a hero, then add a lead form. You can also drag any block from the left.</p>
        <button
          type="button"
          onClick={() => dispatch({ type: "insert", componentType: "Hero", destinationIndex: 0, destinationZone: "root:default-zone" })}
          className={buttonClass("primary", "md", "mt-2")}
        >
          <IconPlus /> Add a hero
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Replaces Puck's Publish button: saving keeps a draft; publishing goes through Approvals on the page screen. */
function HeaderActions() {
  const s = use(SaveContext);
  if (!s) return null;
  const label = s.saving ? "Saving…" : s.dirty ? "Save draft" : "Saved";
  return (
    <div className="flex items-center gap-2 font-sans">
      {s.error ? (
        <span role="alert" className="max-w-56 truncate text-meta text-red">{s.error}</span>
      ) : s.published ? (
        <Tooltip content={s.published}>
          <span role="status" className="max-w-64 truncate text-meta text-sage">Sent to Approvals</span>
        </Tooltip>
      ) : s.canEdit ? (
        <span className="hidden text-meta text-fg-2 sm:inline" aria-live="polite">
          {s.dirty ? "Unsaved changes" : s.savedAt ? `Saved ${new Date(s.savedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "Draft"}
        </span>
      ) : (
        <span className="text-meta text-fg-2">View only</span>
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
      <EmptyCanvas />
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
        </SaveContext.Provider>
      ) : (
        <p className="m-auto text-ui text-fg-2">Opening the editor…</p>
      )}
    </div>
  );
}
