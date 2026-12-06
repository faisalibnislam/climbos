"use client";

import { RecordMarks } from "@/components/leads/lead-marks";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { saveDraft, sendReply, setThreadLabel, updateThread } from "@/app/outreach-inbox-actions";
import { setLeadStatus } from "@/app/lead-marks-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { IconChevronDown, IconChevronLeft, IconSpark } from "@/components/icons";
import { Button, DateTimePicker, DropdownMenu, MenuItem, MenuSeparator, Pill, Tooltip, textareaClass, toast } from "@/components/ui";
import { TaskDialog } from "@/components/leads/tasks";
import { TemplateMenu, fillMergeFields, insertAtCaret } from "@/components/outreach/template-menu";
import { CreateDealSheet, FileChip, FilePicker, ForwardSheet } from "./compose";
import { when, type Attachment, type LabelOption, type Message, type Thread } from "./unibox";

const at9 = (d: Date) => {
  const x = new Date(d);
  x.setHours(9, 0, 0, 0);
  return x;
};
const presets = () => {
  const now = new Date();
  const later = new Date(now.getTime() + 3 * 3_600_000);
  const tomorrow = at9(new Date(now.getTime() + 86_400_000));
  const monday = at9(new Date(now.getTime() + ((8 - now.getDay()) % 7 || 7) * 86_400_000));
  return [
    { label: "Later today", at: later },
    { label: "Tomorrow morning", at: tomorrow },
    { label: "Next week", at: monday },
  ];
};
const localInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function Conversation({
  slug,
  canEdit,
  canSend,
  thread: t,
  messages,
  labels,
  campaign,
  mailbox,
  backHref,
  draftFiles,
  currencySymbol,
  openThread,
  members,
  me,
}: {
  slug: string;
  canEdit: boolean;
  canSend: boolean;
  thread: Thread;
  messages: Message[];
  labels: LabelOption[];
  campaign: string | null;
  mailbox: { id: string; address: string; status: string } | null;
  backHref: string;
  draftFiles: Attachment[];
  currencySymbol: string;
  openThread: (id: string) => void;
  members: { id: string; name: string }[];
  me: string | null;
}) {
  const router = useRouter();
  const [dealOpen, setDealOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const person = t.contact?.full_name ?? t.counterpart_name ?? null;
  const company = t.contact?.company ?? null;
  const [pending, start] = useTransition();
  const [picking, setPicking] = useState<null | "snoozed_until" | "remind_at">(null);
  const [pickValue, setPickValue] = useState(() => localInput(presets()[1]!.at));
  const label = labels.find((l) => l.key === t.label) ?? null;
  const optedOut = t.label === "unsubscribe";
  const name = t.counterpart_name || t.counterpart || "Unknown sender";

  const act = (patch: Parameters<typeof updateThread>[2], done: string, then?: () => void) =>
    start(async () => {
      const r = await updateThread(slug, t.id, patch);
      if ("error" in r) toast(r.error, { tone: "error" });
      else {
        toast(done, { tone: "success" });
        then?.();
      }
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-start gap-2">
          <Tooltip content="Back to conversations">
            <Link href={backHref} scroll={false} aria-label="Back to conversations" className="-ml-1 grid size-8 shrink-0 place-items-center rounded-control text-fg-2 hover:bg-hover lg:hidden">
              <IconChevronLeft className="size-4" />
            </Link>
          </Tooltip>
          <div className="min-w-0">
            <h2 className="truncate text-title font-semibold">
              {t.contact ? (
                <Link href={`/app/${slug}/leads/contacts/${t.contact.id}`} className="hover:underline">
                  {name}
                </Link>
              ) : (
                name
              )}
            </h2>
            <p className="truncate text-xs text-fg-2">
              {t.counterpart}
              {company?.name ? (
                <>
                  {", "}
                  <Link href={`/app/${slug}/leads/companies/${company.id}`} className="hover:text-fg hover:underline">
                    {company.name}
                  </Link>
                </>
              ) : null}
              {campaign ? `. ${campaign}` : ""}
              {mailbox ? `. ${t.started_here ? "From" : "To"} ${mailbox.address}` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Assign it to someone on the team (they're told in their bell). */}
          <RecordMarks ctx={{ slug, me, members, tags: [] }} kind="thread" id={t.id} name={`the conversation with ${name}`} owner={t.assignee ?? null} canEdit={canEdit} />
          <DropdownMenu
            align="end"
            trigger={
              <button type="button" disabled={!canEdit} className="inline-flex h-7 items-center gap-1 rounded-chip px-1 hover:bg-hover disabled:pointer-events-none" aria-label="Change label">
                {label ? <Pill tone={label.tone}>{label.name}</Pill> : <span className="px-1 text-xs text-fg-2">Add a label</span>}
                <IconChevronDown className="size-3.5 text-fg-3" />
              </button>
            }
          >
            {labels.map((l, i) => (
              <MenuItem key={l.key} shortcut={i < 8 && !l.custom ? String(i + 1) : undefined} onClick={() => start(async () => {
                const r = await setThreadLabel(slug, t.id, l.key);
                toast("error" in r ? r.error : `Labelled ${l.name}`, { tone: "error" in r ? "error" : "success" });
              })}>
                {l.name}
              </MenuItem>
            ))}
            {t.label ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => start(async () => void (await setThreadLabel(slug, t.id, null)))}>Clear the label</MenuItem>
              </>
            ) : null}
          </DropdownMenu>
          {label && t.label_source && t.label_source !== "person" ? (
            <Tooltip content="Set by climbOS. Pick another label to change it.">
              <span className="inline-flex items-center gap-1 text-xs text-fg-2">
                <IconSpark width={12} height={12} /> Set by climbOS
              </span>
            </Tooltip>
          ) : label && t.label_source === "person" ? (
            <Tooltip content="Set by your team. climbOS never changes it, except when they ask to be removed.">
              <span className="text-xs text-fg-2">Set by your team</span>
            </Tooltip>
          ) : null}
          {canEdit ? (
            <Button variant="secondary" size="sm" onClick={() => setDealOpen(true)}>
              Create deal
            </Button>
          ) : null}
          {canEdit ? (
            <DropdownMenu align="end" trigger={<Button variant="ghost" size="sm" disabled={pending}>More</Button>}>
              {presets().map((p) => (
                <MenuItem key={`s${p.label}`} onClick={() => act({ snoozed_until: p.at.toISOString() }, `Snoozed until ${when(p.at.toISOString())}`, () => router.push(backHref, { scroll: false }))}>
                  Snooze: {p.label.toLowerCase()}
                </MenuItem>
              ))}
              <MenuItem onClick={() => setPicking("snoozed_until")}>Snooze until…</MenuItem>
              <MenuSeparator />
              {presets().map((p) => (
                <MenuItem key={`r${p.label}`} onClick={() => act({ remind_at: p.at.toISOString() }, `We'll remind you ${p.label.toLowerCase()}`)}>
                  Remind me {p.label.toLowerCase()}
                </MenuItem>
              ))}
              <MenuItem onClick={() => setPicking("remind_at")}>Remind me at…</MenuItem>
              {t.remind_at ? <MenuItem onClick={() => act({ remind_at: null }, "Reminder cleared")}>Clear the reminder</MenuItem> : null}
              <MenuSeparator />
              <MenuItem onClick={() => setTaskOpen(true)}>New task</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => act({ unread: true }, "Marked unread")}>Mark unread</MenuItem>
              {t.archived_at ? (
                <MenuItem onClick={() => act({ archived: false }, "Moved back to the Unibox")}>Unarchive</MenuItem>
              ) : (
                <MenuItem shortcut="E" onClick={() => act({ archived: true }, "Archived", () => router.push(backHref, { scroll: false }))}>
                  Archive
                </MenuItem>
              )}
            </DropdownMenu>
          ) : null}
        </div>
        {picking ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <DateTimePicker aria-label={picking === "snoozed_until" ? "Snooze until" : "Remind me at"} value={pickValue} onValueChange={setPickValue} min={localInput(new Date())} className="min-w-64" />
            <Button
              size="sm"
              disabled={pending || !pickValue}
              onClick={() => {
                const d = new Date(pickValue);
                const key = picking;
                setPicking(null);
                act(key === "snoozed_until" ? { snoozed_until: d.toISOString() } : { remind_at: d.toISOString() }, key === "snoozed_until" ? `Snoozed until ${when(d.toISOString())}` : `We'll remind you ${when(d.toISOString())}`, key === "snoozed_until" ? () => router.push(backHref, { scroll: false }) : undefined);
              }}
            >
              {picking === "snoozed_until" ? "Snooze" : "Set reminder"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicking(null)}>
              Cancel
            </Button>
          </div>
        ) : null}
      </header>

      {optedOut ? <p className="mx-4 mt-3 rounded-card bg-surface-2 px-3 py-2 text-ui text-fg-2 sm:mx-5">They asked to stop. climbOS stopped all email to them and won&apos;t contact them again.</p> : null}
      <LabelNote slug={slug} label={t.label} contactId={t.contact?.id ?? null} canEdit={canEdit} />
      {t.remind_at ? <p className="mx-4 mt-3 text-xs text-fg-2 sm:mx-5">Reminder set for {when(t.remind_at)}.</p> : null}

      <ol className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-5" aria-label="Messages">
        {messages.map((m) => (
          <MessageCard key={m.id} m={m} slug={slug} canForward={canSend} canEdit={canEdit} onForward={() => setForwarding(m)} />
        ))}
      </ol>

      {canEdit ? (
        <CreateDealSheet
          slug={slug}
          thread={t.id}
          defaultTitle={company?.name ?? person ?? t.subject ?? "New deal"}
          symbol={currencySymbol}
          person={t.contact ? person : null}
          company={t.contact ? (company?.name ?? null) : null}
          open={dealOpen}
          onOpenChange={setDealOpen}
        />
      ) : null}
      {canEdit ? (
        <TaskDialog
          slug={slug}
          open={taskOpen}
          onOpenChange={setTaskOpen}
          members={members}
          me={me}
          links={{ contactId: t.contact?.id ?? null, companyId: company?.id ?? null }}
          linkLabel={t.contact ? [person, company?.name].filter(Boolean).join(" at ") || null : null}
          source="unibox"
          details={{ thread_id: t.id }}
          defaults={{ title: `Reply to ${person ?? name}` }}
        />
      ) : null}
      {forwarding ? (
        <ForwardSheet
          slug={slug}
          message={{ id: forwarding.id, subject: forwarding.subject ?? t.subject, from: forwarding.from_name ?? forwarding.from_address ?? name, files: forwarding.attachments ?? [] }}
          open
          onOpenChange={(o) => !o && setForwarding(null)}
          openThread={openThread}
        />
      ) : null}

      <Composer slug={slug} thread={t} canSend={canSend} draftFiles={draftFiles} disabled={!canEdit || optedOut || mailbox?.status === "error"} reason={!canEdit ? "Only people on the team can reply." : optedOut ? "This person asked not to be emailed." : mailbox?.status === "error" ? `Sign in to ${mailbox.address} again to reply from it.` : null} />
    </div>
  );
}

