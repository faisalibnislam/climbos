"use client";

// The Unibox's writing tools: files (attach, view, save), a new email from a connected mailbox (Members save drafts,
// Owners and Admins send), forwarding one message, and a deal from a conversation. Every send goes through the
// database's Owner/Admin rule (20261226501000_unibox_basics.sql); nothing here sends by itself.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
  addAttachment,
  attachmentFile,
  createDealFromThread,
  discardNewDraft,
  forwardMessage,
  removeAttachment,
  saveNewDraft,
  sendNewEmail,
} from "@/app/outreach-inbox-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { IconFile, IconX } from "@/components/icons";
import { ProgressBar } from "@/components/progress";
import { Button, Checkbox, Field, Select, Tooltip, inputClass, textareaClass, toast, useConfirm } from "@/components/ui";
import { FileDrop, formatBytes } from "@/components/ui/file-drop";
import { useSlow } from "@/lib/use-slow";
import { TemplateMenu, fillMergeFields, insertAtCaret } from "@/components/outreach/template-menu";
import { Sheet } from "../mailboxes/sheet";
import type { Attachment } from "./unibox";

export type SendMailbox = { id: string; address: string; status: string; capabilities?: string[] };

/** Files up to 10 MB each, ten to an email (add_outreach_attachment and outreach_bind_attachments say the same). */
export const FILE_MAX = 10_000_000;
export const FILES_MAX = 10;

/** True once `on` has stayed true for `ms` (a wait worth a progress bar). */
export function useAfter(on: boolean, ms = 500): boolean {
  return useSlow(on, ms) && on;
}

/** A file's bytes as base64 (no data: prefix). */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Couldn't read that file."));
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.readAsDataURL(file);
  });
}

/** The first problem with a set of files, or null. */
export function filesProblem(files: { name: string; size: number }[], already: number): string | null {
  if (already + files.length > FILES_MAX) return `Attach up to ${FILES_MAX} files to one email.`;
  const big = files.find((f) => f.size > FILE_MAX);
  if (big) return `Attach files up to 10 MB. ${big.name} is larger.`;
  const empty = files.find((f) => f.size === 0);
  if (empty) return `${empty.name} is empty.`;
  return null;
}

const sendable = (m: SendMailbox) => m.status !== "error" && (m.capabilities ?? ["send"]).includes("send");

// ---------------------------------------------------------------- files

/**
 * The files on an email being written: Attach, the list with Remove, a bar while uploading. `ensureThread` (a draft's
 * conversation) is called before the first upload when given, so a draft's files stay with it for the whole team.
 */
