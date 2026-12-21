"use client";
// "From your customers" in Create visitors: paste what customers said or drop files of it, and Claude writes people like them.
// The notes are read once. A group keeps only one line on what its people were based on.
import { FileDrop, type DropFile } from "@/ui/file-drop";
import { Icon, Switch, TextArea } from "@/ui/kit";
import { NOTE_TYPES } from "@/lib/notes";

/** The most pasted text, as on the server. */
export const MOST_PASTED = 200_000;
/** How much text the server reads in all, as on the server: past it, files aren't read. */
const MOST_READ = 120_000;

export function CustomerNotes({ on, onTurn, text, onText, files, onAdd, onRemove, onRetry, disabled }: {
  on: boolean; onTurn: (on: boolean) => void; text: string; onText: (t: string) => void;
  files: DropFile[]; onAdd: (files: File[]) => void; onRemove: (key: string) => void; onRetry: (key: string) => void; disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col"><span className="font-medium">From your customers</span><span className="truncate text-meta text-fg-2">Reviews, survey answers, support emails or call notes.</span></span>
        <Switch label="From your customers" on={on} disabled={disabled} onChange={onTurn} />
      </div>
      {on && <>
        <TextArea label="Customer notes" rows={5} disabled={disabled} maxLength={MOST_PASTED} placeholder="Paste what customers said or wrote" value={text} onChange={onText} />
        <FileDrop label="Files of customer notes" files={files} accept={NOTE_TYPES} limits="Text, CSV or PDF, up to 25 MB each" onAdd={onAdd} onRemove={onRemove} onRetry={onRetry} disabled={disabled} />
        {files.length > 0 && text.trim().length >= MOST_READ && <span className="text-meta text-amber">With this much pasted text, the files won’t be read.</span>}
        <span className="text-meta text-fg-2">Emails, phone numbers and tracking links come out first. Claude is told not to copy names or quotes. The notes are deleted once the visitors are written.</span>
      </>}
    </div>
  );
}

/** What a group's people were written from, in one line. Nothing for a group without notes. */
export function BasedOn({ line }: { line?: string }) {
  if (!line) return null;
  return <p className="flex min-w-0 items-center gap-1.5 text-meta text-fg-2"><Icon name="file-lines" size={12} className="shrink-0 text-fg-3" /><span className="truncate">{line}</span></p>;
}
