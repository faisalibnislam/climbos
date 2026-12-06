"use client";

// "Edit stages" on the pipeline (G13, Owners and Admins): rename, reorder, add and delete stages and set each one's
// chance of winning, which weights the forecast in Reports. Lead, Won and Lost always stay (they can be renamed);
// Won and Lost stay last. Changes save as you type; deleting a stage moves its deals to the stage you pick.

import { useState, useTransition } from "react";
import { deletePipelineStage, savePipelineStages, type StageInput } from "@/app/crm-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Button, NumberInput, Select, inputClass, toast } from "@/components/ui";
import { Sheet } from "@/app/app/[slug]/outreach/mailboxes/sheet";
import { FIXED_STAGES, type PipelineStage } from "./stages";

type Row = StageInput & { id: string };

const toRows = (stages: PipelineStage[]): Row[] => stages.map((s) => ({ id: s.key, key: s.key, name: s.name, probability: s.probability }));
const closing = (r: Row) => r.key === "won" || r.key === "lost";

/** Problems the database would refuse, said before saving. */
export function stagesProblem(rows: Row[]): string | null {
  if (rows.some((r) => !r.name.trim())) return "Give each stage a name.";
  if (rows.some((r) => r.name.trim().length > 40)) return "Keep stage names under 40 characters.";
  const names = rows.map((r) => r.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return "Two stages have the same name.";
  if (rows.length > 15) return "A pipeline has at most 15 stages.";
  return null;
}

export function StagesEditor({ slug, stages, counts }: { slug: string; stages: PipelineStage[]; counts: Record<string, number> }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>(() => toRows(stages));
  const [removing, setRemoving] = useState<{ key: string; to: string } | null>(null);
  const [pending, start] = useTransition();
  const auto = useAutosave<Row[]>({
    initial: toRows(stages),
    delay: 800,
    validate: stagesProblem,
    save: async (v) => {
      const r = await savePipelineStages(slug, v.map(({ key, name, probability }) => ({ key, name: name.trim(), probability })));
      if ("error" in r) return { error: r.error };
      // New stages get their keys from the database, in the same order.
      setRows((now) => now.map((row, i) => (row.key === null && r.stages[i] ? { ...row, key: r.stages[i]!.key } : row)));
      return { ok: true };
    },
  });
  const change = (next: Row[]) => {
    // Won and Lost always last.
    const ordered = [...next.filter((r) => !closing(r)), ...next.filter(closing)];
    setRows(ordered);
    auto.change(ordered);
  };
  const set = (id: string, patch: Partial<Row>) => change(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const moveBy = (i: number, by: number) => {
    const j = i + by;
    const next = [...rows];
    if (j < 0 || closing(next[j]!) || closing(next[i]!)) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    change(next);
  };
  const add = () => {
    const open = rows.filter((r) => !closing(r));
    change([...open, { id: `new-${Date.now()}`, key: null, name: `Stage ${open.length + 1}`, probability: 50 }, ...rows.filter(closing)]);
  };
  const remove = (row: Row, to: string | null) => {
    if (!row.key) return change(rows.filter((r) => r.id !== row.id));
    if (!to) return;
    start(async () => {
      await auto.flush();
      const r = await deletePipelineStage(slug, row.key!, to);
      if ("error" in r) return void toast(r.error, { tone: "error" });
      setRemoving(null);
      const next = rows.filter((x) => x.id !== row.id);
      setRows(next);
      auto.change(next);
      toast(r.moved ? `Deleted ${row.name} and moved ${r.moved} ${r.moved === 1 ? "deal" : "deals"}` : `Deleted ${row.name}`, { tone: "success" });
    });
  };

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Edit stages
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title="Pipeline stages" description="Name, order and chance of winning." width="w-[520px]">
        <div className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-fg-2">The chance of winning weights the forecast in Reports.</p>
            <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
          </div>
          {auto.state.status === "invalid" ? (
            <p role="alert" className="rounded-control bg-red-soft px-3 py-2 text-ui text-red">
              {auto.state.message}
            </p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {rows.map((r, i) => {
              const n = r.key ? (counts[r.key] ?? 0) : 0;
              const fixed = !!r.key && FIXED_STAGES.has(r.key);
              return (
                <li key={r.id} className="flex flex-col gap-2 rounded-card border border-line p-2.5">
                  <div className="flex items-center gap-2">
                    <input aria-label="Stage name" className={`${inputClass} min-w-0 flex-1`} value={r.name} maxLength={40} onChange={(e) => set(r.id, { name: e.target.value })} onBlur={() => void auto.flush()} />
                    <NumberInput aria-label={`Chance of winning in ${r.name}`} className="w-20" size="sm" min={0} max={100} value={r.probability} onValueChange={(v) => set(r.id, { probability: v ?? 0 })} />
                    <span className="text-xs text-fg-2">%</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-fg-2">
                    <span className="mr-auto tnum">
                      {n.toLocaleString("en-GB")} {n === 1 ? "deal" : "deals"}
                      {r.key === "won" ? " · closes a deal as won" : r.key === "lost" ? " · closes a deal as lost" : r.key === "lead" ? " · new deals start here" : ""}
                    </span>
                    {!closing(r) ? (
                      <>
                        <Button type="button" variant="ghost" size="sm" disabled={i === 0} onClick={() => moveBy(i, -1)} aria-label={`Move ${r.name} up`}>
                          Up
                        </Button>
                        <Button type="button" variant="ghost" size="sm" disabled={closing(rows[i + 1] ?? { id: "", key: "won", name: "", probability: 0 })} onClick={() => moveBy(i, 1)} aria-label={`Move ${r.name} down`}>
                          Down
                        </Button>
                      </>
                    ) : null}
                    {!fixed ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => (r.key ? setRemoving({ key: r.key, to: "lead" }) : remove(r, null))} disabled={pending}>
                        Delete
                      </Button>
                    ) : null}
                  </div>
                  {removing?.key === r.key && r.key ? (
                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2 text-ui">
                      <span>Move its deals to</span>
                      <Select
                        aria-label="Move its deals to"
                        value={removing.to}
                        onValueChange={(v) => setRemoving({ key: r.key!, to: v })}
                        options={rows.filter((x) => x.key && x.key !== r.key).map((x) => ({ value: x.key!, label: x.name }))}
                      />
                      <Button type="button" size="sm" variant="destructive" pending={pending} onClick={() => remove(r, removing.to)}>
                        Delete {r.name}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {rows.length < 15 ? (
            <Button type="button" variant="secondary" onClick={add}>
              Add a stage
            </Button>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
