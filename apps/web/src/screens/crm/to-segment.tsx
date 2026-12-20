"use client";
// Puts chosen people in a fixed segment, or starts a new one with them.
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { Combobox } from "@/ui/combobox";
import { Button, Field, Notice, Sheet, Waiting } from "@/ui/kit";
import { Job } from "@/ui/progress";
import { toast, undoable } from "@/ui/toast";
import { useRouter } from "next/navigation";
import { useApp } from "../app";

export function ToSegment({ count, ids, onClose, onDone }: { count: number; ids: () => Promise<{ id: string }[]>; onClose: () => void; onDone: () => void }) {
  const { team } = useApp(), router = useRouter(), { data } = useData("segments.list", { team }), fixed = (data ?? []).filter((s) => s.kind === "fixed"), [at, setAt] = useState<string | null>(null), [name, setName] = useState(""), [done, setDone] = useState<number | null>(null), { busy, error, act } = useAct(), to = at ?? fixed[0]?.id ?? "new", fresh = to === "new";
  const go = () => void act(async () => {
    const people = (await ids()).map((i) => i.id); let id = to as string, made = false; setDone(0);
    try {
      if (fresh) { id = (await call("segments.create", { team, name: name.trim(), kind: "fixed", people: people.slice(0, 500) })).id; made = true; }
      for (let n = fresh ? 500 : 0; n < people.length; n += 500) { setDone(n); await call("segments.addPeople", { team, id, people: people.slice(n, n + 500) }); }
    } finally { setDone(null); refresh("segments.list", "segments.get", "segments.people"); }
    const title = fresh ? name.trim() : fixed.find((s) => s.id === id)?.name ?? "the segment"; onDone(); onClose();
    if (made || people.length > 500) toast({ text: `Added ${plural(people.length, "person", "people")} to ${title}.`, action: { title: "Open", onClick: () => router.push(`/app/segments/${id}`) } });
    else undoable({ text: `Added ${plural(people.length, "person", "people")} to ${title}.`, undo: async () => { await call("segments.removePeople", { team, id, people }); refresh("segments.list"); } });
  });
  return (
    <Sheet open title={`Add ${plural(count, "person", "people")} to a segment`} onClose={() => { if (!busy) onClose(); }} onSubmit={() => { if (!fresh || name.trim()) go(); }} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !data || (fresh && !name.trim())}>{busy ? "Adding…" : "Add"}</Button></>}>
      <div className="flex flex-col gap-3">{error && <Notice text={error} />}{done !== null ? <Job text="Adding people" done={done} total={count} /> : !data ? <Waiting text="Loading segments" /> : <>
        {fixed.length > 0 && <Combobox label="Segment" className="w-full" value={to} options={[...fixed.map((s) => ({ id: s.id as string, title: s.name, note: plural(s.people, "person", "people") })), { id: "new", title: "New segment…", icon: "plus" as const }]} onChange={setAt} />}
        {fresh && <Field focus label="Name of the segment" placeholder="Name, such as June event" value={name} onChange={setName} maxLength={120} />}
        <p className="text-meta text-fg-2">These people stay in it until someone takes them out. A segment with rules fills itself.</p></>}</div>
    </Sheet>
  );
}
