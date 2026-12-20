"use client";
// The drawing of an automation. React Flow pans, zooms and draws the lines; every step has its place from the top down, so nothing gets lost.
import "@xyflow/react/dist/base.css";
import { Background, BackgroundVariant, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useViewport, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Graph, Step } from "@climbos/cloud/graph";
import { cx, Icon, IconButton, Tip } from "@/ui/kit";
import { LOOK, startIcon } from "./choices";
import { canMove, H, LABEL, layout, numberOf, PLUS, stepOf, W, type Mark, type Slot, type Spot } from "./edit";
import { AddMenu } from "./steps";

const MARKS: Record<Mark, { icon: "check" | "arrow-turn-down-right" | "xmark" | "minus"; look: string; word: string }> = { done: { icon: "check", look: "bg-leaf text-white", word: "Reached in the test" }, waited: { icon: "arrow-turn-down-right", look: "bg-press text-fg-2", word: "Skipped in the test" }, skipped: { icon: "arrow-turn-down-right", look: "bg-amber-soft text-amber", word: "Would be skipped" }, stopped: { icon: "minus", look: "bg-amber-soft text-amber", word: "Would stop here" }, failed: { icon: "xmark", look: "bg-red text-white", word: "Can’t run" } };
export type CanvasProps = {
  graph: Graph; words: (id: string) => string; selected: string | null; onSelect: (id: string | null) => void; /** Steps with something to fix. */ wrong: Set<string>; marks: Record<string, Mark>; /** How many people are at a step now. */ here: Record<string, number>;
  locked: boolean; onAdd: (at: Slot, kind: Step["kind"]) => void; onMove: (id: string, to: Slot) => void;
};
const Context = createContext<(CanvasProps & { held: string | null; hold: (id: string | null) => void; n: (id: string) => number }) | null>(null);
const dot = "!size-px !min-h-0 !min-w-0 !border-0 !bg-transparent", Ends = () => <><Handle type="target" position={Position.Top} isConnectable={false} className={dot} /><Handle type="source" position={Position.Bottom} isConnectable={false} className={dot} /></>;

function StepCard({ data }: NodeProps<Node<{ spot: Extract<Spot, { type: "step" }> }>>) {
  const c = useContext(Context)!, { id } = data.spot, s = stepOf(c.graph, id), look = s ? LOOK[s.kind] : { word: "When", icon: startIcon(c.graph.trigger) }, mark = c.marks[id] && MARKS[c.marks[id]], here = c.here[id] ?? 0;
  return (
    <div className="relative" style={{ width: W, height: H }}><Ends />
      <button type="button" draggable={Boolean(s) && !c.locked} onDragStart={(e) => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; c.hold(id); }} onDragEnd={() => c.hold(null)} onClick={(e) => { e.stopPropagation(); c.onSelect(id); }} aria-pressed={c.selected === id}
        className={cx("nopan pointer-events-auto flex size-full flex-col justify-center gap-0.5 rounded-card border px-3 text-left shadow-xs", s ? "bg-surface" : "bg-lime-soft", c.wrong.has(id) ? "border-amber" : "border-line-2 hover:border-line-3", c.selected === id && "ring-2 ring-sage", c.held === id && "opacity-50")}>
        <span className="flex items-center gap-1.5 text-caption text-fg-2"><Icon name={look.icon} size={11} />{look.word}<span className="tabular-nums text-fg-3">{s ? c.n(id) : 1}</span>{c.wrong.has(id) && <Icon name="triangle-exclamation" size={10} label="Something to fix" className="text-amber" />}</span><span className="w-full truncate text-ui font-medium">{c.words(id)}</span>
      </button>
      {here > 0 && <span className="absolute -right-2 -top-2.5 rounded-chip bg-blue-soft px-1.5 text-meta font-medium tabular-nums text-blue shadow-xs">{here.toLocaleString()} here</span>}
      {mark && <span title={mark.word} className={cx("absolute -left-2.5 top-5.5 grid size-5 place-items-center rounded-full", mark.look)}><Icon name={mark.icon} size={10} label={mark.word} /></span>}
    </div>
  );
}
function PlusSpot({ data }: NodeProps<Node<{ spot: Extract<Spot, { type: "plus" }> }>>) {
  const c = useContext(Context)!, { slot, label, end } = data.spot, [over, setOver] = useState(false), fits = c.held !== null && canMove(c.graph, c.held, slot);
  return (
    <div className="flex flex-col items-center" style={{ width: W, height: PLUS + (label ? LABEL : 0) }}><Ends />
      {label && <span className="mb-1 h-5 max-w-full truncate rounded-chip bg-hover px-2 text-meta text-fg-2" style={{ background: "var(--surface)" }}>{label}</span>}
      {c.locked ? end && <span className="size-2 rounded-full bg-line-3" /> : (
        <span onDragOver={(e) => { if (fits) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (c.held) c.onMove(c.held, slot); c.hold(null); }} className={cx("nopan pointer-events-auto grid place-items-center", fits && "-m-3 p-3")}>
          <AddMenu graph={c.graph} at={slot} onAdd={(k) => c.onAdd(slot, k)} trigger={<button type="button" aria-label={label ? `Add a step to ${label}` : "Add a step here"} className={cx("grid place-items-center rounded-full border bg-surface text-fg-2 hover:border-sage hover:text-fg", fits ? "border-leaf" : "border-line-3", over && "scale-125 bg-lime-soft")} style={{ width: PLUS, height: PLUS }}><Icon name="plus" size={9} /></button>} />
        </span>)}
    </div>
  );
}
function JumpSpot({ data }: NodeProps<Node<{ spot: Extract<Spot, { type: "jump" }> }>>) {
  const c = useContext(Context)!; return <div className="grid place-items-center" style={{ width: W, height: 32 }}><Ends /><button type="button" onClick={() => c.onSelect(data.spot.to)} className="nopan pointer-events-auto rounded-chip border border-line-2 bg-surface px-2 py-1 text-meta text-fg-2 hover:text-fg">Goes on at step {c.n(data.spot.to)}</button></div>;
}
const nodeTypes = { step: StepCard, plus: PlusSpot, jump: JumpSpot };

