"use client";
// Admin, Critics: which of them people act on. Numbers over all teams, and never what a review was about.
import { CRITICS } from "@climbos/engine";
import { useData, type Answer } from "@/lib/call";
import { Notice, Waiting } from "@/ui/kit";
import { CriticFace } from "./critics-cast";

type Counts = Answer<"admin.critics">[number];
const NONE = { given: 0, done: 0, later: 0, no: 0, up: 0, down: 0 }, whole = (n: number) => n.toLocaleString("en-US");
/** Of the changes asked for, how many were done, or nothing before there are any. */
const share = (c: Omit<Counts, "critic">) => (c.given ? `${Math.round((Math.min(c.done, c.given) / c.given) * 100)}%` : "");
const COLUMNS: [keyof typeof NONE, string][] = [["given", "Asked for"], ["done", "Done"], ["later", "Later"], ["no", "Not for us"], ["up", "Useful"], ["down", "Not useful"]];
export function AdminCritics() {
  const { data, error } = useData("admin.critics", {}, 60_000);
  if (!data) return error ? <Notice text={error.message} /> : <Waiting text="Adding up the points" />;
  const rows = [...CRITICS.map((c) => ({ id: c.id as string, name: c.name, title: c.title })), { id: "own", name: "Teams’ own critics", title: "All of them together" }].map((c) => ({ ...c, n: data.find((d) => d.critic === c.id) ?? { ...NONE, critic: c.id } }));
  return (
    <section className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-card border border-line-2 bg-surface" tabIndex={0} role="region" aria-label="Points of each critic">
        <table className="w-full min-w-[640px] text-left tabular-nums">
          <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th scope="col" className="px-4 py-2.5 font-medium">Critic</th>{COLUMNS.map(([k, name]) => <th key={k} scope="col" className="px-3 py-2.5 text-right font-medium">{name}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{rows.map((r) => <tr key={r.id}><th scope="row" className="px-4 py-2.5 font-normal"><span className="flex items-center gap-3"><CriticFace id={r.id} size={32} /><span className="min-w-0"><span className="block font-medium">{r.name}</span><span className="block text-meta text-fg-2">{r.title}</span></span></span></th>{COLUMNS.map(([k]) => <td key={k} className="px-3 py-2.5 text-right">{whole(r.n[k])}{k === "done" && share(r.n) && <span className="block text-meta text-fg-2">{share(r.n)}</span>}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <p className="text-pretty text-meta text-fg-2">Asked for counts changes in finished reviews. A review from before this was counted joins when somebody first settles or rates a point of it. Deleting a review leaves the numbers as they are.</p>
    </section>
  );
}
