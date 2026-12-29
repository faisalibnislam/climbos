"use client";
// New review: what critics may look at besides the thing itself. More pages of the same website, the page that a text or a picture leads to, and rivals. Each is one quiet row until somebody adds to it.
import { addressesIn, hostOf, isPrivate, REVIEW_MOST, shortAddress, webAddress, type Brief } from "@climbos/engine";
import { useState } from "react";
import { useData } from "@/lib/call";
import { Button, Card, Field, IconButton } from "@/ui/kit";
import { useApp } from "./app";
import type { ReviewDraft } from "./critics-new";
import { useSettled } from "./start-parts";

type Has = Pick<ReviewDraft, "kind" | "url" | "pages" | "leadsTo" | "rivals">;
const written = (all: readonly string[]) => all.map((x) => x.trim()).filter(Boolean);
/** The other pages of a draft as it stands, without its empty lines. Only what its kind can have. */
export const besidesOf = (d: Has) => ({ pages: d.kind === "page" ? written(d.pages) : [], leadsTo: d.kind === "text" || d.kind === "picture" ? (d.leadsTo ?? "").trim() : "", rivals: written(d.rivals) });
/** The website under review, as far as one was typed. */
const ownHost = (d: Has) => { const url = webAddress(d.kind === "page" ? d.url : besidesOf(d).leadsTo); return url && hostOf(url); };
function wrong(typed: string, about: "page" | "leadsTo" | "rival", own: string | null): string | null {
  const url = webAddress(typed);
  if (!typed.trim()) return null;
  if (!url) return `“${typed.trim().slice(0, 60)}” isn’t a web address`;
  if (isPrivate(url)) return "Only pages open to the internet can be read";
  if (about === "page" && own && hostOf(url) !== own) return `${shortAddress(url)} isn’t on ${own}`;
  return about === "rival" && own && hostOf(url) === own ? `${own} is your own website` : null;
}
/** The first thing that keeps these addresses from being read, or null. */
export function besidesLack(d: Has): string | null {
  const b = besidesOf(d), own = ownHost(d);
  return [...b.pages.map((x) => wrong(x, "page", own)), wrong(b.leadsTo, "leadsTo", own), ...b.rivals.map((x) => wrong(x, "rival", own))].find(Boolean) ?? null;
}

/** One address with a way to take it out. What is wrong with it is said once the typing has stopped. */
function Address({ label, remove, value, focus, trouble, onChange, onRemove }: { label: string; remove: string; value: string; focus: boolean; trouble: (typed: string) => string | null; onChange: (v: string) => void; onRemove: () => void }) {
  const still = useSettled(value, 900), bad = still === null ? null : trouble(still);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2"><Field label={label} inputMode="url" placeholder="example.com/page" value={value} onChange={onChange} focus={focus} autoCapitalize="none" spellCheck={false} maxLength={REVIEW_MOST.address} aria-invalid={bad ? true : undefined} /><IconButton name="xmark" kind="ghost" title={remove} onClick={onRemove} /></div>
      {bad && <p className="text-meta text-red">{bad}.</p>}
    </div>
  );
}
function Addresses({ title, note, add, name, first = 1, single, most, values, trouble, onChange, children }: { title: string; note: string; /** The button's words. */ add: string; /** What one is called, such as "page". */ name: string; /** The number of the first one. */ first?: number; /** There is only ever one, so it has the row's own name. */ single?: true; most: number; values: string[]; trouble: (typed: string) => string | null; onChange: (v: string[]) => void; /** Beside the button, such as addresses to choose. */ children?: React.ReactNode }) {
  const [added, setAdded] = useState<number | null>(null), called = (n: number) => (single ? title : `${name[0]!.toUpperCase()}${name.slice(1)} ${first + n}`);
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52"><h3>{title}</h3><p className="text-meta text-fg-2">{note}</p></div>
        {values.length < most && <Button size="small" icon="plus" onClick={() => { setAdded(values.length); onChange([...values, ""]); }}>{add}</Button>}
      </div>
      {values.map((v, n) => <Address key={n} label={called(n)} remove={`Remove ${single ? "it" : `${name} ${first + n}`}`} value={v} focus={added === n} trouble={trouble} onChange={(x) => onChange(values.map((y, k) => (k === n ? x : y)))} onRemove={() => { setAdded(null); onChange(values.filter((_, k) => k !== n)); }} />)}
      {values.length < most && children}
    </div>
  );
}
/** Rivals whose address stands in the project's business brief. A name alone is never turned into an address. */
function FromBrief({ home, taken, own, onAdd }: { home: string; taken: string[]; own: string | null; onAdd: (address: string) => void }) {
  const { team } = useApp(), { data } = useData("briefs.get", { team, host: home }), hosts = new Set([...taken.flatMap((x) => { const u = webAddress(x); return u ? [hostOf(u)] : []; }), ...(own ? [own] : []), home]);
  const found = addressesIn((data?.brief as Brief | undefined)?.instead?.text ?? "").filter((x) => { const u = webAddress(x); return u && !isPrivate(u) && !hosts.has(hostOf(u)); }).slice(0, 4);
  return found.length > 0 && <div className="flex flex-wrap items-center gap-2"><span className="text-meta text-fg-2">From your brief</span>{found.map((x) => <Button key={x} size="small" icon="plus" onClick={() => onAdd(x)}>{shortAddress(webAddress(x)!)}</Button>)}</div>;
}
export function Besides({ d, home, set }: { d: Has; /** The project, for what its brief says of rivals. */ home: string | null; set: (part: Partial<Has>) => void }) {
  const own = ownHost(d), leads = d.kind === "text" || d.kind === "picture";
  return (
    <section className="flex flex-col gap-2"><h2 className="text-section-title">What else should they look at? <span className="font-normal text-fg-2">Optional</span></h2>
      <Card>
        {d.kind === "page" && <Addresses title="More pages of this website" note={`Such as the prices behind a home page, up to ${REVIEW_MOST.pages}`} add="Add a page" name="page" first={2} most={REVIEW_MOST.pages} values={d.pages} trouble={(x) => wrong(x, "page", own)} onChange={(pages) => set({ pages })} />}
        {leads && <Addresses title="The page it leads to" note="They check whether it keeps what this promises" add="Add the page" name="page" single most={1} values={d.leadsTo === null ? [] : [d.leadsTo]} trouble={(x) => wrong(x, "leadsTo", own)} onChange={([x]) => set({ leadsTo: x ?? null })} />}
        <Addresses title="Rivals" note={`They compare, and quote what a rival’s page says, up to ${REVIEW_MOST.rivals}`} add="Add a rival" name="rival" most={REVIEW_MOST.rivals} values={d.rivals} trouble={(x) => wrong(x, "rival", own)} onChange={(x) => set({ rivals: x })}>
          {home && <FromBrief key={home} home={home} taken={d.rivals} own={own} onAdd={(x) => set({ rivals: [...written(d.rivals), x] })} />}
        </Addresses>
      </Card>
    </section>
  );
}
