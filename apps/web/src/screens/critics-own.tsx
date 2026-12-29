"use client";
// Marketing critics that a team makes: a card for each, and the sheet that makes or changes one.
import { OWN_MOST, ownLack, tidyOwn, type OwnCritic, type OwnWords } from "@climbos/engine";
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { Button, Confirm, Field, IconButton, Menu, Notice, Sheet, TextArea, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CastProvider, CriticFace } from "./critics-cast";
import { Count } from "./new-test-parts";

/** The team's own critics. Undefined until they are here. */
export function useOwn() { const { team } = useApp(); return useData("ownCritics.list", { team }, 60_000); }
const BLANK: OwnWords = { name: "", title: "", lens: "", asks: ["", ""], holds: "" };

function Edit({ critic, others, onClose }: { critic: OwnCritic | null; others: string[]; onClose: () => void }) {
  const { team } = useApp(), [c, setC] = useState<OwnWords>(critic ? { name: critic.name, title: critic.title, lens: critic.lens, asks: critic.asks, holds: critic.holds } : BLANK), [tried, setTried] = useState(false), { busy, error, setError, act } = useAct(), set = (part: Partial<OwnWords>) => { setError(null); setC((x) => ({ ...x, ...part })); }, tidy = tidyOwn(c), lack = ownLack(tidy, others);
  const save = () => { setTried(true); if (lack || busy) return; void act(async () => { await call("ownCritics.save", { team, ...(critic ? { id: critic.id } : {}), ...tidy }); refresh("ownCritics.list"); onClose(); }); };
  return (
    <Sheet open title={critic ? `Change ${critic.name}` : "New critic"} onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy}>{busy ? "Saving…" : critic ? "Save" : "Add critic"}</Button></>}>
      <div className="flex flex-col gap-4">
        <p className="text-pretty text-fg-2">Describe a point of view, such as your support team’s or your most careful customer’s.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5"><h3 className="font-medium">Name</h3><Field focus label="Name" placeholder="Priya Shah" maxLength={OWN_MOST.name} value={c.name} onChange={(name) => set({ name })} /></div>
          <div className="flex flex-col gap-1.5"><h3 className="font-medium">Field</h3><Field label="Field" placeholder="Customer support" maxLength={OWN_MOST.title} value={c.title} onChange={(title) => set({ title })} /></div>
        </div>
        <div className="flex flex-col gap-1.5"><h3 className="font-medium">What they look at</h3><Field label="What they look at" placeholder="Whether this will bring us questions" maxLength={OWN_MOST.lens} value={c.lens} onChange={(lens) => set({ lens })} /></div>
        <div className="flex flex-col gap-1.5"><h3 className="font-medium">What they ask <span className="font-normal text-fg-2">Two to four things</span></h3>
          {c.asks.map((a, n) => <div key={n} className="flex items-center gap-2"><Field label={`Question ${n + 1}`} placeholder={["What will people write to us about?", "Is it clear what happens after they pay?"][n] ?? ""} maxLength={OWN_MOST.ask} value={a} onChange={(x) => set({ asks: c.asks.map((y, k) => (k === n ? x : y)) })} />{c.asks.length > OWN_MOST.leastAsks && <IconButton name="xmark" kind="ghost" title={`Remove question ${n + 1}`} onClick={() => set({ asks: c.asks.filter((_, k) => k !== n) })} />}</div>)}
          {c.asks.length < OWN_MOST.asks && <Button size="small" icon="plus" className="w-fit" onClick={() => set({ asks: [...c.asks, ""] })}>Add a question</Button>}</div>
        <div className="flex flex-col gap-1.5"><h3 className="font-medium">What they believe</h3><TextArea label="What they believe" rows={3} placeholder="Every unclear sentence costs us an email." value={c.holds} onChange={(holds) => set({ holds })} />{c.holds.length > OWN_MOST.holds * 0.8 && <div className="flex justify-end"><Count n={c.holds.trim().length} of={OWN_MOST.holds} over={c.holds.trim().length > OWN_MOST.holds} /></div>}</div>
        {(error || (tried && lack)) && <Notice text={error ?? lack!} />}
        <p className="text-meta text-fg-2">They keep to the same rules as the others: every point has proof, and nobody promises results. Names of well-known marketers are refused.</p>
      </div>
    </Sheet>
  );
}
/** Below climbOS's eight: those this team made. */
export function OwnCritics() {
  const { team, role } = useApp(), may = spends(role), { data, error: lost } = useOwn(), [edits, setEdits] = useState<OwnCritic | "new" | null>(null), [drops, setDrops] = useState<OwnCritic | null>(null), { busy, error, act } = useAct(), full = (data?.length ?? 0) >= OWN_MOST.critics;
  if (!may && !data?.length) return null;
  return (
    <section aria-labelledby="own" className="flex flex-col gap-3 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h2 id="own" className="text-section-title">Your own critics</h2><p className="text-pretty text-fg-2">{full ? `A team can have ${OWN_MOST.critics}. Delete one to add another.` : "They sit beside the others in any review. Reviews that are done keep them as they were."}</p></div>{may && <Button icon="plus" disabled={!data || full} onClick={() => setEdits("new")}>New critic</Button>}</div>
      {!data && (lost ? <Notice text={lost.message} /> : <Waiting text="Loading your critics" />)}
      {Boolean(data?.length) && <CastProvider own={data}><div className="grid gap-4 @min-[768px]/page:grid-cols-2">{data!.map((c) => (
        <article key={c.id} className="flex flex-col gap-3 rounded-card bg-surface-2 p-5">
          <div className="flex items-start gap-3"><CriticFace id={c.id} size={56} /><div className="min-w-0 flex-1 break-words"><h3 className="text-title">{c.name}</h3><p className="font-medium">{c.title}</p><p className="text-pretty text-fg-2">{c.lens}</p></div>{may && <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${c.name}`} />} items={[{ title: "Change…", icon: "pen", onClick: () => setEdits(c) }, { title: "Delete…", icon: "trash", danger: true, onClick: () => setDrops(c) }]} />}</div>
          <div><h4 className="font-medium">What they ask</h4><ul className="mt-1 flex list-disc flex-col gap-1 pl-5 marker:text-fg-2">{c.asks.map((a) => <li key={a} className="break-words text-pretty">{a}</li>)}</ul></div>
          <div><h4 className="font-medium">What they believe</h4><p className="break-words text-pretty">{c.holds}</p></div>
        </article>))}</div></CastProvider>}
      {edits && <Edit critic={edits === "new" ? null : edits} others={(data ?? []).filter((c) => c !== edits).map((c) => c.name)} onClose={() => setEdits(null)} />}
      <Confirm open={drops !== null} title={`Delete ${drops?.name ?? "this critic"}?`} text="Nobody on the team can choose them any more. Reviews they sat at stay as they are." busy={busy && "Deleting the critic"} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("ownCritics.remove", { team, id: drops!.id }); refresh("ownCritics.list"); setDrops(null); }) }]} onClose={() => setDrops(null)} />
    </section>
  );
}
