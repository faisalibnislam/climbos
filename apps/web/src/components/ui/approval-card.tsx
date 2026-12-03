"use client";

import { Popover } from "@base-ui/react/popover";
import Link from "next/link";
import { startTransition, useActionState, useLayoutEffect, useOptimistic, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { MergePart } from "@/lib/merge-fields";
import { IconArrowRight, IconCheck, IconCoins, IconUsers, IconX } from "../icons";
import { Spinner } from "./spinner";
import { buttonClass, layerClass, triggerCollision, popupClass, textareaClass } from "./styles";

/*
  The approval card (DESIGN.md Approval card), the product's signature
  component. It says what will happen in one verb-first line, who it reaches
  and what it costs, shows a real preview (emails with the merge fields filled
  in for one real recipient, posts per channel, pages as a thumbnail, ads as
  the ad), and ends with a verb-first Approve, Edit and Reject. Approving or
  rejecting shows at once (useOptimistic) and the card collapses to its
  decided tag; an error rolls it back with the reason.

  Used on Approvals, on the run screen's "Waiting for your yes" and on the
  Overview's "Waiting for you". The data comes from lib/approvals.ts.

  Only the Owner and Admins approve (one team role, migration
  20261201060000). Members see "Ask an Owner or Admin to approve this" and,
  with `remind`, a button that nudges them.
*/

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type ApprovalEmail = { label: string; subject: MergePart[]; body: MergePart[] };

export type ApprovalPreview =
  | { type: "email"; sample: { name: string; detail: string | null; real: boolean } | null; emails: ApprovalEmail[]; more?: number }
  | { type: "post"; when: string | null; posts: { channel: string; body: MergePart[] }[]; media: number }
  | { type: "page"; title: string; url: string; blocks: { label: string; text: string | null }[] }
  | { type: "ad"; platform: string; url: string | null; ads: { headline: string; description: string; text: string | null; image: string | null }[] }
  | { type: "facts"; items: { label: string; value: string }[] };

export type ApprovalCardData = {
  id: string;
  kind: string;
  /** "Journey", "Post", "Page", "Outreach", "Ads", "Experiment". */
  typeLabel: string;
  /** What will happen, verb first: "Send 3 emails to 14 people". */
  headline: string;
  /** The primary button: "Approve and send". */
  approveLabel: string;
  /** The tag after approving: "Sent", "Turned on". Defaults to "Approved". */
  status: ApprovalStatus;
  /** "Asked by Faisal, 30 Nov 2026, 12:03". */
  asked: string;
  /** "Faisal, 30 Nov 2026, 12:03" once decided. */
  decided: string | null;
  /** "14 people in this journey". */
  reach: string | null;
  /** "Up to £40.00 a day, £400.00 in total", or "No spend". */
  cost: string | null;
  /** A plain note about the rules ("Stops as soon as someone replies"). */
  note: string | null;
  preview: ApprovalPreview | null;
  source: { href: string; label: string } | null;
  /** Where Edit goes (the source object), when it can still change. */
  editHref: string | null;
};

export type DecideAction = (state: { error?: string; ok?: string } | undefined, fd: FormData) => Promise<{ error?: string; ok?: string } | undefined>;

const TAG = "inline-flex h-5 w-fit shrink-0 items-center gap-1 rounded-chip px-1.5 text-meta font-medium";

/** One merge field: the sample person's value as a tag, or the field's name when it has none. */
function Field({ part }: { part: Extract<MergePart, { kind: "field" }> }) {
  if (part.value === null)
    return (
      <span data-merge={part.name} className="rounded-tiny border border-dashed border-line-3 bg-surface px-0.5 text-fg-2">
        {part.label}
      </span>
    );
  return (
    <span data-merge={part.name} className="rounded-tiny bg-surface px-0.5 text-fg ring-1 ring-line-2">
      <span className="sr-only">{part.label}: </span>
      {part.value}
    </span>
  );
}

/** Text with its merge fields rendered for the sample recipient. */
export function MergeText({ parts }: { parts: MergePart[] }) {
  return (
    <>
      {parts.map((p, i) => (p.kind === "text" ? <span key={i}>{p.text}</span> : <Field key={i} part={p} />))}
    </>
  );
}

/** The preview inset. Long previews collapse after about 6 lines with "Show all". */
function Collapsible({ children, compact }: { children: ReactNode; compact: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);
  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={ref}
        className={`relative overflow-hidden rounded-chip bg-surface-2 p-3 ${open ? "" : compact ? "max-h-28" : "max-h-48"}`}
      >
        {children}
        {!open && overflows ? <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface-2 to-transparent" /> : null}
      </div>
      {!compact && (overflows || open) ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-fit rounded-tiny text-meta font-medium text-sage hover:text-fg">
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

function PreviewBody({ preview, compact }: { preview: ApprovalPreview; compact: boolean }) {
  switch (preview.type) {
    case "email":
      return (
        <div className="flex flex-col gap-2">
          {preview.sample ? (
            <p className="text-meta text-fg-2">
              {preview.sample.real ? "As " : "For a sample person, "}
              <span className="font-medium text-fg">{preview.sample.name}</span>
              {preview.sample.detail ? ` (${preview.sample.detail})` : ""} will get it. Fields in a box change for each person.
            </p>
          ) : null}
          <Collapsible compact={compact}>
            <div className="flex flex-col gap-4">
              {preview.emails.map((e, i) => (
                <div key={i} className="flex flex-col gap-1">
                  {preview.emails.length > 1 ? <p className="text-meta text-fg-2">{e.label}</p> : null}
                  <p className="text-ui font-medium text-fg [overflow-wrap:anywhere]">
                    <MergeText parts={e.subject} />
                  </p>
                  <p className="whitespace-pre-wrap text-body text-fg [overflow-wrap:anywhere]">
                    <MergeText parts={e.body} />
                  </p>
                </div>
              ))}
              {preview.more ? <p className="text-meta text-fg-2">And {preview.more} more {preview.more === 1 ? "email" : "emails"}.</p> : null}
            </div>
          </Collapsible>
        </div>
      );
    case "post":
      return (
        <div className="flex flex-col gap-2">
          {preview.when ? <p className="text-meta text-fg-2">Goes out {preview.when}{preview.media ? `, with ${preview.media} ${preview.media === 1 ? "image" : "images"}` : ""}.</p> : null}
          <Collapsible compact={compact}>
            <div className="flex flex-col gap-3">
              {preview.posts.map((p) => (
                <div key={p.channel} className="flex flex-col gap-1">
                  <p className="text-meta font-medium text-fg-2">{p.channel}</p>
                  <p className="whitespace-pre-wrap text-body text-fg [overflow-wrap:anywhere]">
                    <MergeText parts={p.body} />
                  </p>
                </div>
              ))}
            </div>
          </Collapsible>
        </div>
      );
    case "page":
      return (
        <div className="flex flex-col gap-2">
          <p className="text-meta text-fg-2">
            Goes live at <span className="font-mono text-code text-fg">{preview.url}</span>
          </p>
          {/* A thumbnail of the page: each section as a block, in order. */}
          <div aria-label={`Outline of ${preview.title}`} role="img" className="overflow-hidden rounded-chip border border-line bg-surface-2">
            <div className="flex h-5 items-center gap-1 border-b border-line bg-surface px-2" aria-hidden="true">
              <span className="size-1.5 rounded-full bg-line-3" />
              <span className="size-1.5 rounded-full bg-line-3" />
              <span className="size-1.5 rounded-full bg-line-3" />
            </div>
            <div className={`flex flex-col gap-1.5 p-2 ${compact ? "max-h-28 overflow-hidden" : ""}`} aria-hidden="true">
              {preview.blocks.length ? (
                preview.blocks.slice(0, compact ? 3 : 8).map((b, i) => (
                  <div key={i} className={`flex flex-col gap-0.5 rounded-tiny bg-surface px-2.5 ${i === 0 ? "py-3" : "py-1.5"}`}>
                    <span className="text-caption text-fg-2">{b.label}</span>
                    {b.text ? <span className={`truncate ${i === 0 ? "text-ui font-medium" : "text-meta"} text-fg`}>{b.text}</span> : null}
                  </div>
                ))
              ) : (
                <p className="px-1 py-2 text-meta text-fg-2">An empty page.</p>
              )}
            </div>
          </div>
        </div>
      );
    case "ad":
      return (
        <div className="flex flex-col gap-2">
          <p className="text-meta text-fg-2">
            On {preview.platform}
            {preview.url ? (
              <>
                , linking to <span className="font-mono text-code text-fg">{preview.url.replace(/^https?:\/\//, "")}</span>
              </>
            ) : null}
            .
          </p>
          <Collapsible compact={compact}>
            <div className="flex flex-col gap-3">
              {preview.ads.map((a, i) => (
                <div key={i} className="flex gap-3">
                  {a.image ? (
                    // A customer's ad image, shown as it will run.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={a.image} alt="" className="size-16 shrink-0 rounded-tiny border border-line object-cover" />
                  ) : null}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    {a.text ? <p className="text-body text-fg [overflow-wrap:anywhere]">{a.text}</p> : null}
                    <p className="text-ui font-medium text-fg [overflow-wrap:anywhere]">{a.headline}</p>
                    {a.description ? <p className="text-meta text-fg-2 [overflow-wrap:anywhere]">{a.description}</p> : null}
                  </div>
                </div>
              ))}
            </div>
          </Collapsible>
        </div>
      );
    case "facts":
      return (
        <dl className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-3 rounded-chip bg-surface-2 px-3 py-2">
          {preview.items.map((f) => (
            <div key={f.label} className="contents">
              <dt className="flex min-h-7 items-center text-meta text-fg-2">{f.label}</dt>
              <dd className="flex min-h-7 items-center text-ui text-fg [overflow-wrap:anywhere]">{f.value}</dd>
            </div>
          ))}
        </dl>
      );
  }
}

/** Reject, with an optional reason in a small popover. */
function RejectButton({ onReject, disabled }: { onReject: (note: string) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger disabled={disabled} className={buttonClass("ghost", "md")}>
        <IconX /> Reject
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="top" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(320px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
            <Popover.Title className="text-section-title">Reject this?</Popover.Title>
            <label className="flex flex-col gap-1.5">
              <span className="text-ui font-medium">Why (optional)</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} className={textareaClass} placeholder="So climbOS can do better next time" />
            </label>
            <div className="flex justify-end gap-2">
              <Popover.Close className={buttonClass("secondary", "sm")}>Cancel</Popover.Close>
              <button
                type="button"
                className={buttonClass("danger", "sm")}
                onClick={() => {
                  setOpen(false);
                  onReject(note.trim());
                  setNote("");
                }}
              >
                Reject
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const DECIDED: Record<Exclude<ApprovalStatus, "pending">, { tone: string; verb: string }> = {
  approved: { tone: "bg-lime-soft text-sage", verb: "Approved" },
  rejected: { tone: "bg-hover text-fg-2", verb: "Rejected" },
  expired: { tone: "bg-hover text-fg-2", verb: "Expired" },
};

/** For Members: nudges the Owner and Admins about this approval (remind_approvers). */
function RemindButton({ id, remind }: { id: string; remind: DecideAction }) {
  const [state, action, pending] = useActionState(remind, undefined);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      {state?.ok ? <span role="status" className="text-meta text-fg-2">{state.ok}</span> : null}
      {state?.error ? <span role="alert" className="text-meta text-red">{state.error}</span> : null}
      <button type="submit" disabled={pending || Boolean(state?.ok)} aria-busy={pending || undefined} className={buttonClass("secondary", "md")}>
        {pending ? <Spinner /> : null}
        Remind them
      </button>
    </form>
  );
}

/**
 * One approval. `decide` is the server action (it gets `id`, `decision` and
 * an optional `note`). `remind` (for people who can't decide) nudges the
 * Owner and Admins. `variant="compact"` (Overview) keeps the header, the
 * facts and a short preview. `children` go under the preview (the per-person
 * emails of an outreach batch, editable before approving).
 */
export function ApprovalCard({
  data,
  canDecide,
  decide,
  remind,
  variant = "full",
  children,
  className = "",
}: {
  data: ApprovalCardData;
  canDecide: boolean;
  decide?: DecideAction;
  remind?: DecideAction;
  variant?: "full" | "compact";
  children?: ReactNode;
  className?: string;
}) {
  const compact = variant === "compact";
  const noop: DecideAction = async () => undefined;
  const [state, formAction, pending] = useActionState(decide ?? noop, undefined);
  const [status, setStatus] = useOptimistic<{ status: ApprovalStatus; decided: string | null }>({ status: data.status, decided: data.decided });
  const headId = `approval-${data.id}`;

  const send = (decision: "approve" | "reject", note = "") => {
    const fd = new FormData();
    fd.set("id", data.id);
    fd.set("decision", decision);
    if (note) fd.set("note", note);
    startTransition(() => {
      setStatus({ status: decision === "approve" ? "approved" : "rejected", decided: "you, just now" });
      formAction(fd);
    });
  };
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    send("approve");
  };

  const isPending = status.status === "pending";
  const decided = !isPending ? DECIDED[status.status as Exclude<ApprovalStatus, "pending">] : null;
  const error = state?.error;

  return (
    <article aria-labelledby={headId} data-status={status.status} className={`flex min-w-0 flex-col rounded-card border border-line bg-surface ${className}`}>
      <header className={`flex flex-col gap-1.5 px-4 pt-4 ${isPending ? "pb-3" : "pb-4"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${TAG} bg-blue-soft text-blue`}>{data.typeLabel}</span>
          {decided ? (
            <span className={`${TAG} ${decided.tone}`} role="status">
              {status.status === "approved" ? <IconCheck className="size-3.5" /> : null}
              {decided.verb}
              {status.decided ? ` by ${status.decided}` : ""}
            </span>
          ) : null}
        </div>
        <h2 id={headId} className={`${compact ? "text-section-title" : "text-title"} [overflow-wrap:anywhere]`}>
          {data.headline}
        </h2>
        <p className="text-meta text-fg-2">{data.asked}</p>
        {isPending && (data.reach || data.cost) ? (
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ui text-fg">
            {data.reach ? (
              <li className="flex items-center gap-1.5">
                <IconUsers className="size-3.5 shrink-0 text-fg-3" aria-hidden="true" />
                {data.reach}
              </li>
            ) : null}
            {data.cost ? (
              <li className="flex items-center gap-1.5">
                <IconCoins className="size-3.5 shrink-0 text-fg-3" aria-hidden="true" />
                {data.cost}
              </li>
            ) : null}
          </ul>
        ) : null}
      </header>

      {isPending ? (
        <>
          {data.preview ? (
            <div className="flex flex-col gap-2 px-4 pb-3">
              <PreviewBody preview={data.preview} compact={compact} />
              {data.note && !compact ? <p className="max-w-prose text-meta text-fg-2">{data.note}</p> : null}
            </div>
          ) : data.note ? (
            <p className="max-w-prose px-4 pb-3 text-body text-fg-2">{data.note}</p>
          ) : null}
          {!compact && children ? <div className="px-4 pb-3">{children}</div> : null}
          <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            {data.source ? (
              <Link href={data.source.href} className="mr-auto inline-flex items-center gap-1 rounded-tiny text-meta font-medium text-sage hover:text-fg">
                {data.source.label} <IconArrowRight className="size-3.5" />
              </Link>
            ) : (
              <span className="mr-auto" />
            )}
            {error ? (
              <p role="alert" className="basis-full text-meta text-red sm:order-first sm:basis-auto">
                {error}
              </p>
            ) : null}
            {canDecide && decide ? (
              <>
                <RejectButton disabled={pending} onReject={(note) => send("reject", note)} />
                {data.editHref ? (
                  <Link href={data.editHref} className={buttonClass("secondary", "md")}>
                    Edit
                  </Link>
                ) : null}
                <form onSubmit={onSubmit}>
                  <button type="submit" disabled={pending} aria-busy={pending || undefined} className={buttonClass("primary", "md")}>
                    {pending ? <Spinner /> : <IconCheck />}
                    {data.approveLabel}
                  </button>
                </form>
              </>
            ) : (
              <>
                <span className="text-meta text-fg-2">Ask an Owner or Admin to approve this.</span>
                {remind ? <RemindButton id={data.id} remind={remind} /> : null}
              </>
            )}
          </footer>
        </>
      ) : data.source ? (
        <footer className="flex border-t border-line px-4 py-2.5">
          <Link href={data.source.href} className="inline-flex items-center gap-1 rounded-tiny text-meta font-medium text-sage hover:text-fg">
            {data.source.label} <IconArrowRight className="size-3.5" />
          </Link>
        </footer>
      ) : null}
    </article>
  );
}
