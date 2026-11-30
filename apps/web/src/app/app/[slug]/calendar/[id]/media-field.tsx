"use client";

import { useEffect, useRef, useState } from "react";
import { RULES, type Network } from "@climbos/social";
import { Button, Field, FileDrop, inputClass, textareaClass } from "@/components/ui";
import { IconX } from "@/components/icons";
import { createClient } from "@/lib/supabase/client";
import {
  MAX_MEDIA,
  MAX_UPLOAD_BYTES,
  MEDIA_BUCKET,
  UPLOAD_TYPES,
  altLimit,
  altNotSent,
  isStorageRef,
  kindOf,
  storageRef,
  uploadPath,
  type MediaItem,
} from "@/lib/content-media";

type Probe = { width?: number; height?: number; durationSeconds?: number };

/** Reads a picture's size or a video's size and length in the browser. */
function probe(file: File, url: string): Promise<Probe> {
  return new Promise((resolve) => {
    const done = (p: Probe) => resolve(p);
    if (file.type.startsWith("video/")) {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => done({ width: v.videoWidth || undefined, height: v.videoHeight || undefined, durationSeconds: Number.isFinite(v.duration) ? v.duration : undefined });
      v.onerror = () => done({});
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
      img.onerror = () => done({});
      img.src = url;
    }
  });
}

const mb = (b: number) => `${(b / 1_000_000).toLocaleString("en", { maximumFractionDigits: 1 })} MB`;
const describe = (m: MediaItem) =>
  [m.kind === "video" ? "Video" : "Image", m.width && m.height ? `${m.width}×${m.height}` : null, m.durationSeconds ? `${Math.round(m.durationSeconds)} s` : null, m.bytes ? mb(m.bytes) : null]
    .filter(Boolean)
    .join(" · ");

/**
 * Images and videos for a post: upload files to the workspace's private
 * folder in Storage, or add https:// links, and write a description (alt
 * text) for each. The list goes to the save action as JSON.
 */
