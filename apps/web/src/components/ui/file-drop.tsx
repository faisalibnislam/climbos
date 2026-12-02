"use client";

import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { buttonClass } from "./styles";
import { IconFile, IconUpload, IconX } from "@/components/icons";
import { Tooltip } from "./tooltip";

/** "image/*,.csv" → a check for one file's type. */
export function acceptsFile(file: { name: string; type: string }, accept?: string) {
  if (!accept) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  return accept
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .some((a) => (a.startsWith(".") ? name.endsWith(a) : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : type === a));
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Checks files against `accept` and `maxSize`; returns the first problem in plain words, or null. */
export function checkFiles(files: File[], { accept, maxSize, typeHint }: { accept?: string; maxSize?: number; typeHint?: string }) {
  for (const f of files) {
    if (!acceptsFile(f, accept)) return `${f.name} isn't a ${typeHint ?? "supported"} file.`;
    if (maxSize && f.size > maxSize) return `${f.name} is ${formatBytes(f.size)}. The limit is ${formatBytes(maxSize)}.`;
  }
  return null;
}

/**
 * A drop zone with a button, around a real file input (so the file posts with
 * the form under `name`). Clicking opens the system file chooser, which
 * browsers don't let pages replace. Type and size problems show inline.
 *
 * In the Mac app a file is read where it is, by its path, which a browser file
 * input can't give: pass `onBrowse` (opens the Mac's own Open panel through the
 * engine) and `selected` (what was chosen), and the zone has no file input.
 */
export function FileDrop({
  name,
  accept,
  multiple,
  maxSize,
  required,
  disabled,
  label = "Drop a file here, or",
  buttonLabel = "Choose file",
  hint,
  typeHint,
  onFiles,
  compact = false,
  className = "",
  id,
  form,
  onBrowse,
  selected,
  onClear,
  error: outsideError,
  "aria-describedby": describedBy,
}: {
  name?: string;
  accept?: string;
  multiple?: boolean;
  /** Bytes. */
  maxSize?: number;
  required?: boolean;
  disabled?: boolean;
  label?: ReactNode;
  buttonLabel?: string;
  /** One line under the zone, e.g. "CSV up to 5 MB". */
  hint?: ReactNode;
  /** Used in the error: "notes.pdf isn't a CSV file." */
  typeHint?: string;
  /** Called with the accepted files (an empty list when cleared). */
  onFiles?: (files: File[]) => void;
  /** A single-row version for tight spaces. */
  compact?: boolean;
  className?: string;
  id?: string;
  form?: string;
  /** Choose the file some other way (the Mac's Open panel): the button calls this and there is no file input. */
  onBrowse?: () => void;
  /** With `onBrowse`: the file that was chosen, shown in the zone. */
  selected?: { name: string; bytes?: number | null } | null;
  /** With `onBrowse`: the remove button. */
  onClear?: () => void;
  /** A problem found outside (reading the chosen file), shown like the zone's own. */
  error?: string | null;
  "aria-describedby"?: string;
}) {
  const auto = useId();
  const inputId = id ?? `${auto}-file`;
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const accept_ = (list: File[]) => {
    const problem = checkFiles(list, { accept, maxSize, typeHint });
    if (problem) {
      setError(problem);
      setFiles([]);
      if (input.current) input.current.value = "";
      onFiles?.([]);
      return;
    }
    setError(null);
    setFiles(list);
    onFiles?.(list);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    const dropped = Array.from(e.dataTransfer.files).slice(0, multiple ? undefined : 1);
    if (!dropped.length) return;
    // Put the dropped files into the real input so they post with the form.
    if (input.current) {
      const dt = new DataTransfer();
      dropped.forEach((f) => dt.items.add(f));
      input.current.files = dt.files;
    }
    accept_(dropped);
  };

  const clear = () => {
    if (input.current) input.current.value = "";
    setFiles([]);
    setError(null);
    onFiles?.([]);
  };

  const errorId = `${inputId}-error`;
  const browse = !!onBrowse;
  const shown: { name: string; bytes: number | null }[] = browse
    ? selected
      ? [{ name: selected.name, bytes: selected.bytes ?? null }]
      : []
    : files.map((f) => ({ name: f.name, bytes: f.size }));
  const problem = error ?? outsideError ?? null;
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`} data-ui-control="">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled && !browse) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!browse) return onDrop(e);
          e.preventDefault();
          setOver(false);
        }}
        className={`relative flex min-w-0 items-center rounded-card border border-dashed text-ui transition-colors duration-100 ${
          compact ? "gap-2.5 px-3 py-2" : "flex-col justify-center gap-2 px-4 py-5 text-center"
        } ${over ? "border-leaf bg-lime-soft/50" : problem ? "border-red/60 bg-red-soft/30" : "border-line-3 bg-surface-2"} ${disabled ? "opacity-55" : ""}`}
      >
        {shown.length ? (
          <div className={`flex min-w-0 items-center gap-2 ${compact ? "flex-1" : "max-w-full"}`}>
            <IconFile className="shrink-0 text-fg-3" />
            <span className="min-w-0 truncate font-medium text-fg">{shown.length === 1 ? shown[0]!.name : `${shown.length} files`}</span>
            {shown.some((f) => f.bytes !== null) ? <span className="shrink-0 text-xs text-fg-2 tnum">{formatBytes(shown.reduce((s, f) => s + (f.bytes ?? 0), 0))}</span> : null}
            <Tooltip content="Remove file">
              <button type="button" onClick={browse ? onClear : clear} disabled={disabled} aria-label="Remove file" className="grid size-6 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg">
                <IconX className="size-3.5" />
              </button>
            </Tooltip>
          </div>
        ) : (
          <>
            {compact ? <IconUpload className="shrink-0 text-fg-3" /> : <IconUpload className="size-5 text-fg-3" />}
            <span className={`text-fg-2 ${compact ? "min-w-0 flex-1 truncate text-left" : ""}`}>{label}</span>
          </>
        )}
        {browse ? (
          <button type="button" onClick={onBrowse} disabled={disabled} className={`${buttonClass("secondary", "sm")} shrink-0`}>
            {shown.length ? "Replace" : buttonLabel}
          </button>
        ) : (
          <label htmlFor={inputId} className={`${buttonClass("secondary", "sm")} ${disabled ? "pointer-events-none" : "cursor-pointer"} ${files.length && !compact ? "hidden" : ""} shrink-0`}>
            {files.length ? "Replace" : buttonLabel}
          </label>
        )}
        {browse ? null : (
        <input
          ref={input}
          id={inputId}
          type="file"
          name={name}
          accept={accept}
          multiple={multiple}
          required={required}
          disabled={disabled}
          form={form}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error ? errorId : null, describedBy].filter(Boolean).join(" ") || undefined}
          onChange={(e) => accept_(Array.from(e.currentTarget.files ?? []))}
          className="sr-only"
        />
        )}
      </div>
      {problem ? (
        <p id={errorId} role="alert" className="text-xs text-red">
          {problem}
        </p>
      ) : hint ? (
        <p className="text-xs text-fg-2">{hint}</p>
      ) : null}
    </div>
  );
}
