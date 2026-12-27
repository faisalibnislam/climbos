"use client";
// Two problems that are the same: joined into one, and separated again.
import { useState } from "react";
import { title } from "@climbos/engine";
import { alike, LIKELY, likeliest } from "@/lib/alike";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural } from "@/lib/format";
import { Button, cx, Notice, Search, Sheet, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Problem = Answer<"problems.list">[number];
const reread = () => refresh("problems.list", "projects.list");
/** With more than this many there is a search. */
const MANY = 8;

/** Asks which problem this one is. The likeliest come first, and nothing is chosen for the person. */
export function SameAs({ p, onClose }: { p: Problem; onClose: () => void }) {
  const { team } = useApp(), { data, error: lost } = useData("problems.list", { team }), { busy, error, act } = useAct(), [to, setTo] = useState<string | null>(null), [find, setFind] = useState("");
  const all = data ? likeliest(p, data.filter((x) => x.host === p.host && x.state === "open")) : [], text = find.trim().toLowerCase(), found = text ? all.filter((x) => x.title.toLowerCase().includes(text)) : all, one = all.find((x) => x.key === to);
  const join = () => act(async () => { await call("problems.join", { team, key: p.key, into: to! }); reread(); onClose(); });
  return (
    <Sheet open title="The same as which problem?" onClose={onClose} onSubmit={() => { if (one && !busy) void join(); }} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={!one || busy}>{busy ? "Joining…" : "Join them"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p><span className="font-medium">“{p.title}”</span> joins the one you choose. You can separate them again.</p>
        {!data ? (lost ? <Notice text={lost.message} /> : <Waiting text="Loading problems" />) : !all.length ? <p className="text-fg-2">There is no other open problem on this website.</p> : <>
          {all.length > MANY && <Search value={find} onChange={setFind} placeholder="Find a problem" />}
          <div role="radiogroup" aria-label="Problems on this website" className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
            {found.map((x) => <button key={x.key} type="button" role="radio" aria-checked={to === x.key} disabled={busy} onClick={() => setTo(x.key)} className={cx("flex items-start gap-2.5 rounded-control border px-3 py-2.5 text-left", to === x.key ? "border-leaf bg-lime-soft" : "border-line-2 hover:bg-hover")}>
              <span className="min-w-0 flex-1"><span className="block text-pretty font-medium">{x.title}</span><span className="block text-meta text-fg-2">{title("severity", x.severity)}{x.times > 1 ? `, seen in ${x.times} tests` : ""}</span></span>
              {alike(p, x) >= LIKELY && <Tag text="Sounds the same" tone="green" />}
            </button>)}
            {!found.length && <p className="text-fg-2">No problem has these words.</p>}
          </div>
        </>}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

/** What was joined to a problem, each with a way back. */
export function Joined({ p, may }: { p: Problem; may: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct();
  if (!p.joined?.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="font-medium">{plural(p.joined.length, "problem")} joined with it</p>
      <ul className="flex flex-col gap-1">{p.joined.map((j) => <li key={j.key} className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="min-w-0 text-pretty text-fg-2">{j.title}</span>
        {may && <Button size="small" kind="ghost" disabled={busy} aria-label={`Separate ${j.title}`} onClick={() => void act(async () => { await call("problems.separate", { team, key: j.key }); reread(); })}>Separate</Button>}</li>)}</ul>
      {error && <Notice text={error} />}
    </div>
  );
}
