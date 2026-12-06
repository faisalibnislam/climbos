"use client";

// A person's history and notes (docs/audit-basics-2026-12.md item 2): add a note at the top, then everything
// newest first — emails sent, replies, logged calls and meetings, notes (change or delete your own), tasks,
// enrichment, consent and status changes.
// A filter narrows it to one kind. Built by lib/person-history.ts on the server.

import Link from "next/link";
import { useState } from "react";
import { AddNote, NoteRow } from "@/components/leads/notes-panel";
import { InteractionLine, type PersonOption } from "@/components/leads/log-interaction";
import { TaskItem } from "@/components/leads/tasks";
import type { Member } from "@/lib/tasks";
import { Segmented } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { TimelineEntry } from "@/lib/person-history";
import { sourceLabel } from "../../companies/[id]/company-shared";

type Filter = "all" | "emails" | "calls" | "notes" | "tasks" | "changes";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "emails", label: "Emails" },
  { value: "calls", label: "Calls and meetings" },
  { value: "notes", label: "Notes" },
  { value: "tasks", label: "Tasks" },
  { value: "changes", label: "Changes" },
];

const matches = (e: TimelineEntry, f: Filter) =>
  f === "all" ||
  (f === "calls" && e.type === "interaction") ||
  (f === "tasks" && e.type === "task") ||
  (f === "emails" && (e.type === "sent" || e.type === "reply" || (e.type === "activity" && e.kind.startsWith("outreach.")))) ||
  (f === "notes" && e.type === "note") ||
  (f === "changes" && (e.type === "enrichment" || e.type === "consent" || (e.type === "activity" && !e.kind.startsWith("outreach."))));

const SENT_STATUS: Record<string, string> = { queued: "Waiting to send", sending: "Sending", sent: "Sent", unknown: "May not have sent", failed: "Couldn't send" };