export function MediaField({
  workspaceId,
  items,
  onChange,
  previews,
  onPreview,
  channels,
  disabled,
}: {
  workspaceId: string;
  items: MediaItem[];
  /** Takes an updater, so changes made while a file uploads (alt text, removals, order) are kept. */
  onChange: (update: (items: MediaItem[]) => MediaItem[]) => void;
  previews: Record<string, string>;
  onPreview: (ref: string, url: string) => void;
  channels: Network[];
  disabled?: boolean;
}) {
  // Bumped after each upload so the drop zone empties again.
  const [dropKey, setDropKey] = useState(0);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const full = items.length >= MAX_MEDIA;
  // Local previews of files uploaded here, freed when the file is removed or the editor closes.
  const locals = useRef(new Map<string, string>());
  useEffect(() => {
    const map = locals.current;
    return () => {
      for (const url of map.values()) URL.revokeObjectURL(url);
      map.clear();
    };
  }, []);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setError(null);
    const room = MAX_MEDIA - items.length;
    const picked = files.slice(0, room);
    if (files.length > room) setError(`Only ${MAX_MEDIA} images or videos fit in one post.`);
    const supabase = createClient();
    for (const file of picked) {
      if (!(UPLOAD_TYPES as readonly string[]).includes(file.type)) {
        setError(`${file.name}: upload JPEG, PNG, GIF or WebP images, or MP4 or MOV videos.`);
        continue;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setError(`${file.name} is ${mb(file.size)}; files can be up to ${mb(MAX_UPLOAD_BYTES)}.`);
        continue;
      }
      setBusy(`Uploading ${file.name}…`);
      const local = URL.createObjectURL(file);
      const meta = await probe(file, local);
      const path = uploadPath(workspaceId, file.type, crypto.randomUUID());
      const { error: upError } = await supabase.storage.from(MEDIA_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (upError) {
        URL.revokeObjectURL(local);
        setError(`${file.name} didn't upload: ${upError.message}`);
        continue;
      }
      const ref = storageRef(path);
      locals.current.set(ref, local);
      onPreview(ref, local);
      const item: MediaItem = { ref, alt: "", kind: kindOf(file.type, file.name), mime: file.type, bytes: file.size, ...meta };
      // Added to whatever the list is now, not the list from when the upload started.
      onChange((prev) => (prev.length >= MAX_MEDIA ? prev : [...prev, item]));
    }
    setBusy(null);
    setDropKey((k) => k + 1);
  };

  const addLink = () => {
    const url = link.trim();
    if (!/^https:\/\/\S+$/i.test(url) || url.length > 2000) {
      setError("Links must start with https://.");
      return;
    }
    if (full) return;
    if (items.some((m) => m.ref === url)) {
      setError("That link is already in this post.");
      return;
    }
    setError(null);
    onChange((prev) => (prev.length >= MAX_MEDIA || prev.some((m) => m.ref === url) ? prev : [...prev, { ref: url, alt: "", kind: kindOf(undefined, url) }]));
    setLink("");
  };

  // By ref, so a row keeps its edits while another file finishes uploading.
  const update = (ref: string, patch: Partial<MediaItem>) => onChange((prev) => prev.map((m) => (m.ref === ref ? { ...m, ...patch } : m)));
  const remove = (ref: string) => {
    const local = locals.current.get(ref);
    if (local) {
      URL.revokeObjectURL(local);
      locals.current.delete(ref);
    }
    onChange((prev) => prev.filter((m) => m.ref !== ref));
  };
  const move = (ref: string, by: number) =>
    onChange((prev) => {
      const i = prev.findIndex((m) => m.ref === ref);
      const j = i + by;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui font-medium text-fg">Images and videos</span>
        <span className="tnum text-meta text-fg-2">{items.length} / {MAX_MEDIA}</span>
      </div>

      {items.map((m, i) => {
        const preview = previews[m.ref] ?? (isStorageRef(m.ref) ? undefined : m.ref);
        const limit = altLimit(channels, m.kind);
        const skipped = altNotSent(channels, m.kind);
        const over = limit && m.alt.length > limit.limit;
        return (
          <div key={m.ref} className="flex flex-col gap-2 rounded-control border border-line-2 p-2">
            <div className="flex items-start gap-2">
              <div className="size-16 shrink-0 overflow-hidden rounded-chip bg-surface-2">
                {preview ? (
                  m.kind === "video" ? (
                    <video src={preview} muted playsInline preload="metadata" className="size-full object-cover" aria-label={m.alt || "Video"} />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- signed and local links, not optimisable
                    <img src={preview} alt={m.alt} className="size-full object-cover" />
                  )
                ) : null}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="truncate text-meta text-fg-2">{isStorageRef(m.ref) ? "Uploaded file" : m.ref}</p>
                <p className="text-meta text-fg-2">{describe(m)}</p>
              </div>
              <div className="flex shrink-0 gap-0.5">
                <Button type="button" variant="ghost" size="sm" disabled={disabled || i === 0} onClick={() => move(m.ref, -1)} aria-label="Move up">↑</Button>
                <Button type="button" variant="ghost" size="sm" disabled={disabled || i === items.length - 1} onClick={() => move(m.ref, 1)} aria-label="Move down">↓</Button>
                <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => remove(m.ref)} aria-label="Remove">
                  <IconX className="size-3" />
                </Button>
              </div>
            </div>
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between text-meta text-fg-2">
                Description (alt text)
                {limit ? (
                  <span className={`tnum ${over ? "font-medium text-red" : "text-fg-2"}`}>
                    {m.alt.length.toLocaleString("en")} / {limit.limit.toLocaleString("en")} ({RULES[limit.network].label})
                  </span>
                ) : null}
              </span>
              <textarea
                value={m.alt}
                onChange={(e) => update(m.ref, { alt: e.target.value })}
                rows={2}
                maxLength={5000}
                placeholder={m.kind === "video" ? "What happens in the video" : "What the image shows, for people who can't see it"}
                className={textareaClass}
              />
            </label>
            {skipped.length ? (
              <p className="text-meta text-fg-2">{skipped.map((c) => RULES[c].label).join(", ")} {skipped.length === 1 ? "doesn't" : "don't"} take descriptions for videos.</p>
            ) : null}
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <FileDrop
          key={dropKey}
          compact
          multiple
          accept={UPLOAD_TYPES.join(",")}
          typeHint="JPEG, PNG, GIF, WebP, MP4 or MOV"
          label="Drop images or videos here, or"
          buttonLabel="Upload images or videos"
          disabled={disabled || full || busy !== null}
          onFiles={(files) => void upload(files)}
          className="min-w-0 flex-1"
        />
        {busy ? <span role="status" className="text-meta text-fg-2">{busy}</span> : null}
      </div>
      <Field label="Or add a link" hint="An https:// link to an image or video.">
        <div className="flex gap-2">
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addLink();
              }
            }}
            placeholder="https://"
            disabled={disabled || full}
            className={inputClass}
          />
          <Button type="button" variant="ghost" size="sm" disabled={disabled || full || !link.trim()} onClick={addLink}>Add</Button>
        </div>
      </Field>
      {error ? <p role="alert" className="text-meta text-red">{error}</p> : null}
    </div>
  );
}