function Flow(p: CanvasProps) {
  const [held, setHeld] = useState<string | null>(null), flow = useReactFlow(), { zoom } = useViewport(), box = useRef<HTMLDivElement>(null), plan = useMemo(() => layout(p.graph), [p.graph]), n = useMemo(() => numberOf(p.graph), [p.graph]);
  const nodes = useMemo(() => plan.spots.map((s): Node => {
    const height = s.type === "step" ? H : s.type === "jump" ? 32 : PLUS + (s.label ? LABEL : 0);
    return { id: s.key, type: s.type, position: { x: s.x - W / 2, y: s.y }, data: { spot: s }, width: W, height, measured: { width: W, height }, handles: [{ type: "target", position: Position.Top, x: W / 2, y: 0, width: 1, height: 1 }, { type: "source", position: Position.Bottom, x: W / 2, y: height, width: 1, height: 1 }] };
  }), [plan]), edges = useMemo(() => plan.lines.map((l): Edge => ({ id: `${l.from}→${l.to}`, source: l.from, target: l.to, type: "smoothstep", focusable: false, style: { stroke: "var(--line-3)", strokeWidth: 1.5 } })), [plan]);
  const fit = () => void flow.fitView({ maxZoom: 1, minZoom: 0.5, padding: 0.1, duration: 200 }), start = useRef({ fit }); useEffect(() => { start.current = { fit }; });
  // A step chosen in the list comes into view.
  const spot = plan.spots.find((s) => s.key === p.selected), sx = spot?.x, sy = spot?.y;
  useEffect(() => {
    const el = box.current; if (!el || sx === undefined || sy === undefined) return; const v = flow.getViewport(), x = sx * v.zoom + v.x, y = sy * v.zoom + v.y;
    if (x - (W / 2) * v.zoom < 0 || x + (W / 2) * v.zoom > el.clientWidth || y < 0 || y + H * v.zoom > el.clientHeight) void flow.setCenter(sx, sy + H / 2, { zoom: v.zoom, duration: 200 });
  }, [sx, sy, flow]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,[role=dialog],[role=menu],[role=listbox]")))) return; if (e.key === "+" || e.key === "=") void flow.zoomIn({ duration: 120 }); else if (e.key === "-") void flow.zoomOut({ duration: 120 }); else if (e.key === "0") start.current.fit(); else return; e.preventDefault(); };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [flow]);
  return (
    <Context value={{ ...p, held, hold: setHeld, n }}>
      <div ref={box} className="relative size-full" role="group" aria-label="The steps as a drawing. The list beside it has the same steps.">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false} deleteKeyCode={null} panOnScroll minZoom={0.25} maxZoom={1.5} fitView fitViewOptions={{ maxZoom: 1, minZoom: 0.5, padding: 0.1 }} onPaneClick={() => p.onSelect(null)} style={{ background: "var(--shell)" }}>
          <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--line-3)" />
        </ReactFlow>
        <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-control border border-line-2 bg-surface p-0.5 shadow-xs">
          <IconButton name="minus" title="Zoom out" kind="ghost" onClick={() => void flow.zoomOut({ duration: 120 })} /><span className="w-10 text-center text-meta tabular-nums text-fg-2">{Math.round(zoom * 100)}%</span><IconButton name="plus" title="Zoom in" kind="ghost" onClick={() => void flow.zoomIn({ duration: 120 })} />
          <Tip text="Show everything"><button type="button" onClick={fit} className="h-8 rounded-chip px-2 text-fg-2 hover:bg-hover hover:text-fg">Fit</button></Tip>
        </div>
      </div>
    </Context>
  );
}
export default function Canvas(p: CanvasProps) { return <ReactFlowProvider><Flow {...p} /></ReactFlowProvider>; }
