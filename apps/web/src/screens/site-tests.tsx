"use client";
// Every test of one website: numbered, with a short name, and a menu to rename or remove one.
import Link from "next/link";
import { type ReactNode, useId, useState } from "react";
import { letter } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { plural, when } from "@/lib/format";
import { nameOfTest, kindOf, ownName, pageNow, plainName, STATUS, type Test } from "@/lib/test-name";
import { rowLook } from "@/lib/test-types";
import { Button, Confirm, Field, Grade, Icon, IconButton, Menu, Notice, Sheet } from "@/ui/kit";
import { manages, spends, useApp } from "./app";

/** The most characters of a name, as the backend keeps it. */
const NAME = 80;
const LISTS = ["projects.tests", "projects.list", "runs.list", "problems.list"] as const;

export function SiteTests({ tests, more, note }: { tests: Test[]; /** Older ones aren't shown. */ more?: boolean; note?: ReactNode }) {
  const id = useId(), [renames, setRenames] = useState<Test | null>(null), [deletes, setDeletes] = useState<Test | null>(null);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-card border border-leaf bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-leaf bg-lime-soft px-4 py-3">
          <h2 id={id} className="text-section-title">Tests</h2><p className="text-meta text-fg-2">{plural(tests.length, "test")}{tests.length > 1 && ", newest first"}</p>
        </div>
        <ol className="divide-y divide-line">{tests.map((t, n) => <TestRow key={t.uuid} t={t} n={n + 1} onRename={() => setRenames(t)} onDelete={() => setDeletes(t)} />)}</ol>
        {more && <p className="border-t border-line px-4 py-3 text-fg-2">There are older tests that aren’t shown.</p>}
      </div>
      {note && <div className="text-meta text-fg-2">{note}</div>}
      {renames && <Rename t={renames} onClose={() => setRenames(null)} />}
      {deletes && <Delete t={deletes} onClose={() => setDeletes(null)} />}
    </section>
  );
}

function TestRow({ t, n, onRename, onDelete }: { t: Test; n: number; onRename: () => void; onDelete: () => void }) {
  const { role } = useApp(), look = rowLook(t), page = pageNow(t), name = nameOfTest(t), going = page?.going || ["queued", "running"].includes(t.status);
  // The kind and the group are left out when the name already says them.
  const plain = name === plainName(t), kind = look.type ? `${look.type}, ${kindOf(t).toLowerCase()}` : kindOf(t);
  const now = t.status === "running" ? `${t.done} of ${t.visitors} done` : STATUS[t.status] || page?.text;
  const says = [when(t.date), ...(plain && !look.type ? [] : [kind]), ...(t.audience && (!plain || t.pair) ? [t.audience] : []), ...(now ? [now] : [])].join(" · ");
  return (
    <li className="flex min-h-14 items-center gap-3 px-4 py-2.5">
      <span className="grid size-7 shrink-0 place-items-center rounded-control bg-lime-soft text-meta font-semibold tabular-nums text-sage">{n}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">{look.type && <Icon name={look.icon} size={14} label={look.type} className="shrink-0 text-fg-3" />}<Link href={t.pair ? `/app/compare/${t.pair}` : `/app/tests/${t.uuid}`} className="truncate font-medium hover:underline">{name}</Link></div>
        <p className="break-words text-meta text-fg-2">{says}</p>
      </div>
      {t.score !== null && !page?.going ? <><span className="tabular-nums text-fg-2 max-sm:hidden">{Math.round(t.score)}</span><Grade letter={letter(t.score)} size={26} /></> : going ? <span role="img" aria-label="Running" className="size-4 shrink-0 animate-spin rounded-full border-2 border-leaf border-t-transparent motion-reduce:animate-none" /> : null}
      {spends(role) && <Menu trigger={<IconButton name="ellipsis" title={`More for ${name}`} />} items={[{ title: "Rename…", icon: "pen", onClick: onRename }, ...(t.mine || manages(role) ? [{ title: "Delete…", icon: "trash" as const, danger: true, onClick: onDelete }] : [])]} />}
    </li>
  );
}

function Rename({ t, onClose }: { t: Test; onClose: () => void }) {
  const { team } = useApp(), [name, setName] = useState(t.name ?? ""), { busy, error, act } = useAct();
  const save = () => void act(async () => { await call("runs.rename", { team, uuid: t.uuid, name }); refresh(...LISTS); onClose(); });
  return (
    <Sheet open title="Rename this test" onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></>}>
      <div className="flex flex-col gap-2">
        <Field focus label="Name" placeholder={ownName(t)} maxLength={NAME} value={name} onChange={setName} />
        <p className="text-meta text-fg-2">Leave it empty to use the name climbOS gives it.</p>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

function Delete({ t, onClose }: { t: Test; onClose: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), many = t.uuids.length > 1, stops = t.status === "running" ? "It’s still running, and stops now. " : ["queued", "paused"].includes(t.status) ? "It hasn’t finished, and stops now. " : "";
  const remove = () => void act(async () => { for (const uuid of t.uuids) await call("runs.remove", { team, uuid }); refresh(...LISTS); onClose(); });
  return <Confirm open title={many ? `Delete this comparison and its ${t.uuids.length} reports?` : "Delete this test?"} onClose={onClose} busy={busy && "Deleting"} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: remove }]}
    text={`${stops}The report goes away for the whole team, and shared links stop working. It can’t be brought back.`} />;
}
