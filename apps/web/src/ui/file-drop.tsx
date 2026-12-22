"use client";
// climbOS's own file picker: a drop area with a "Choose files" button, then one row per file with its progress and a remove button.
// The browser's file input stays hidden; only its open-file window is used.
import { useRef, useState } from "react";
import { cx, Icon, IconButton, Meter, Waiting } from "./kit";

export type DropFile = { key: string; name: string; mime: string; size: number; /** 0 to 1 while it uploads. */ progress: number; done: boolean; error?: string; /** A failed upload that can be tried again. */ retry?: boolean; /** Being read before it uploads. */ looking?: boolean; /** Shown in place of "Uploaded", such as a banner's size. */ note?: string };

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function FileDrop({ label, files, accept, limits, onAdd, onRemove, onRetry, disabled, one }: {
  label: string; files: DropFile[]; /** Types the open-file window offers. */ accept: string[]; /** One line under the button, such as "PDF or picture, up to 25 MB each". */ limits: string;
  onAdd: (files: File[]) => void; onRemove: (key: string) => void; onRetry?: (key: string) => void; disabled?: boolean; /** Takes a single file: another one replaces it. */ one?: boolean;
}) {
  // Dragging over the text inside fires enter and leave on each child, so the highlight follows a count, not the last event.
  const input = useRef<HTMLInputElement>(null), depth = useRef(0), [over, setOver] = useState(false);
  const take = (list: FileList | null) => { if (list?.length) onAdd([...list]); };
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={label}
        onDragEnter={(e) => { if (disabled) return; e.preventDefault(); depth.current++; setOver(true); }}
        onDragOver={(e) => { if (disabled) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
        onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); depth.current = 0; setOver(false); if (!disabled) take(e.dataTransfer.files); }}
        className={cx("flex flex-col items-center gap-2 rounded-card border border-dashed px-4 py-6 text-center transition-colors duration-150", over ? "border-leaf bg-lime-soft/40" : "border-line-3 bg-surface-2")}>
        <span className="grid size-10 place-items-center rounded-control bg-surface text-fg-3 shadow-xs"><Icon name="file-arrow-up" size={16} /></span>
        <p>{one ? "Drop a file here, or" : "Drop files here, or"}{" "}
          <button type="button" disabled={disabled} onClick={() => input.current?.click()} className="rounded-tiny font-medium text-sage hover:underline underline-offset-2 disabled:opacity-45">{one ? "Choose a file" : "Choose files"}</button>
        </p>
        <p className="text-meta text-fg-2">{limits}</p>
        <input ref={input} type="file" multiple={!one} accept={accept.join(",")} className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { take(e.currentTarget.files); e.currentTarget.value = ""; }} />
      </div>
      {files.length > 0 && <ul className="divide-y divide-line rounded-card border border-line-2 bg-surface" aria-label="Files">
        {files.map((f) => (
          <li key={f.key} className="flex items-center gap-3 px-3 py-2">
            <Icon name={f.mime.startsWith("image/") ? "image" : f.mime.startsWith("video/") ? "play" : "file-lines"} size={14} className="shrink-0 text-fg-3" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3"><span className="truncate">{f.name}</span><span className="shrink-0 text-meta tabular-nums text-fg-2">{size(f.size)}</span></div>
              {f.error ? <p className="text-meta text-red">{f.error}</p>
                : f.looking ? <Waiting now text={f.mime.startsWith("video/") ? "Reading the video’s length" : f.mime.startsWith("image/") ? "Reading the picture" : "Reading the file"} className="mt-1.5" />
                : !f.done ? <Meter value={Math.round(f.progress * 100)} label={`Uploading ${f.name}`} className="mt-1.5" />
                : <p className="text-meta text-fg-2">{f.note ?? "Uploaded"}</p>}
            </div>
            {f.retry && onRetry && <IconButton name="arrows-rotate" kind="ghost" title={`Try ${f.name} again`} className="!h-7 !w-7" onClick={() => onRetry(f.key)} />}
            <IconButton name="xmark" kind="ghost" title={`Remove ${f.name}`} className="!h-7 !w-7" onClick={() => onRemove(f.key)} />
          </li>
        ))}
      </ul>}
    </div>
  );
}
