"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition, type DragEvent } from "react";
import { moveDealStage } from "@/app/crm-actions";
import { STAGES, money, stageLabel } from "./stages";

export type BoardDeal = { id: string; title: string; stage: string; value_cents: number; currency: string; company: string | null; next_step: string | null };

/** Column total, one figure per currency. */
function total(deals: BoardDeal[]): string {
  const by = new Map<string, number>();
  for (const d of deals) if (d.value_cents) by.set(d.currency, (by.get(d.currency) ?? 0) + d.value_cents);
  return [...by].map(([cur, cents]) => money(cents, cur)).join(" · ");
}

/**
 * The pipeline board. Drag a card to another column, or use the "Move to"
 * menu on each card (works with the keyboard and on touch screens).
 */
export function Board({ slug, deals, canEdit }: { slug: string; deals: BoardDeal[]; canEdit: boolean }) {
  const [shown, move] = useOptimistic(deals, (all, m: { id: string; stage: string }) => all.map((d) => (d.id === m.id ? { ...d, stage: m.stage } : d)));
  const [, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const moveTo = (id: string, stage: string) => {
    const deal = shown.find((d) => d.id === id);
    if (!deal || deal.stage === stage) return;
    start(async () => {
      move({ id, stage });
      const r = await moveDealStage(slug, id, stage);
      setMessage(r.error ?? `Moved ${deal.title} to ${stageLabel(stage)}.`);
    });
  };

  const onDrop = (e: DragEvent, stage: string) => {
    e.preventDefault();
    setOver(null);
    setDragging(null);
    const id = e.dataTransfer.getData("text/deal-id");
    if (id) moveTo(id, stage);
  };

  return (
    <>
      <p aria-live="polite" className="sr-only">{message}</p>
      {canEdit ? <p className="hidden text-xs text-fg-3 md:block">Drag a deal to another column to move it.</p> : null}
      <div className="flex flex-col gap-3 pb-2 md:flex-row md:overflow-x-auto">
        {STAGES.map((s) => {
          const col = shown.filter((d) => d.stage === s.key);
          return (
            <section
              key={s.key}
              aria-label={`${s.label}, ${col.length} ${col.length === 1 ? "deal" : "deals"}`}
              onDragOver={canEdit ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== s.key) setOver(s.key); } : undefined}
              onDragLeave={canEdit ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); } : undefined}
              onDrop={canEdit ? (e) => onDrop(e, s.key) : undefined}
              className={`flex min-h-24 min-w-0 flex-col gap-2 rounded-lg p-2 md:min-w-52 md:flex-1 md:basis-0 ${over === s.key ? "bg-lime-soft ring-2 ring-leaf/40" : "bg-surface-2"}`}
            >
              <header className="flex items-center justify-between gap-2 px-1.5 py-1">
                <span className="text-xs font-medium">{s.label} <span className="tnum text-fg-3">{col.length}</span></span>
                <span className="figure truncate text-xs text-fg-3">{total(col)}</span>
              </header>
              {col.map((d) => (
                <article
                  key={d.id}
                  draggable={canEdit}
                  onDragStart={(e) => { e.dataTransfer.setData("text/deal-id", d.id); e.dataTransfer.effectAllowed = "move"; setDragging(d.id); }}
                  onDragEnd={() => { setDragging(null); setOver(null); }}
                  className={`group flex flex-col gap-2 rounded-md border border-line bg-surface p-3 hover:-translate-y-px hover:border-line-3 hover:shadow-sm ${canEdit ? "cursor-grab active:cursor-grabbing" : ""} ${dragging === d.id ? "opacity-50" : ""}`}
                >
                  <Link href={`/app/${slug}/leads/pipeline/${d.id}`} className="text-[13px] font-medium hover:underline">{d.title}</Link>
                  <div className="flex items-center justify-between gap-2 text-xs text-fg-3">
                    <span className="truncate">{d.company ?? ""}</span>
                    <span className="figure shrink-0 text-fg-2">{d.value_cents ? money(d.value_cents, d.currency) : ""}</span>
                  </div>
                  {d.next_step ? <p className="truncate text-xs text-fg-2">Next: {d.next_step}</p> : null}
                  {canEdit ? (
                    <label className="flex items-center gap-1.5 text-xs text-fg-3 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                      <span>Move to</span>
                      <select
                        value={d.stage}
                        aria-label={`Move ${d.title} to a stage`}
                        onChange={(e) => moveTo(d.id, e.currentTarget.value)}
                        className="h-7 min-w-0 flex-1 rounded-md border border-line-2 bg-surface px-1.5 text-xs text-fg hover:border-line-3"
                      >
                        {STAGES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                      </select>
                    </label>
                  ) : null}
                </article>
              ))}
              {!col.length ? (
                <p className="px-1.5 py-3 text-center text-xs text-fg-3">
                  {canEdit ? <><span className="md:hidden">No deals</span><span className="hidden md:inline">Drop a deal here</span></> : "No deals"}
                </p>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