function stateLine(m: Message): string | null {
  if (m.direction !== "out") return null;
  if (m.status === "queued" || m.status === "sending") return "Sending…";
  if (m.status === "unknown") return "Couldn't confirm this went out. Check your Sent folder before sending again.";
  if (m.status === "failed") return "Didn't send. Try again.";
  return null;
}

function MessageCard({ m, slug, canForward, canEdit, onForward }: { m: Message; slug: string; canForward: boolean; canEdit: boolean; onForward: () => void }) {
  const ours = m.direction === "out";
  const time = m.received_at ?? m.sent_at ?? m.created_at;
  const line = stateLine(m);
  // Our own campaign emails end with the footer; show what was written.
  const body = (m.body_text ?? m.snippet ?? "").split(/\n--\n/)[0]!.trim();
  return (
    <li className={`flex flex-col gap-1.5 rounded-card border border-line p-3 sm:max-w-[85%] ${ours ? "self-end bg-sage-soft" : "self-start bg-surface"}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-2">
        <span className="font-medium text-fg">{ours ? "You" : (m.from_name ?? m.from_address ?? "Them")}</span>
        {m.kind === "bounce" ? <Pill tone="bad">Bounced</Pill> : null}
        {m.kind === "auto_reply" ? <Pill>Automatic reply</Pill> : null}
        {m.kind === "campaign" || m.kind === "subsequence" ? <span>Campaign email</span> : null}
        {m.kind === "forward" ? <span>Forwarded</span> : null}
        {ours && m.to_address ? <span>To {m.to_address}</span> : null}
        <span className="ml-auto" suppressHydrationWarning>{when(time)}</span>
        {canEdit && (m.status === "received" || m.status === "sent") ? (
          canForward ? (
            <button type="button" onClick={onForward} className="rounded-tiny px-1 text-xs text-fg-2 hover:bg-hover hover:text-fg">
              Forward
            </button>
          ) : (
            <Tooltip content="An Owner or Admin forwards emails.">
              <span>
                <button type="button" disabled className="rounded-tiny px-1 text-xs text-fg-3">
                  Forward
                </button>
              </span>
            </Tooltip>
          )
        ) : null}
      </div>
      {m.subject && m.kind !== "reply" ? <p className="text-ui font-medium text-fg">{m.subject}</p> : null}
      <p className="whitespace-pre-wrap text-ui leading-relaxed text-fg [overflow-wrap:anywhere]">{body || "–"}</p>
      {m.attachments?.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Files">
          {m.attachments.map((f) => (
            <li key={f.id}>
              <FileChip slug={slug} file={f} />
            </li>
          ))}
        </ul>
      ) : null}
      {line ? <p className={`text-xs ${m.status === "queued" || m.status === "sending" ? "text-fg-2" : "text-red"}`}>{line}</p> : null}
    </li>
  );
}

function Composer({ slug, thread: t, canSend, draftFiles, disabled, reason }: { slug: string; thread: Thread; canSend: boolean; draftFiles: Attachment[]; disabled: boolean; reason: string | null }) {
  const id = useId();
  const [body, setBody] = useState(t.draft_body ?? "");
  const box = useRef<HTMLTextAreaElement>(null);
  const [files, setFiles] = useState<Attachment[]>(draftFiles);
  const [ai, setAi] = useState(t.draft_source === "ai");
  // One key per draft: a double click (or a retry after a timeout) sends one email.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const auto = useAutosave<string>({ initial: t.draft_body ?? "", delay: 1000, save: (v) => saveDraft(slug, t.id, v) });
  if (disabled) {
    return <p className="border-t border-line px-4 py-3 text-ui text-fg-2 sm:px-5">{reason}</p>;
  }
  return (
    <form
      className="flex flex-col gap-2 border-t border-line px-4 py-3 sm:px-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!body.trim() || !canSend) return;
        start(async () => {
          const r = await sendReply(slug, t.id, body, key, files.map((f) => f.id));
          if ("error" in r) toast(r.error, { tone: "error" });
          else {
            toast("Reply sent. It goes out from the same mailbox in a minute.", { tone: "success" });
            setBody("");
            setFiles([]);
            setAi(false);
            setKey(crypto.randomUUID());
          }
        });
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-fg-2">
          {ai ? (
            <span className="inline-flex items-center gap-1">
              <IconSpark width={12} height={12} /> Drafted by climbOS. Edit before sending.
            </span>
          ) : (
            "Your reply"
          )}
        </label>
        <span className="flex items-center gap-1">
          {!disabled ? (
            <TemplateMenu
              slug={slug}
              canEdit
              withSubject={false}
              current={() => ({ subject: null, body })}
              onInsert={(tpl) => {
                const name = t.contact?.full_name ?? t.counterpart_name ?? "";
                const text = fillMergeFields(tpl.body, { first_name: name.split(/\s+/)[0], full_name: name, company: t.contact?.company?.name });
                const next = insertAtCaret(box.current, body, text);
                setBody(next);
                auto.change(next);
              }}
            />
          ) : null}
          <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
        </span>
      </div>
      <textarea
        ref={box}
        id={id}
        value={body}
        rows={4}
        maxLength={10_000}
        onChange={(e) => {
          setBody(e.target.value);
          setAi(false);
          auto.change(e.target.value);
        }}
        placeholder={`Reply to ${t.counterpart_name ?? t.counterpart ?? "them"}`}
        className={`${textareaClass} resize-none`}
      />
      <FilePicker slug={slug} thread={t.id} files={files} onFiles={setFiles} disabled={pending} />
      <div className="flex items-center justify-between gap-2">
        {canSend ? (
          <>
            <p className="text-xs text-fg-2">Sent from the same mailbox, in this thread. Your signature is added.</p>
            <Button type="submit" disabled={pending || !body.trim()}>
              Send reply
            </Button>
          </>
        ) : (
          <p className="text-xs text-fg-2">Your draft is saved here. Ask an Owner or Admin to send it.</p>
        )}
      </div>
    </form>
  );
}

/**
 * What climbOS did for a reply label (gap G23): Not interested stopped the emails and offers Not a fit (not set by
 * itself, as the label may be the AI's); Wrong person and Not now made a task in My tasks.
 */
export function LabelNote({ slug, label, contactId, canEdit }: { slug: string; label: string | null; contactId: string | null; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [marked, setMarked] = useState(false);
  const note =
    label === "not_interested"
      ? "Not interested: climbOS stopped their emails from this campaign."
      : label === "wrong_person"
        ? "Wrong person: climbOS stopped their emails and added a task to ask who to talk to instead."
        : label === "not_now"
          ? "Not now: climbOS stopped their emails and added a task to follow up in 60 days."
          : null;
  if (!note) return null;
  const markNotAFit = () =>
    start(async () => {
      const r = await setLeadStatus(slug, { kind: "person", ids: [contactId!] }, "not_a_fit");
      if ("error" in r && r.error) toast(r.error, { tone: "error" });
      else {
        setMarked(true);
        toast("Marked Not a fit", { tone: "success" });
      }
    });
  return (
    <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-2 px-3 py-2 text-ui text-fg-2 sm:mx-5">
      <p>{note}</p>
      {label === "not_interested" && contactId && canEdit && !marked ? (
        <Button size="sm" variant="secondary" onClick={markNotAFit} pending={pending} disabled={pending}>
          Mark Not a fit
        </Button>
      ) : null}
    </div>
  );
}
