"use client";
// The same steps as a list: the way through them by keyboard, and the whole builder on a phone.
import { useRef } from "react";
import type { Graph, Step } from "@climbos/cloud/graph";
import { Combobox } from "@/ui/combobox";
import { Button, Check, cx, Icon, Menu, NumberField, Radios } from "@/ui/kit";
import { LOOK, ORDER, startIcon, type Choices } from "./choices";
import { follows, linesOf, START, stepOf, type Mark, type Slot } from "./edit";

export function AddMenu({ graph, at, onAdd, trigger }: { graph: Graph; at: Slot; onAdd: (kind: Step["kind"]) => void; trigger: React.ReactElement }) {
  const end = follows(graph, at) === null, list = end ? ORDER : ORDER.slice(0, -2);
  return <Menu align="start" trigger={trigger} items={list.map((k) => (k === null ? null : { title: LOOK[k].title, icon: LOOK[k].icon, onClick: () => onAdd(k) }))} />;
}

export function StepList({ graph: g, words, selected, onSelect, wrong, marks, here, locked, onAdd, onNudge, onRemove }: { graph: Graph; words: (id: string) => string; selected: string | null; onSelect: (id: string | null) => void; wrong: Set<string>; marks: Record<string, Mark>; here: Record<string, number>; locked: boolean; onAdd: (at: Slot, kind: Step["kind"]) => void; onNudge: (id: string, by: -1 | 1) => void; onRemove: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null), lines = linesOf(g), ids = [START, ...lines.flatMap((l) => (l.type === "step" ? [l.step.id] : []))], at = selected && ids.includes(selected) ? selected : START;
  const go = (id: string) => { onSelect(id); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-step="${id}"]`)?.focus()); };
  const key = (e: React.KeyboardEvent) => {
    const id = e.target instanceof HTMLElement ? e.target.dataset.step : undefined; if (!id || e.metaKey || e.ctrlKey) return; const n = ids.indexOf(id), real = id !== START && !locked, stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { stop(); if (real) { onNudge(id, e.key === "ArrowUp" ? -1 : 1); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-step="${id}"]`)?.focus()); } }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { stop(); const next = ids[n + (e.key === "ArrowDown" ? 1 : -1)]; if (next) box.current?.querySelector<HTMLElement>(`[data-step="${next}"]`)?.focus(); }
    else if (e.key === "Home" || e.key === "End") { stop(); go(ids.at(e.key === "Home" ? 0 : -1)!); }
    else if (e.key.toLowerCase() === "a" && !locked) { stop(); box.current?.querySelector<HTMLElement>(`[data-after="${id}"]`)?.click(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && real) { stop(); onRemove(id); go(ids[n - 1] ?? START); }
    else if (e.key === "Escape" && selected) { stop(); onSelect(null); }
  };
  const row = (id: string, n: number, depth: number, word: string, icon: Parameters<typeof Icon>[0]["name"], label?: string) => { const s = stepOf(g, id), slot: Slot = { step: s ? id : null, way: 0 }, mark = marks[id]; return (
    <div key={id} className="group flex items-center gap-1" style={{ paddingLeft: depth * 14 }}>
      <button type="button" data-step={id} tabIndex={id === at ? 0 : -1} aria-current={selected === id ? "true" : undefined} onClick={() => onSelect(id)} className={cx("flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-chip px-2 py-1 text-left max-md:min-h-11", selected === id ? "bg-press" : "hover:bg-hover")}>
        <span className="w-4 shrink-0 text-right text-meta tabular-nums text-fg-3">{n}</span><Icon name={icon} size={12} label={word} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{label && <span className="text-fg-2">{label}: </span>}{words(id)}</span>
        {(here[id] ?? 0) > 0 && <span className="shrink-0 text-meta tabular-nums text-blue">{here[id]!.toLocaleString()} here</span>}{mark && <Icon name={mark === "failed" ? "xmark" : mark === "done" ? "check" : "arrow-turn-down-right"} size={10} label={mark === "failed" ? "Can’t run" : mark === "done" ? "Reached in the test" : "Skipped in the test"} className={mark === "failed" ? "text-red" : mark === "done" ? "text-sage" : "text-fg-3"} />}{wrong.has(id) && <Icon name="triangle-exclamation" size={11} label="Something to fix" className="text-amber" />}
      </button>
      {!locked && s?.kind !== "stop" && <AddMenu graph={g} at={slot} onAdd={(k) => onAdd(slot, k)} trigger={<button type="button" data-after={id} tabIndex={-1} aria-label={`Add a step after step ${n}`} className="grid size-7 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg focus-visible:opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 max-md:size-11"><Icon name="plus" size={10} /></button>} />}
    </div>); };
  return (
    <div ref={box} role="group" aria-label="Steps" aria-description="Up and down to move, Enter to open, A to add a step after, Alt with up or down to move a step, Delete to remove it" onKeyDown={key} className="flex flex-col p-2">
      {row(START, 1, 0, "When", startIcon(g.trigger))}
      {lines.map((l) => l.type === "step" ? row(l.step.id, l.n, l.depth, LOOK[l.step.kind].word, LOOK[l.step.kind].icon, l.label)
        : l.type === "jump" ? <button key={`j${l.to}${l.label}${l.depth}`} type="button" onClick={() => onSelect(l.to)} style={{ marginLeft: l.depth * 14 }} className="rounded-chip px-2 py-1 text-left text-meta text-fg-2 hover:bg-hover">{l.label && `${l.label}: `}goes on at step {l.n}</button>
        : <div key={`${l.slot.step}:${l.slot.way}`} style={{ paddingLeft: l.depth * 14 }} className="flex min-h-8 items-center gap-2"><span className="min-w-0 flex-1 truncate pl-8 text-meta text-fg-2">{l.label}: ends here</span>{!locked && <AddMenu graph={g} at={l.slot} onAdd={(k) => onAdd(l.slot, k)} trigger={<button type="button" aria-label={`Add a step to ${l.label}`} className="grid size-7 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg max-md:size-11"><Icon name="plus" size={10} /></button>} />}</div>)}
      {!lines.length && !locked && <AddMenu graph={g} at={{ step: null, way: 0 }} onAdd={(k) => onAdd({ step: null, way: 0 }, k)} trigger={<Button size="small" icon="plus" className="mt-2 self-start">Add the first step</Button>} />}
    </div>
  );
}

