"use client";
// The blanks of a mass email on New test, such as {{first_name}}: what fills each one, a text of one's own for it, and the email as each reader gets it.
import { blanksIn, fill, takesBlanks, type Blank, type BlankKind, type Persona } from "@climbos/engine";
import { useState } from "react";
import { plural } from "@/lib/format";
import { Button, Card, Field, Icon, IconButton, Pad, Row } from "@/ui/kit";
import type { Draft, DraftSubject } from "./app";

const SAYS: Record<Exclude<BlankKind, "own">, string> = {
  name: "each reader’s full name", first: "each reader’s first name", last: "each reader’s last name", company: "a made-up company each reader works for", job: "each reader’s job",
  city: "where each reader lives", country: "each reader’s country", industry: "each reader’s line of work", sender: "the sender’s name",
};
/** A text as people read it: without the code of an HTML email. */
const shown = (t: string) => (/<[a-z!][^>]*>/i.test(t) ? t.replace(/<(style|script|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, "").replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*/g, "\n\n").trim() : t);
/** Everything typed that readers see. */
export const wordsOfDraft = (s: DraftSubject) => [s.title, s.fields?.preview ?? "", shown(s.text)].filter((t) => t.trim());
export const blanksOf = (s: DraftSubject | undefined): Blank[] => (s && takesBlanks(s.type) ? blanksIn(wordsOfDraft(s).join("\n\n")) : []);
/** What goes along with the start: how the blanks are filled, when the person changed anything. */
export function fillsOf(d: Draft): { off?: true; all?: Record<string, string> } | undefined {
  const blanks = blanksOf(d.subject);
  if (!blanks.length) return undefined;
  if (d.blanks?.off) return { off: true };
  const all = Object.fromEntries(blanks.flatMap((b) => { const v = d.blanks?.all[b.raw]?.trim(); return v ? [[b.raw, v]] : []; }));
  return Object.keys(all).length ? { all } : undefined;
}
/** A text in pieces, with those that were filled in for this reader marked. One that a line is still to be written for says so. */
export function pieces(text: string, blanks: Blank[], p: Persona, all: Record<string, string>, sender?: string): { text: string; mark?: "filled" | "later" }[] {
  if (!blanks.length) return [{ text }];
  const parts = text.split(new RegExp(`(${blanks.map((b) => b.raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`));
  return parts.filter(Boolean).map((t) => {
    // A word before it, since a mark that starts a line can be a label instead of a blank.
    const b = blanks.find((x) => x.raw === t), got = b ? fill(`x ${t}`, p, { fills: { all }, sender }).slice(2) : fill(t, p, { fills: { all }, sender });
    return b ? (got === t ? { text: b.kind === "sender" ? "the sender’s name" : `a line for ${p.name.split(" ")[0]}`, mark: "later" as const } : { text: got, mark: "filled" as const }) : { text: got };
  });
}

export function BlanksCard({ d, set, people }: { d: Draft; set: (part: Partial<Draft>) => void; /** Who gets it, as far as is known. */ people: Persona[] }) {
  const s = d.subject!, blanks = blanksOf(s), [open, setOpen] = useState(false), [at, setAt] = useState(0), all = d.blanks?.all ?? {}, off = d.blanks?.off === true, sender = s.fields?.fromName?.trim() || undefined;
  if (!blanks.length) return null;
  const typed = Object.fromEntries(Object.entries(all).filter(([, v]) => v.trim())), who = people[at % Math.max(1, people.length)], change = (part: Partial<NonNullable<Draft["blanks"]>>) => set({ blanks: { all, ...d.blanks, ...part } });
  const says = (b: Blank) => (b.kind === "sender" && !sender ? "Type the sender’s name, or it is written for you" : `${SAYS[b.kind as Exclude<BlankKind, "own">]}${b.fallback ? `, or “${b.fallback}”` : ""}`);
  return (
    <Card title={`${plural(blanks.length, "blank")} found`} note={off ? "Readers see the blanks as they are, and will probably mind." : "Filled in for each reader, as a sending tool would when you send it."} action={<Button size="small" type="button" onClick={() => change({ off: !off })}>{off ? "Fill them in" : "Leave them blank"}</Button>}>
      {!off && blanks.map((b) => {
        const own = b.kind === "own" || (b.kind === "sender" && !sender);
        return <div key={b.raw} className="grid items-center gap-x-4 gap-y-1 px-4 py-2 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]"><code className="break-words text-meta">{b.raw}</code>
          {own ? <Field label={`What to put for ${b.raw}`} placeholder={b.kind === "own" ? "Written for each reader, or type your own" : says(b)} maxLength={300} value={all[b.raw] ?? ""} onChange={(v) => change({ all: { ...all, [b.raw]: v } })} /> : <span className="text-fg-2">{says(b)}</span>}</div>;
      })}
      {!off && who && <Row title={open ? <>As <span className="font-medium">{who.name}</span> gets it</> : <span className="text-fg-2">See what a reader gets</span>}>
        {open && people.length > 1 && <><IconButton name="chevron-left" title="Reader before" type="button" onClick={() => setAt((at + people.length - 1) % people.length)} /><IconButton name="chevron-right" title="Next reader" type="button" onClick={() => setAt((at + 1) % people.length)} /></>}
        <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="eye" size={13} />{open ? "Close" : "Preview"}</Button>
      </Row>}
      {!off && who && open && <Pad className="flex flex-col gap-3" >
        <div aria-live="polite" className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-4">{wordsOfDraft(s).map((t, n) => <p key={n} className={n === 0 && s.title.trim() ? "mb-3 font-semibold" : "mb-3 last:mb-0"}>{pieces(t, blanks, who, typed, sender).map((x, i) => (x.mark ? <mark key={i} className={x.mark === "filled" ? "rounded-tiny bg-lime-soft px-0.5 text-fg" : "rounded-tiny bg-hover px-0.5 italic text-fg-2"}>{x.text}</mark> : x.text))}</p>)}</div>
        {blanks.some((b) => b.kind === "own" && !b.fallback && !typed[b.raw]) && <p className="text-meta text-fg-2">Lines only you could know are written for each reader when the test starts, from your text and who they are.</p>}
      </Pad>}
    </Card>
  );
}
