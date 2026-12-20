"use client";
// Cards in columns, moved by dragging, from the keyboard, or from each card's menu.
import { useRef, useState, type ReactNode } from "react";
import { cx, Icon, IconButton, Menu, Waiting } from "./kit";
import { dotColor } from "./combobox";
import { useOnline } from "./states";

export type BoardColumn = { id: string; title: string; color: string; count: number; sum?: string; folded?: boolean };
export function Board<C extends { id: string }>({ label, things, columns, cards, more, onMore, card, nameOf, onMove, onOpen, onAdd, onFold, openId, readOnly }: {
  label: string; things: [string, string]; columns: BoardColumn[]; cards: Record<string, C[] | undefined>; more: Record<string, boolean>; onMore: (column: string) => void; card: (c: C) => ReactNode; nameOf: (c: C) => string;
  onMove: (id: string, to: string) => void; onOpen: (c: C) => void; onAdd?: (column: string) => void; onFold?: (column: string, folded: boolean) => void; openId?: string | null; readOnly?: string;
}) {
  const online = useOnline(), still = Boolean(readOnly) || !online, box = useRef<HTMLDivElement>(null), [drag, setDrag] = useState<{ card: C; from: string; over: string | null; x: number; y: number; w: number; dx: number; dy: number } | null>(null), [held, setHeld] = useState<{ id: string; name: string; from: string; to: string } | null>(null), [said, setSaid] = useState(""), moved = useRef(false);
  const down = (e: React.PointerEvent<HTMLDivElement>, c: C, from: string) => {
    moved.current = false; if (still || e.button || e.pointerType === "touch" || (e.target as HTMLElement).closest("button,a")) return;
    const el = e.currentTarget, r = el.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY; let on = false, over: string | null = from, frame = 0, px = x0, py = y0;
    const edge = () => { const b = box.current; if (b) { const q = b.getBoundingClientRect(); if (px < q.left + 48) b.scrollLeft -= 12; else if (px > q.right - 48) b.scrollLeft += 12; const col = document.querySelector<HTMLElement>(`[data-cards="${CSS.escape(over ?? "")}"]`); if (col) { const k = col.getBoundingClientRect(); if (py < k.top + 48) col.scrollTop -= 10; else if (py > k.bottom - 48) col.scrollTop += 10; } } frame = requestAnimationFrame(edge); };
    const go = (ev: PointerEvent) => { px = ev.clientX; py = ev.clientY; if (!on) { if (Math.hypot(px - x0, py - y0) < 4) return; on = true; moved.current = true; getSelection()?.removeAllRanges(); frame = requestAnimationFrame(edge); } ev.preventDefault(); over = document.elementsFromPoint(px, py).map((n) => n.closest<HTMLElement>("[data-column]")?.dataset.column).find(Boolean) ?? null; setDrag({ card: c, from, over, x: px, y: py, w: r.width, dx: x0 - r.left, dy: y0 - r.top }); };
    const end = (ev: PointerEvent) => { removeEventListener("pointermove", go); removeEventListener("pointerup", end); removeEventListener("pointercancel", end); removeEventListener("keydown", esc); cancelAnimationFrame(frame); setDrag(null); if (on && ev.type === "pointerup" && over && over !== from) onMove(c.id, over); };
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") { over = from; end(new PointerEvent("pointercancel")); } };
    addEventListener("pointermove", go); addEventListener("pointerup", end); addEventListener("pointercancel", end); addEventListener("keydown", esc);
  };
  const focus = (id: string | undefined) => { if (id) document.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus(); };
  const key = (e: React.KeyboardEvent, c: C, col: string, n: number) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = cards[held?.to ?? col] ?? [], i = columns.findIndex((x) => x.id === (held?.to ?? col)), stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (held) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { stop(); const to = columns[i + (e.key === "ArrowRight" ? 1 : -1)]; if (to) { setHeld({ ...held, to: to.id }); setSaid(`Over ${to.title}`); } }
      else if (e.key === " " || e.key === "Enter") { stop(); const h = held; setHeld(null); if (h.to !== h.from) { onMove(h.id, h.to); setSaid(`Dropped in ${columns[i]?.title}`); setTimeout(() => focus(h.id), 50); } else setSaid("Put back"); }
      else if (e.key === "Escape") { stop(); setHeld(null); setSaid("Put back"); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { stop(); focus(list[n + (e.key === "ArrowDown" ? 1 : -1)]?.id); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { stop(); for (let j = i + (e.key === "ArrowRight" ? 1 : -1); columns[j]; j += e.key === "ArrowRight" ? 1 : -1) { const l = cards[columns[j]!.id]; if (l?.length && !columns[j]!.folded) { focus(l[Math.min(n, l.length - 1)]?.id); break; } } }
    else if (e.key === "Enter") { stop(); onOpen(c); }
    else if (e.key === " " && !still) { stop(); setHeld({ id: c.id, name: nameOf(c), from: col, to: col }); setSaid(`Picked up ${nameOf(c)}. Use the left and right arrow keys to move it, Space to drop, Escape to cancel.`); }
  };
  return (
    <div ref={box} role="group" aria-label={label} className="flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden bg-surface-2 p-gutter max-sm:snap-x max-sm:snap-mandatory">
      <span role="status" className="sr-only">{said}</span>
      {columns.map((col) => {
        const list = cards[col.id], over = (drag && drag.over === col.id && drag.from !== col.id) || (held && held.to === col.id && held.from !== col.id);
        if (col.folded) return <button key={col.id} type="button" data-column={col.id} aria-label={`Unfold ${col.title}`} onClick={() => onFold?.(col.id, false)} className={cx("flex w-10 shrink-0 flex-col items-center gap-2 rounded-card border border-line-2 bg-surface py-3 hover:bg-hover", over && "!border-leaf")}><span className="size-2 rounded-full" style={{ background: dotColor(col.color) }} /><span className="font-medium [writing-mode:vertical-rl]">{col.title}</span><span className="text-meta tabular-nums text-fg-2">{col.count}</span></button>;
        return (
          <section key={col.id} data-column={col.id} aria-label={`${col.title}, ${col.count}`} className={cx("flex w-68 shrink-0 flex-col rounded-card max-sm:w-full max-sm:snap-center", over && "outline-2 outline-leaf")}>
            <header className="flex h-9 shrink-0 items-center gap-2 px-1"><span className="size-2 shrink-0 rounded-full" style={{ background: dotColor(col.color) }} /><h2 className="truncate text-section-title">{col.title}</h2><span className="tabular-nums text-fg-2">{col.count.toLocaleString()}</span><span className="flex-1" />{col.sum && <span className="text-meta tabular-nums text-fg-2">{col.sum}</span>}
              {onAdd && !still && <IconButton name="plus" title={`New ${things[0]} in ${col.title}`} kind="ghost" onClick={() => onAdd(col.id)} />}{onFold && <IconButton name="angles-left" title="Fold this column" kind="ghost" className="max-sm:hidden" onClick={() => onFold(col.id, true)} />}</header>
            <div data-cards={col.id} onScroll={(e) => { const t = e.currentTarget; if (more[col.id] && t.scrollTop + t.clientHeight > t.scrollHeight - 300) onMore(col.id); }} className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1">
              {list === undefined ? <Waiting text={`Loading ${things[1]}`} /> : !list.length && <div className={cx("grid h-16 place-items-center rounded-control border border-dashed", over ? "border-leaf text-fg-2" : "border-line-2 text-fg-3")}>{over ? "Drop it here" : "Nothing here"}</div>}
              {list?.map((c, n) => (
                <div key={c.id} data-card={c.id} tabIndex={0} role="group" aria-label={nameOf(c)} title={readOnly} onPointerDown={(e) => down(e, c, col.id)} onKeyDown={(e) => key(e, c, col.id, n)} onClick={(e) => { if (!moved.current && !(e.target as HTMLElement).closest("button,a")) onOpen(c); }}
                  className={cx("group relative min-h-16 shrink-0 cursor-default select-none rounded-control border bg-surface p-3 shadow-xs hover:border-line-3", openId === c.id ? "border-sage" : "border-line-2", drag?.card.id === c.id && "opacity-35", held?.id === c.id && "outline-2 outline-leaf")}>
                  {card(c)}
                  {!still && <span className="absolute right-1 top-1 opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100"><Menu trigger={<button type="button" aria-label={`Move ${nameOf(c)}`} className="grid size-7 place-items-center rounded-chip bg-surface text-fg-3 hover:bg-hover hover:text-fg"><Icon name="ellipsis" size={13} /></button>} items={columns.filter((x) => x.id !== col.id).map((x) => ({ title: `Move to ${x.title}`, onClick: () => onMove(c.id, x.id) }))} /></span>}
                </div>
              ))}
              {more[col.id] && list && <button type="button" onClick={() => onMore(col.id)} className="h-8 shrink-0 rounded-control text-fg-2 hover:bg-hover">Show more</button>}
            </div>
          </section>
        );
      })}
      {drag && <div aria-hidden className="pointer-events-none fixed z-50 rotate-2 rounded-control border border-line-2 bg-surface p-3 shadow-md" style={{ width: drag.w, left: drag.x - drag.dx, top: drag.y - drag.dy }}>{card(drag.card)}</div>}
    </div>
  );
}
