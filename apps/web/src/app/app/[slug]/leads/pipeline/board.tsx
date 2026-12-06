"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition, type DragEvent } from "react";
import { moveDealStage } from "@/app/crm-actions";
import { DropdownMenu, Select, buttonClass } from "@/components/ui";
import { MoreGlyph } from "../toolbar";
import { MarkDialog, MarkMenuItems, OwnerCell, useMarksCtx } from "@/components/leads/lead-marks";
import { ownerName } from "@/lib/lead-marks";
import { money, stageName, type PipelineStage } from "./stages";
import { LostReasonDialog, type LostAnswer } from "./lost-reason";

export type BoardDeal = { id: string; title: string; stage: string; value_cents: number; currency: string; company: string | null; next_step: string | null; created_at: string; assignee?: string | null };
export type StageTotal = { stage: string; currency: string; deals: number; value_cents: number };

/** "3 days", "5 months": how long ago the deal was added. */
function age(iso: string): string {
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));
  if (days < 1) return "Today";
  if (days < 60) return `${days} ${days === 1 ? "day" : "days"}`;
  const months = Math.floor(days / 30);
  return months < 24 ? `${months} months` : `${Math.floor(days / 365)} years`;
}

/**
 * The pipeline board. Drag a card to another column, or use the "Move to"
 * menu on each card (works with the keyboard and on touch screens). Moves
 * show at once, counts and values included, and are saved behind the scenes.
 * Column counts and values come from the database (every deal, not just the
 * cards shown), adjusted for moves that haven't saved yet.
 */
