"use client";

// Notes on a person or a company: add one, and change or delete your own (an Owner or Admin can change or delete
// anyone's; row-level security checks it too). Each note shows who wrote it and when, and "edited" once changed.
// Deleting asks first, in a climbOS dialog. Used on the person page and on the company page's History tab.

import { useState, useTransition } from "react";
import { addNote, deleteNote, editNote } from "@/app/person-actions";
import { Button, buttonClass, textareaClass, toast, useConfirm } from "@/components/ui";
import { formatDateTime } from "@/lib/format";

export type NoteItem = { id: number; text: string; who: string | null; whoName: string; at: string; editedAt: string | null; canChange: boolean };

export function NotesPanel({
  slug,
  on,
  notes,
  canAdd,
  emptyText = "No notes yet.",
}: {
  slug: string;
  on: { contactId?: string; companyId?: string };
  notes: NoteItem[];
  canAdd: boolean;
  emptyText?: string;
}) {
  return (
    <div className="flex flex-col">
      {canAdd ? <AddNote slug={slug} on={on} /> : null}
      <ul>
        {notes.map((n) => (
          <NoteRow key={n.id} slug={slug} note={n} />
        ))}
        {!notes.length ? <li className="border-t border-line px-4 py-3 text-ui text-fg-2">{emptyText}</li> : null}
      </ul>
    </div>
  );
}

export function AddNote({ slug, on }: { slug: string; on: { contactId?: string; companyId?: string } }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await addNote(slug, on, text).catch(() => ({ error: "The note wasn't saved. Please try again." }));
      if ("error" in r) return setError(r.error);
      setError(null);
      setText("");
      toast("Note added", { tone: "success" });
    });
  return (
    <form
      className="flex flex-col gap-2 px-4 pb-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={`note-${on.contactId ?? on.companyId}`} className="sr-only">
        Add a note
      </label>
      <textarea
        id={`note-${on.contactId ?? on.companyId}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) {
            e.preventDefault();
            submit();
          }
        }}
        maxLength={2000}
        rows={2}
        placeholder="Add a note, e.g. Spoke to reception, back on Monday"
        className={textareaClass}
      />
      {error ? (
        <span role="alert" className="text-meta text-red">
          {error}
        </span>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="secondary" pending={pending} disabled={!text.trim()}>
          Add note
        </Button>
      </div>
    </form>
  );
}

export function NoteRow({ slug, note }: { slug: string; note: NoteItem }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const save = () =>
    start(async () => {
      const r = await editNote(slug, note.id, text).catch(() => ({ error: "Couldn't save the note. Try again." }));
      if ("error" in r) return setError(r.error);
      setError(null);
      setEditing(false);
    });
  const remove = async () => {
    const yes = await confirm({ title: "Delete this note?", body: "It's removed for everyone on the team. This can't be undone.", confirmLabel: "Delete note", destructive: true });
    if (!yes) return;
    start(async () => {
      const r = await deleteNote(slug, note.id).catch(() => ({ error: "Couldn't delete the note. Try again." }));
      if ("error" in r) toast(r.error, { tone: "error" });
      else toast("Note deleted", { tone: "success" });
    });
  };
  return (
    <li className="flex flex-col gap-1.5 border-t border-line px-4 py-2.5 text-ui">
      {editing ? (
        <>
          <label htmlFor={`note-edit-${note.id}`} className="sr-only">
            Note
          </label>
          <textarea id={`note-edit-${note.id}`} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={3} className={textareaClass} autoFocus />
          {error ? (
            <span role="alert" className="text-meta text-red">
              {error}
            </span>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={buttonClass("ghost", "sm")}
              onClick={() => {
                setText(note.text);
                setError(null);
                setEditing(false);
              }}
            >
              Cancel
            </button>
            <Button size="sm" variant="secondary" pending={pending} disabled={!text.trim() || text.trim() === note.text} onClick={save}>
              Save note
            </Button>
          </div>
        </>
      ) : (
        <>
          <span className="whitespace-pre-wrap break-words">{note.text}</span>
          <span className="flex flex-wrap items-center gap-x-2 text-meta text-fg-2">
            <span>
              {note.whoName}, {formatDateTime(note.at)}
              {note.editedAt ? " · edited" : ""}
            </span>
            {note.canChange ? (
              <span className="ml-auto flex gap-1">
                <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setEditing(true)} disabled={pending}>
                  Edit
                </button>
                <button type="button" className={buttonClass("ghost", "sm", "text-red")} onClick={() => void remove()} disabled={pending}>
                  Delete
                </button>
              </span>
            ) : null}
          </span>
        </>
      )}
    </li>
  );
}