export function PersonTimeline({
  slug,
  contactId,
  entries,
  names,
  me,
  isAdmin,
  canEdit,
  people = [],
  members = [],
}: {
  slug: string;
  contactId: string;
  entries: TimelineEntry[];
  /** Teammates' names by user id. */
  names: Record<string, string>;
  me: string | null;
  isAdmin: boolean;
  canEdit: boolean;
  /** The person and their colleagues, for calls' and meetings' attendees. */
  people?: PersonOption[];
  members?: Member[];
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = entries.filter((e) => matches(e, filter));
  const who = (id: string | null) => (id ? (names[id] ?? "Someone on the team") : "climbOS");
  const personNames = Object.fromEntries(people.map((p) => [p.id, p.name]));
  return (
    <div className="flex flex-col">
      {canEdit ? <AddNote slug={slug} on={{ contactId }} /> : null}
      <div className="border-t border-line px-4 py-2">
        <Segmented size="sm" value={filter} onValueChange={(v) => setFilter(v as Filter)} options={FILTERS} aria-label="Show" />
      </div>
      <ul>
        {shown.map((e) =>
          e.type === "note" ? (
            <NoteRow
              key={e.key}
              slug={slug}
              note={{ id: e.id, text: e.text, who: e.who, whoName: who(e.who), at: e.at, editedAt: e.editedAt, canChange: canEdit && (isAdmin || (!!me && e.who === me)) }}
            />
          ) : e.type === "task" ? (
            <TaskItem key={e.key} slug={slug} task={e.task} members={members} me={me} isAdmin={isAdmin} canEdit={canEdit} showLinks={false} />
          ) : e.type === "interaction" ? (
            <li key={e.key} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 text-ui">
              <InteractionLine
                slug={slug}
                item={e.item}
                whoName={who(e.item.who)}
                names={personNames}
                canChange={canEdit && (isAdmin || (!!me && e.item.who === me))}
                people={people}
                members={members}
                me={me}
              />
            </li>
          ) : (
            <li key={e.key} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 text-ui">
              <Line entry={e} slug={slug} who={who} />
            </li>
          ),
        )}
        {!shown.length ? (
          <li className="border-t border-line px-4 py-3 text-ui text-fg-2">{filter === "all" ? "Nothing yet. Emails, replies, calls, meetings, notes, tasks and changes show here." : "Nothing of this kind yet."}</li>
        ) : null}
      </ul>
    </div>
  );
}

function Meta({ children }: { children: React.ReactNode }) {
  return <span className="text-meta text-fg-2">{children}</span>;
}

/** An email sent or a reply, linked to its Unibox thread. Also used on the deal timeline (G30). */
export function EmailLine({ entry: e, slug }: { entry: Extract<TimelineEntry, { type: "sent" | "reply" }>; slug: string }) {
  const thread = (id: string | null) => (id ? `/app/${slug}/outreach/unibox?thread=${id}` : null);
  switch (e.type) {
    case "sent": {
      const m = e.email;
      const href = thread(m.threadId);
      const subject = m.subject || "Email";
      return (
        <>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {m.kind === "reply" ? "You replied: " : "Email sent: "}
            {href ? (
              <Link href={href} className="text-sage hover:underline">
                {subject}
              </Link>
            ) : (
              subject
            )}
          </span>
          <Meta>
            {[SENT_STATUS[m.status] ?? m.status, m.to, m.bounced ? "bounced" : null, m.openedAt ? "opened" : null, m.clickedAt ? "clicked" : null, formatDateTime(m.at)].filter(Boolean).join(" · ")}
          </Meta>
        </>
      );
    }
    case "reply": {
      const r = e.reply;
      const href = thread(r.threadId);
      return (
        <>
          <span className="min-w-0">
            {r.kind === "auto_reply" ? "Automatic reply" : "They replied"}
            {r.subject ? <>: {href ? <Link href={href} className="text-sage hover:underline">{r.subject}</Link> : r.subject}</> : href ? <> · <Link href={href} className="text-sage hover:underline">Open in Unibox</Link></> : null}
          </span>
          {r.text ? <span className="line-clamp-3 whitespace-pre-wrap break-words text-fg-2">{r.text}</span> : null}
          <Meta>{[r.from, formatDateTime(r.at)].filter(Boolean).join(" · ")}</Meta>
        </>
      );
    }
  }
}

function Line({ entry: e, slug, who }: { entry: Exclude<TimelineEntry, { type: "note" | "task" | "interaction" }>; slug: string; who: (id: string | null) => string }) {
  switch (e.type) {
    case "sent":
    case "reply":
      return <EmailLine entry={e} slug={slug} />;
    case "enrichment": {
      const l = e.row;
      return (
        <>
          <span>
            {sourceLabel(l.source)}: {l.ok ? (l.fields.length ? `found ${l.fields.join(", ")}` : "nothing new") : (l.error ?? "didn't find anything")}
          </span>
          <Meta>{[l.confidence !== null ? `${Math.round(Number(l.confidence) * 100)}% sure` : null, l.note, formatDateTime(e.at)].filter(Boolean).join(" · ")}</Meta>
        </>
      );
    }
    case "consent": {
      const c = e.row;
      return (
        <>
          <span>
            {c.granted ? "Agreed to" : "Withdrew"} {c.purpose === "marketing" ? "marketing" : "enquiry"} {c.channel === "email" ? "emails" : c.channel === "sms" ? "texts" : "WhatsApp messages"}
          </span>
          <Meta>{[c.source, c.recorded_by ? who(c.recorded_by) : null, formatDateTime(e.at)].filter(Boolean).join(" · ")}</Meta>
        </>
      );
    }
    case "activity":
      return (
        <>
          <span className="min-w-0 [overflow-wrap:anywhere]">{e.text}</span>
          {e.excerpt ? <span className="line-clamp-3 whitespace-pre-wrap break-words text-fg-2">{e.excerpt}</span> : null}
          <Meta>
            {who(e.who)}, {formatDateTime(e.at)}
          </Meta>
        </>
      );
  }
}