/** Who may enter, when it stops and how much is too much. */
export function Rules({ graph: g, choices: c, locked, onChange }: { graph: Graph; choices: Choices; locked: boolean; onChange: (part: Partial<Graph>, tag?: string) => void }) {
  const again = g.again === null ? "once" : g.again === 0 ? "every" : "after", emails = g.steps.some((s) => s.kind === "email"), timed = "time" in g.trigger || g.steps.some((s) => s.kind === "until");
  return (
    <fieldset disabled={locked} className={cx("flex min-w-0 flex-col gap-4 border-t border-line-2 p-4", locked && "pointer-events-none opacity-60")}>
      <section className="flex flex-col gap-2"><h3 className="text-section-title">Who can enter</h3>
        <Radios label="Who can enter" value={again} onChange={(v) => onChange({ again: v === "once" ? null : v === "every" ? 0 : 30 })} options={[{ id: "once", title: "Once each", note: "" }, { id: "every", title: "Every time it happens", note: "" }, { id: "after", title: "Again after some days", note: "" }]} />
        {again === "after" && <span className="flex items-center gap-2 pl-6.5"><NumberField label="Days before someone may enter again" value={g.again!} onChange={(n) => onChange({ again: Math.round(n) })} min={1} max={3650} className="!w-16" />days</span>}
        <span className="text-meta text-fg-2">Only people in</span><Combobox label="Only people in this segment" clearable placeholder="Anyone" value={g.segment ?? null} options={c.segments} disabled={locked} onChange={(id) => onChange({ segment: id ?? undefined })} className="w-full" /></section>
      <section className="flex flex-col gap-1"><h3 className="text-section-title">Stops when</h3>
        {["They reply", "They unsubscribe"].map((t) => <p key={t} className="flex items-center gap-2.5 py-1 text-fg-2"><span className="grid size-4 place-items-center"><Icon name="check" size={11} className="text-sage" /></span>{t}<span className="text-meta text-fg-3">always</span></p>)}
        <p className="text-meta text-fg-2">Replies arrive in your own mailbox. Choose “They replied” on the person’s page when one does.</p>
        {([["won", "A deal is won"], ["booked", "They book a meeting"], ["paid", "They pay the invoice"]] as const).map(([k, t]) => <Check key={k} label={t} on={g.stops[k] === true} onChange={(v) => onChange({ stops: { ...g.stops, [k]: v || undefined } })} />)}</section>
      <section className="flex flex-col gap-2"><h3 className="text-section-title">Limits</h3>
        {emails && <span className="flex flex-wrap items-center gap-1.5">At most<NumberField label="Most emails to one person" value={g.cap.emails} onChange={(n) => onChange({ cap: { ...g.cap, emails: Math.round(n) } })} min={1} max={20} className="!w-12 !px-2" />emails to one person in<NumberField label="In this many days" value={g.cap.days} onChange={(n) => onChange({ cap: { ...g.cap, days: Math.round(n) } })} min={1} max={90} className="!w-12 !px-2" />days</span>}
        <span className="flex flex-wrap items-center gap-1.5">Pauses by itself after<NumberField label="Most people in a day" value={g.perDay} onChange={(n) => onChange({ perDay: Math.round(n) })} min={1} max={5000} className="!w-16 !px-2" />people in a day</span>
        {timed && <><span className="text-meta text-fg-2">Times are in</span><Combobox label="Time zone" value={g.zone} options={Intl.supportedValuesOf("timeZone").concat("UTC").map((z) => ({ id: z, title: z.replaceAll("_", " ") }))} shown={{ id: g.zone, title: g.zone.replaceAll("_", " ") }} disabled={locked} onChange={(z) => z && onChange({ zone: z })} className="w-full" /></>}</section>
    </fieldset>
  );
}