export function FilePicker({
  slug,
  thread,
  ensureThread,
  files,
  onFiles,
  disabled = false,
}: {
  slug: string;
  thread: string | null;
  ensureThread?: () => Promise<string | null>;
  files: Attachment[];
  onFiles: (next: Attachment[] | ((prev: Attachment[]) => Attachment[])) => void;
  disabled?: boolean;
}) {
  // A fresh drop zone after each pick, so it never shows files that are already attached.
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const slow = useAfter(busy !== null);
  const id = useId();

  const add = async (list: File[]) => {
    setProblem(null);
    const p = filesProblem(list, files.length);
    if (p) return setProblem(p);
    const target = thread ?? (ensureThread ? await ensureThread() : null);
    if (ensureThread && !target) return;
    for (const f of list) {
      setBusy(`Attaching ${f.name} (${formatBytes(f.size)})`);
      try {
        const r = await addAttachment(slug, target, f.name, f.type || "application/octet-stream", await fileToBase64(f));
        if ("error" in r) {
          setProblem(r.error);
          break;
        }
        onFiles((prev) => [...prev, { id: r.id!, file_name: f.name, mime: f.type || "application/octet-stream", bytes: f.size }]);
      } catch {
        setProblem(`Couldn't read ${f.name}. Try again.`);
        break;
      }
    }
    setBusy(null);
  };

  return (
    <div className="flex flex-col gap-1.5">
      {files.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
          {files.map((f) => (
            <li key={f.id} className="inline-flex max-w-full items-center gap-1.5 rounded-control border border-line bg-surface px-2 py-1 text-xs">
              <IconFile className="size-3 shrink-0 text-fg-3" />
              <span className="min-w-0 truncate">{f.file_name}</span>
              <span className="shrink-0 text-fg-3">{formatBytes(f.bytes)}</span>
              <Tooltip content="Remove">
                <button
                  type="button"
                  aria-label={`Remove ${f.file_name}`}
                  disabled={disabled}
                  className="-mr-1 grid size-5 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"
                  onClick={async () => {
                    const r = await removeAttachment(slug, f.id);
                    if ("error" in r) toast(r.error, { tone: "error" });
                    else onFiles((prev) => prev.filter((x) => x.id !== f.id));
                  }}
                >
                  <IconX className="size-3" />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : null}
      {slow && busy ? <ProgressBar label={busy} /> : null}
      {busy && slow ? <p className="text-xs text-fg-2">{busy}. Large files take a few seconds.</p> : null}
      {problem ? <p className="text-xs text-red">{problem}</p> : null}
      <FileDrop
        key={round}
        id={id}
        compact
        multiple
        label="Drop files here, or"
        buttonLabel="Attach files"
        hint={files.length ? undefined : "Up to 10 files, 10 MB each."}
        disabled={disabled || busy !== null || files.length >= FILES_MAX}
        onFiles={(list) => {
          if (!list.length) return;
          setRound((r) => r + 1);
          void add(list);
        }}
      />
    </div>
  );
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function b64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** A received or sent file: opens a preview (pictures, PDFs and text) with Save. */
export function FileChip({ slug, file }: { slug: string; file: Attachment }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex max-w-full items-center gap-1.5 rounded-control border border-line bg-surface px-2 py-1 text-left text-xs hover:bg-hover"
      >
        <IconFile className="size-3 shrink-0 text-fg-3" />
        <span className="min-w-0 truncate">{file.file_name}</span>
        <span className="shrink-0 text-fg-3">{formatBytes(file.bytes)}</span>
      </button>
      {open ? <FilePreview slug={slug} file={file} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}

function FilePreview({ slug, file, open, onOpenChange }: { slug: string; file: Attachment; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [state, setState] = useState<{ url: string; blob: Blob; text: string | null } | { error: string } | null>(null);
  const slow = useAfter(state === null);
  useEffect(() => {
    let url: string | null = null;
    let live = true;
    void attachmentFile(slug, file.id).then(async (r) => {
      if (!live) return;
      if ("error" in r) return setState({ error: r.error });
      const blob = b64ToBlob(r.data, r.mime);
      url = URL.createObjectURL(blob);
      const text = r.mime.startsWith("text/") && blob.size <= 500_000 ? await blob.text() : null;
      if (live) setState({ url, blob, text });
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [slug, file.id]);
  const ready = state && "url" in state ? state : null;
  const kind = file.mime.startsWith("image/") ? "image" : file.mime === "application/pdf" ? "pdf" : ready?.text !== null && ready?.text !== undefined ? "text" : "other";
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={file.file_name}
      description={`${formatBytes(file.bytes)} · ${file.mime}`}
      width="w-[720px]"
      footer={
        <Button disabled={!ready} onClick={() => ready && download(file.file_name, ready.blob)}>
          Save to your Mac
        </Button>
      }
    >
      {state === null ? (
        slow ? (
          <div className="flex flex-col gap-1.5">
            <ProgressBar label={`Opening ${file.file_name}`} />
            <p className="text-xs text-fg-2">Opening {file.file_name}. Large files take a few seconds.</p>
          </div>
        ) : null
      ) : "error" in state ? (
        <p className="text-ui text-red">{state.error}</p>
      ) : kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local blob, not an optimisable image
        <img src={state.url} alt={file.file_name} className="max-w-full rounded-control border border-line" />
      ) : kind === "pdf" ? (
        <iframe src={state.url} title={file.file_name} className="h-[70vh] w-full rounded-control border border-line" />
      ) : kind === "text" ? (
        <pre className="whitespace-pre-wrap rounded-control bg-surface-2 p-3 text-xs [overflow-wrap:anywhere]">{state.text}</pre>
      ) : (
        <p className="text-ui text-fg-2">climbOS can&apos;t show this kind of file. Save it to open it on your Mac.</p>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- new email

export type DraftEmail = { thread: string; mailbox: string; to: string; subject: string; body: string; files: Attachment[] };

/**
 * Writing a new email. It saves itself as a draft conversation once something is typed (Drafts in the Unibox); an
 * Owner or Admin sends it, a Member leaves it for them.
 */
export function ComposeForm({
  slug,
  mailboxes,
  canSend,
  draft,
  defaultTo = "",
  onDone,
}: {
  slug: string;
  mailboxes: SendMailbox[];
  canSend: boolean;
  draft?: DraftEmail | null;
  defaultTo?: string;
  onDone: (thread: string | null) => void;
}) {
  const ask = useConfirm();
  const usable = mailboxes.filter(sendable);
  const [mailbox, setMailbox] = useState(draft?.mailbox ?? usable[0]?.id ?? "");
  const [to, setTo] = useState(draft?.to ?? defaultTo);
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  const bodyBox = useRef<HTMLTextAreaElement>(null);
  const [files, setFiles] = useState<Attachment[]>(draft?.files ?? []);
  const thread = useRef<string | null>(draft?.thread ?? null);
  // The same id for rendering (the ref is for the save callbacks, which can run before a re-render).
  const [threadId, setThreadId] = useState<string | null>(draft?.thread ?? null);
  // One key per email: a double click (or a retry after a timeout) sends one email.
  const [key] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const sending = useAfter(pending);
  const ids = { to: useId(), subject: useId(), body: useId() };
  const value = () => ({ mailbox, to, subject, body });
  const save = async (v: { mailbox: string; to: string; subject: string; body: string }) => {
    if (!v.mailbox) return { error: "Pick a mailbox" };
    const r = await saveNewDraft(slug, { thread: thread.current, ...v });
    if ("error" in r) return { error: r.error };
    thread.current = r.id ?? thread.current;
    setThreadId(thread.current);
    return { ok: true as const };
  };
  const auto = useAutosave<{ mailbox: string; to: string; subject: string; body: string }>({ initial: value(), delay: 1000, save });
  const change = (next: Partial<{ mailbox: string; to: string; subject: string; body: string }>) => {
    const v = { ...value(), ...next };
    if (next.mailbox !== undefined) setMailbox(next.mailbox);
    if (next.to !== undefined) setTo(next.to);
    if (next.subject !== undefined) setSubject(next.subject);
    if (next.body !== undefined) setBody(next.body);
    auto.change(v);
  };
  const ensureThread = async () => {
    if (thread.current) return thread.current;
    const r = await save(value());
    if ("error" in r) {
      toast(r.error === "Pick a mailbox" ? "Pick a mailbox to send from first." : r.error, { tone: "error" });
      return null;
    }
    return thread.current;
  };

  if (!usable.length && !draft) {
    return <p className="text-ui text-fg-2">Connect a mailbox that can send first. Outreach › Mailboxes.</p>;
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSend) return;
        start(async () => {
          const r = await sendNewEmail(slug, { thread: thread.current, mailbox, to, subject, body, requestKey: key, attachments: files.map((f) => f.id) });
          if ("error" in r) toast(r.error, { tone: "error" });
          else {
            toast("Email sent. It goes out from your mailbox in a minute.", { tone: "success" });
            onDone(r.id ?? null);
          }
        });
      }}
    >
      <Field label="From">
        <Select
          aria-label="From"
          value={mailbox}
          onValueChange={(v) => change({ mailbox: v })}
          options={(draft ? mailboxes : usable).map((m) => ({ value: m.id, label: m.address }))}
          className="w-full"
        />
      </Field>
      <Field label="To">
        <input id={ids.to} value={to} onChange={(e) => change({ to: e.target.value })} type="email" maxLength={320} placeholder="name@company.com" className={inputClass} autoComplete="off" />
      </Field>
      <Field label="Subject">
        <input id={ids.subject} value={subject} onChange={(e) => change({ subject: e.target.value })} maxLength={400} className={inputClass} />
      </Field>
      <div className="-mb-2 flex justify-end">
        <TemplateMenu
          slug={slug}
          canEdit
          current={() => ({ subject: subject || null, body })}
          onInsert={(tpl) => {
            const text = fillMergeFields(tpl.body, {});
            if (tpl.kind === "email") change({ body: text, ...(tpl.subject?.trim() ? { subject: fillMergeFields(tpl.subject, {}) } : {}) });
            else change({ body: insertAtCaret(bodyBox.current, body, text) });
          }}
        />
      </div>
      <Field label="Email">
        <textarea ref={bodyBox} id={ids.body} value={body} onChange={(e) => change({ body: e.target.value })} rows={10} maxLength={10_000} className={`${textareaClass} resize-y`} />
      </Field>
      <FilePicker slug={slug} thread={threadId} ensureThread={ensureThread} files={files} onFiles={setFiles} />
      {sending ? <ProgressBar label="Sending" /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <div className="flex items-center gap-2">
          <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={async () => {
              if (!thread.current) return onDone(null);
              const ok = await ask({ title: "Delete this draft?", body: "The email and its files go. Nothing was sent.", confirmLabel: "Delete draft", destructive: true });
              if (!ok) return;
              const r = await discardNewDraft(slug, thread.current);
              if ("error" in r) toast(r.error, { tone: "error" });
              else {
                toast("Draft deleted", { tone: "success" });
                onDone(null);
              }
            }}
          >
            Delete draft
          </Button>
        </div>
        {canSend ? (
          <Button type="submit" disabled={pending || !mailbox || !to.trim() || !subject.trim() || !body.trim()}>
            {pending ? "Sending…" : "Send email"}
          </Button>
        ) : (
          <p className="text-xs text-fg-2">Saved in Drafts. An Owner or Admin sends it.</p>
        )}
      </div>
    </form>
  );
}

/** "New email": the form in a side sheet. Opens the new conversation once sent (or the draft when a Member closes it). */
export function ComposeSheet({
  slug,
  mailboxes,
  canSend,
  open,
  onOpenChange,
  openThread,
}: {
  slug: string;
  mailboxes: SendMailbox[];
  canSend: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  openThread: (id: string) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="New email" description={canSend ? "Sent from your own mailbox. Your signature is added." : "Saved as a draft for an Owner or Admin to send."} width="w-[560px]">
      {open ? (
        <ComposeForm
          slug={slug}
          mailboxes={mailboxes}
          canSend={canSend}
          onDone={(thread) => {
            onOpenChange(false);
            if (thread) openThread(thread);
          }}
        />
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------- forward

export function ForwardSheet({
  slug,
  message,
  open,
  onOpenChange,
  openThread,
}: {
  slug: string;
  message: { id: string; subject: string | null; from: string; files: Attachment[] };
  open: boolean;
  onOpenChange: (o: boolean) => void;
  openThread: (id: string) => void;
}) {
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [keep, setKeep] = useState(true);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [key] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const sending = useAfter(pending);
  const noteId = useId();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Forward" description={`${message.subject || "No subject"}, from ${message.from}`} width="w-[520px]">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await forwardMessage(slug, message.id, { to, note, requestKey: key, keepFiles: keep, attachments: files.map((f) => f.id) });
            if ("error" in r) toast(r.error, { tone: "error" });
            else {
              toast("Forwarded. It goes out from the same mailbox in a minute.", { tone: "success" });
              onOpenChange(false);
              if (r.id) openThread(r.id);
            }
          });
        }}
      >
        <Field label="To">
          <input value={to} onChange={(e) => setTo(e.target.value)} type="email" maxLength={320} placeholder="name@company.com" className={inputClass} autoComplete="off" autoFocus />
        </Field>
        <Field label="Note (optional)">
          <textarea id={noteId} value={note} onChange={(e) => setNote(e.target.value)} rows={4} maxLength={5_000} className={`${textareaClass} resize-y`} />
        </Field>
        {message.files.length ? <Checkbox checked={keep} onCheckedChange={setKeep} label={`Include ${message.files.length === 1 ? "its file" : `its ${message.files.length} files`}`} /> : null}
        <FilePicker slug={slug} thread={null} files={files} onFiles={setFiles} />
        {sending ? <ProgressBar label="Forwarding" /> : null}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !to.trim()}>
            {pending ? "Forwarding…" : "Forward"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- deal

export function CreateDealSheet({
  slug,
  thread,
  defaultTitle,
  symbol,
  person,
  company,
  open,
  onOpenChange,
}: {
  slug: string;
  thread: string;
  defaultTitle: string;
  symbol: string;
  person: string | null;
  company: string | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(defaultTitle);
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Create deal" description="It starts in Lead on the pipeline." width="w-[440px]">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await createDealFromThread(slug, thread, title, value);
            if ("error" in r) toast(r.error, { tone: "error" });
            else {
              onOpenChange(false);
              const href = `/app/${slug}/leads/pipeline/${r.id}`;
              toast(
                <span className="flex items-center gap-2">
                  Deal added
                  <Link href={href} className="font-medium underline underline-offset-2">
                    Open
                  </Link>
                </span>,
                { tone: "success" },
              );
              router.refresh();
            }
          });
        }}
      >
        <Field label="Deal name">
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} className={inputClass} autoFocus />
        </Field>
        <Field label={`Value (${symbol})`}>
          <input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" placeholder="0" className={inputClass} />
        </Field>
        <p className="text-xs text-fg-2">
          {person || company ? `Linked to ${[person, company].filter(Boolean).join(" at ")}.` : "No person in Leads has this address yet, so the deal has no person or company."}
        </p>
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !title.trim()}>
            {pending ? "Adding…" : "Create deal"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
