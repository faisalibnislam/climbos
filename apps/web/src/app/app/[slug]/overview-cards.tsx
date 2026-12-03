import Link from "next/link";
import type { ReactNode } from "react";
import { decideApproval, remindApprovers } from "@/app/actions";
import { IconArrowRight, IconCheck } from "@/components/icons";
import { ApprovalCard, type ApprovalCardData } from "@/components/ui/approval-card";
import { EmptyState, Pill } from "@/components/ui";
import type { GettingStartedStep } from "@/lib/getting-started";
import { effortLabel } from "./plan/plan-item-parts";
import { PlanItemRunAction, PlanItemRunTag, type ItemRun } from "./plan/plan-item-run";

/*
  The Overview's cards. Each is a titled column block with an optional link
  on the right, so other areas can add their own card to the Overview grid
  (the buying-intent "Hot this week" card goes in the Overview's `extra`
  slot) and look the same.
*/

/** One Overview block: a section title, a one-line description and a link to the whole thing. */
export function OverviewCard({
  title,
  description,
  link,
  children,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  link?: { href: string; label: string };
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-section-title">{title}</h2>
          {description ? <p className="text-meta text-fg-2">{description}</p> : null}
        </div>
        {link ? (
          <Link href={link.href} className="inline-flex items-center gap-1 rounded-tiny text-ui font-medium text-sage hover:text-fg">
            {link.label} <IconArrowRight className="size-3.5" />
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** "Waiting for you": the oldest approvals as compact approval cards. */
export function WaitingForYou({ slug, cards, total, canDecide }: { slug: string; cards: ApprovalCardData[]; total: number; canDecide: boolean }) {
  return (
    <OverviewCard
      title="Waiting for you"
      description={total ? `${total.toLocaleString("en-GB")} ${total === 1 ? "thing needs" : "things need"} your yes before it goes out.` : "Nothing goes out without your yes."}
      link={total > cards.length ? { href: `/app/${slug}/approvals`, label: `See all ${total.toLocaleString("en-GB")}` } : total ? { href: `/app/${slug}/approvals`, label: "Open Approvals" } : undefined}
    >
      {cards.length ? (
        <ul className="flex flex-col gap-3">
          {cards.map((c) => (
            <li key={c.id}>
              <ApprovalCard data={c} canDecide={canDecide} decide={decideApproval} remind={remindApprovers} variant="compact" />
            </li>
          ))}
        </ul>
      ) : (
        <div className="rounded-card border border-line bg-surface">
          <EmptyState kind="all-done" icon={<IconCheck />} title="Nothing waiting" body="climbOS will ask here when something is ready to send, publish or spend." />
        </div>
      )}
    </OverviewCard>
  );
}

type PlanItem = { id: string; key: string; title: string; why: string; effort: keyof typeof effortLabel };

/** "Do this next": the top of the growth plan, with Make it happen on the first item. */
export function DoThisNext({ slug, items, runs = {}, canEdit = false }: { slug: string; items: PlanItem[]; runs?: Record<string, ItemRun>; canEdit?: boolean }) {
  const [first, ...rest] = items;
  return (
    <OverviewCard title="Do this next" link={{ href: `/app/${slug}/plan`, label: "Whole plan" }}>
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {first ? (
          <>
            <div className="flex flex-col gap-2.5 border-b border-line px-4 py-3 last:border-0">
              <Link href={`/app/${slug}/plan/${first.id}`} className="group flex flex-col gap-1.5 rounded-tiny hover:text-fg">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-ui font-medium group-hover:underline">{first.title}</span>
                  <Pill>{effortLabel[first.effort] ?? "Next"}</Pill>
                  <PlanItemRunTag run={runs[first.id]} />
                </span>
                <span className="line-clamp-2 max-w-prose text-meta text-fg-2">{first.why}</span>
              </Link>
              <PlanItemRunAction slug={slug} item={first} run={runs[first.id]} canEdit={canEdit} />
            </div>
            {rest.map((it) => (
              <Link key={it.id} href={`/app/${slug}/plan/${it.id}`} className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-ui last:border-0 hover:bg-hover">
                <span className="min-w-0 truncate">{it.title}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <PlanItemRunTag run={runs[it.id]} />
                  <IconArrowRight className="size-3.5 shrink-0 text-fg-3" />
                </span>
              </Link>
            ))}
          </>
        ) : (
          <EmptyState kind="all-done" icon={<IconCheck />} title="Your plan is clear" body="Every item is done or set aside. Check your website again on the growth plan to find what's next." />
        )}
      </div>
    </OverviewCard>
  );
}

/** "Getting started": the few steps that make climbOS useful, in the profile's order; gone once all are done. */
export function GettingStarted({ steps }: { steps: GettingStartedStep[] }) {
  if (!steps.length) return null;
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <section aria-label="Getting started" className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-section-title">Getting started</h2>
        <span className="tnum text-meta text-fg-2">
          {done} of {steps.length} done
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Getting started" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-leaf" style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <ol className="flex flex-col">
        {steps.map((s) => (
          <li key={s.key} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
            <span aria-hidden className={`flex size-5 shrink-0 items-center justify-center rounded-full ${s.done ? "bg-leaf text-white" : "border border-line-2"}`}>
              {s.done ? <IconCheck className="size-3" /> : null}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className={`truncate text-ui font-medium ${s.done ? "text-fg-2 line-through" : ""}`}>
                {s.title}
                <span className="sr-only">{s.done ? " (done)" : ""}</span>
              </span>
              {!s.done ? <span className="truncate text-meta text-fg-2">{s.why}</span> : null}
            </div>
            {!s.done ? (
              <Link href={s.href} className={`shrink-0 text-ui font-medium ${s === next ? "text-sage hover:text-fg" : "text-fg-2 hover:text-fg"}`}>
                {s.action}
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