export function Board({
  slug,
  deals,
  totals,
  canEdit,
  expanded,
  base,
  stages,
}: {
  slug: string;
  /** The workspace's stages in board order (G13). */
  stages: PipelineStage[];
  deals: BoardDeal[];
  totals: StageTotal[];
  canEdit: boolean;
  expanded: string | null;
  /** The board's address: "Show all" adds ?stage=, "Show fewer" goes back to it. */
  base: string;
}) {
  const [shown, move] = useOptimistic(deals, (all, m: { id: string; stage: string }) => all.map((d) => (d.id === m.id ? { ...d, stage: m.stage } : d)));
  const [, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  // Owner… from a card's ⋯ menu (and its right-click menu in the Mac app).
  const marks = useMarksCtx();
  const [owning, setOwning] = useState<BoardDeal | null>(null);

  // Moving to Lost asks why first (G13).
  const [losing, setLosing] = useState<BoardDeal | null>(null);
  const save = (deal: BoardDeal, stage: string, lost?: LostAnswer) =>
    start(async () => {
      move({ id: deal.id, stage });
      const r = await moveDealStage(slug, deal.id, stage, lost);
      setMessage(r.error ?? `Moved ${deal.title} to ${stageName(stages, stage)}.`);
    });
  const moveTo = (id: string, stage: string) => {
    const deal = shown.find((d) => d.id === id);
    if (!deal || deal.stage === stage) return;
    if (stage === "lost") return setLosing(deal);
    save(deal, stage);
  };

  const onDrop = (e: DragEvent, stage: string) => {
    e.preventDefault();
    setOver(null);
    setDragging(null);
    const id = e.dataTransfer.getData("text/deal-id");
    if (id) moveTo(id, stage);
  };

  /** A column's count and value per currency: the database's totals, moved by optimistic changes. */
  const columnTotals = (stage: string) => {
    const byCur = new Map<string, number>();
    let count = 0;
    for (const t of totals) {
      if (t.stage !== stage) continue;
      count += t.deals;
      byCur.set(t.currency, (byCur.get(t.currency) ?? 0) + t.value_cents);
    }
    // Cards that moved here (or away) since the page loaded.
    for (const d of shown) {
      const was = deals.find((x) => x.id === d.id)?.stage;
      if (was === d.stage) continue;
      if (d.stage === stage) {
        count++;
        byCur.set(d.currency, (byCur.get(d.currency) ?? 0) + d.value_cents);
      } else if (was === stage) {
        count--;
        byCur.set(d.currency, (byCur.get(d.currency) ?? 0) - d.value_cents);
      }
    }
    const value = [...byCur].filter(([, cents]) => cents > 0).map(([cur, cents]) => money(cents, cur)).join(", ");
    return { count, value };
  };

  return (
    <>
      <p aria-live="polite" className="sr-only">
        {message}
      </p>
      <div className="scroll-fade-x -mx-gutter flex flex-col gap-3 px-gutter pb-2 [--fade-right:24px] md:flex-row md:overflow-x-auto md:[scrollbar-width:thin]">
        {stages.map((s) => {
          const col = shown.filter((d) => d.stage === s.key);
          const { count, value } = columnTotals(s.key);
          const hidden = Math.max(0, count - col.length);
          return (
            <section
              key={s.key}
              aria-label={`${s.name}, ${count} ${count === 1 ? "deal" : "deals"}`}
              onDragOver={
                canEdit
                  ? (e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (over !== s.key) setOver(s.key);
                    }
                  : undefined
              }
              onDragLeave={
                canEdit
                  ? (e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
                    }
                  : undefined
              }
              onDrop={canEdit ? (e) => onDrop(e, s.key) : undefined}
              className={`flex min-w-0 shrink-0 flex-col gap-2 rounded-card border p-2 md:w-60 md:min-w-60 md:flex-1 ${over === s.key ? "border-leaf bg-lime-soft" : "border-line bg-surface-2"}`}
            >
              <header className="flex items-baseline justify-between gap-2 px-1.5 py-1">
                <h2 className="text-ui font-medium">
                  {s.name} <span className="tnum text-meta font-normal text-fg-2">{count.toLocaleString("en-GB")}</span>
                </h2>
                <span className="tnum truncate text-meta text-fg-2">{value}</span>
              </header>
              {col.map((d) => (
                <article
                  key={d.id}
                  draggable={canEdit}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/deal-id", d.id);
                    e.dataTransfer.effectAllowed = "move";
                    setDragging(d.id);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  className={`group flex flex-col gap-1.5 rounded-control border border-line bg-surface p-3 [@media(hover:hover)]:hover:border-line-3 [@media(hover:hover)]:hover:shadow-sm ${canEdit ? "cursor-grab active:cursor-grabbing" : ""} ${dragging === d.id ? "opacity-50" : ""}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <Link href={`/app/${slug}/leads/pipeline/${d.id}`} className="min-w-0 text-ui font-medium hover:underline [overflow-wrap:anywhere]">
                      {d.title}
                    </Link>
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="tnum text-ui">{d.value_cents ? money(d.value_cents, d.currency) : ""}</span>
                      {canEdit && marks ? (
                        <DropdownMenu
                          align="end"
                          contextMenu="row"
                          trigger={
                            <button type="button" aria-label={`Actions for ${d.title}`} className={buttonClass("ghost", "sm", "-my-1 w-7 px-0 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:data-[popup-open]:opacity-100")}>
                              <MoreGlyph />
                            </button>
                          }
                        >
                          <MarkMenuItems kind="deal" onPick={() => setOwning(d)} />
                        </DropdownMenu>
                      ) : null}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-meta text-fg-2">
                    <span className="truncate">{d.company ?? "No company"}</span>
                    <span className="tnum shrink-0">{age(d.created_at)}</span>
                  </div>
                  {d.next_step ? <p className="truncate text-meta text-fg-2">Next: {d.next_step}</p> : null}
                  {marks && d.assignee ? (
                    <p className="flex min-w-0 items-center gap-1 text-meta text-fg-2">
                      Owner: <OwnerCell name={ownerName(marks, d.assignee)} />
                    </p>
                  ) : null}
                  {canEdit ? (
                    <div className="flex items-center gap-1.5 text-meta text-fg-2 md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:has-[[data-popup-open]]:opacity-100">
                      <span>Move to</span>
                      <Select
                        size="sm"
                        value={d.stage}
                        aria-label={`Move ${d.title} to a stage`}
                        onValueChange={(v) => moveTo(d.id, v)}
                        options={stages.map((o) => ({ value: o.key, label: o.name }))}
                        className="min-w-0 flex-1"
                      />
                    </div>
                  ) : null}
                </article>
              ))}
              {!col.length ? (
                <p className="min-h-10 px-1.5 py-2 text-center text-meta text-fg-2">{dragging ? "Drop a deal here" : count ? "" : "No deals"}</p>
              ) : null}
              {hidden > 0 ? (
                <Link href={`${base}?stage=${s.key}`} scroll={false} className={buttonClass("ghost", "sm", "justify-center")}>
                  Show all {count.toLocaleString("en-GB")}
                </Link>
              ) : expanded === s.key ? (
                <Link href={base} scroll={false} className={buttonClass("ghost", "sm", "justify-center")}>
                  Show fewer
                </Link>
              ) : null}
            </section>
          );
        })}
      </div>
      <LostReasonDialog
        open={!!losing}
        title={losing?.title ?? "the deal"}
        onCancel={() => setLosing(null)}
        onAnswer={(a) => {
          if (losing) save(losing, "lost", a);
          setLosing(null);
        }}
      />
      {owning ? (
        <MarkDialog mode="owner" target={{ kind: "deal", ids: [owning.id] }} name={owning.title} current={{ owner: owning.assignee ?? null }} open onOpenChange={(o) => !o && setOwning(null)} />
      ) : null}
    </>
  );
}
