"use client";
// The blanks of a mass email or a document on New test, such as {{first_name}}: what fills each one, a text of one's own for it, and the text as each reader gets it. And the codes of an ad, with what people see there.
import { blanksIn, codesIn, filledIn, isOffice, PDF, takesBlanks, takesCodes, type AdCode, type Blank, type BlankKind, type Persona, type SubjectType } from "@climbos/engine";
import { useState } from "react";
import { byText, fileOf, hasDocForm } from "@/lib/doc-draft";
import { plural } from "@/lib/format";
import { versionsOf } from "@/lib/social-draft";
import { Button, Card, Field, Icon, IconButton, Pad, Row, Waiting } from "@/ui/kit";
import type { Draft, DraftSubject } from "./app";

const SAYS: Record<Exclude<BlankKind, "own">, string> = {
  name: "each reader’s full name", first: "each reader’s first name", last: "each reader’s last name", company: "a made-up company each reader works for", job: "each reader’s job",
  city: "where each reader lives", country: "each reader’s country", industry: "each reader’s line of work", sender: "the sender’s name",
};
/** What one person writes to another, where a blank that isn't the reader's is the same for all who read it. */
const WRITTEN: readonly SubjectType[] = ["application", "message", "invitation"];
/** A text as people read it: without the code of an HTML email. */
const shown = (t: string) => (/<[a-z!][^>]*>/i.test(t) ? t.replace(/<(style|script|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, "").replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*/g, "\n\n").trim() : t);
/** The file whose blanks matter: of a document, unless its text is pasted. Its lines come from lib/file-lines.ts. */
const paperOf = (s: DraftSubject | undefined) => (s && takesBlanks(s.type) ? fileOf(s) : undefined);
/** Everything typed that readers see, and of a file the lines that have a blank. A document's name is only for the report. */
export const wordsOfDraft = (s: DraftSubject) => hasDocForm(s.type) ? (byText(s) ? [shown(s.text)] : paperOf(s)?.lines ?? []).filter((t) => t.trim()) : [s.title, s.fields?.preview ?? "", shown(s.text)].filter((t) => t.trim());
export const blanksOf = (s: DraftSubject | undefined): Blank[] => (s && takesBlanks(s.type) ? (blanksIn(paperOf(s) ? wordsOfDraft(s).join("\n\n") : wordsOfDraft(s), s.type)) : []);
/** Every code of an ad that Google or Meta fills in when it shows it, in all its versions. */
export const codesOf = (d: Draft): AdCode[] => (d.subject && takesCodes(d.subject.type) ? [...new Map([d.subject, ...versionsOf(d)].flatMap((s) => codesIn({ type: s.type, text: s.text, fields: s.fields ?? {} })).map((c) => [c.raw, c])).values()] : []);
/** What goes along with the start: how the blanks are filled, when the person changed anything. */
export function fillsOf(d: Draft): { off?: true; all?: Record<string, string> } | undefined {
  const blanks = [...blanksOf(d.subject), ...codesOf(d)], file = paperOf(d.subject);
  // A PDF's are never filled in, and a file that wasn't read here may have some all the same.
  if (file?.mime === PDF || (!blanks.length && !(file && isOffice(file.mime) && !file.lines))) return undefined;
  // An ad's codes are never shown as they are.
  if (d.blanks?.off && !takesCodes(d.subject?.type)) return { off: true };
  const all = Object.fromEntries(blanks.flatMap((b) => { const v = d.blanks?.all[b.raw]?.trim(); return v ? [[b.raw, v]] : []; }));
  return Object.keys(all).length ? { all } : undefined;
}
/** A text in pieces, with those that were filled in for this reader marked. One that a line is still to be written for says so. */
export function pieces(text: string, type: SubjectType, p: Persona, all: Record<string, string>, sender?: string): { text: string; mark?: "filled" | "later" }[] {
  return filledIn(text, p, { fills: { all }, sender, type }).map((x) => (!x.blank ? { text: x.text } : x.open ? { text: x.blank.kind === "sender" ? "the sender’s name" : type === "cv" ? `${x.text}, still to be typed` : `a line for ${p.name.split(" ")[0]}`, mark: "later" as const } : { text: x.text, mark: "filled" as const }));
}

/** What people see for each code in an ad. The person can say it better, and has to where only the network knows. */
function CodesCard({ codes, d, set }: { codes: AdCode[]; d: Draft; set: (part: Partial<Draft>) => void }) {
  const all = d.blanks?.all ?? {}, by = d.subject!.type === "searchAd" ? "Google fills these in when it shows the ad." : "The ad network fills these in when it shows the ad.";
  return (
    <Card title={`${plural(codes.length, "code")} found`} note={`${by} People in the test see what you type here, or the stand-in.`}>
      {codes.map((c) => (
        <div key={c.raw} className="grid items-center gap-x-4 gap-y-1 px-4 py-2 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]"><code className="break-words text-meta">{c.raw}</code>
          <Field label={`What people see for ${c.raw}`} placeholder={c.shown === null ? "Type what people see there" : c.shown || "Left out"} maxLength={300} value={all[c.raw] ?? ""} onChange={(v) => set({ blanks: { ...d.blanks, all: { ...all, [c.raw]: v } } })} /></div>
      ))}
    </Card>
  );
}

/** Blanks that people see as they are, and why. */
const Left = ({ blanks, note }: { blanks: Blank[]; note: string }) => <Card title={`${plural(blanks.length, "blank")} found`} note={note}>{blanks.map((b) => <div key={b.raw} className="break-words px-4 py-2"><code className="text-meta">{b.raw}</code></div>)}</Card>;

export function BlanksCard({ d, set, people, old = false }: { d: Draft; set: (part: Partial<Draft>) => void; /** Who gets it, as far as is known. */ people: Persona[]; /** It plays in a climbOS app from before files were filled in. */ old?: boolean }) {
  const s = d.subject!, blanks = blanksOf(s), [open, setOpen] = useState(false), [at, setAt] = useState(0), all = d.blanks?.all ?? {}, off = d.blanks?.off === true, sender = s.fields?.fromName?.trim() || undefined;
  const codes = codesOf(d);
  if (codes.length) return <CodesCard codes={codes} d={d} set={set} />;
  const file = paperOf(s), instead = s.type === "deck" ? "PowerPoint" : "Word", change = (part: Partial<NonNullable<Draft["blanks"]>>) => set({ blanks: { all, ...d.blanks, ...part } });
  const leave = <Button size="small" type="button" onClick={() => change({ off: !off })}>{off ? "Fill them in" : "Leave them blank"}</Button>;
  if (file?.reading) return <Waiting text="Looking for blanks in the file" />;
  if (file?.mime === PDF) return blanks.length ? <Left blanks={blanks} note={`A PDF keeps these as they are. Add the ${instead} file to fill them in.`} /> : file.lines ? null : <p className="text-meta text-fg-2">A PDF keeps blanks such as [Name]. Add the {instead} file to fill them in.</p>;
  if (file && old && (blanks.length || (isOffice(file.mime) && !file.lines))) return blanks.length ? <Left blanks={blanks} note="This climbOS app keeps these as they are. Update it to fill them in." /> : <p className="text-meta text-fg-2">This climbOS app keeps blanks such as [Name]. Update it to fill them in.</p>;
  if (file && isOffice(file.mime) && !file.lines) return <Card title="Blanks in the file" action={leave}><Row title={off ? "Readers see any blanks as they are" : "Filled in for each reader"} note={off ? "They will probably mind." : "Any blanks, such as [Name], are found when the test starts."} /></Card>;
  if (!blanks.length) return null;
  const typed = Object.fromEntries(Object.entries(all).filter(([, v]) => v.trim())), who = people[at % Math.max(1, people.length)];
  const mine = (b: Blank) => b.kind === "own" || (b.kind === "sender" && !sender), found = new Set(blanks.map((b) => b.raw)).size, cv = s.type === "cv";
  /** One mark can be the reader's in one place and the writer's in another. Then each has a line, and what is typed goes only where it is the writer's. */
  const rows = blanks.filter((b, n) => !mine(b) || blanks.findIndex((x) => x.raw === b.raw && mine(x)) === n), both = (b: Blank) => blanks.some((x) => x.raw === b.raw && !mine(x));
  const says = (b: Blank) => (mine(b) && both(b) ? `Where it isn’t the reader’s: type ${b.kind === "sender" ? "the sender’s name" : "what it is"}` : cv ? "Type yours, or it is made up" : b.kind === "own" ? (WRITTEN.includes(s.type) ? "Type it, or it is written for you" : "Written for each reader, or type your own") : b.kind === "sender" && !sender ? "Type the sender’s name, or it is written for you" : `${SAYS[b.kind as Exclude<BlankKind, "own">]}${b.fallback ? `, or “${b.fallback}”` : ""}`);
  return (
    <Card title={`${plural(found, "blank")} found`} note={off ? "Readers see the blanks as they are, and will probably mind." : cv ? `These are about you, so type them.${file ? " Your file isn’t changed." : ""}` : file ? "Filled in for each reader. Your file isn’t changed." : "Filled in for each reader, as a sending tool would when you send it."} action={leave}>
      {!off && rows.map((b) => {
        const own = mine(b);
        return <div key={`${b.kind} ${b.raw}`} className="grid items-center gap-x-4 gap-y-1 px-4 py-2 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]"><code className="break-words text-meta">{b.raw}</code>
          {own ? <Field label={`What to put for ${b.raw}`} placeholder={says(b)} maxLength={300} value={all[b.raw] ?? ""} onChange={(v) => change({ all: { ...all, [b.raw]: v } })} /> : <span className="text-fg-2">{says(b)}</span>}</div>;
      })}
      {!off && who && <Row title={open ? <>As <span className="font-medium">{who.name}</span> gets it</> : <span className="text-fg-2">See what a reader gets</span>}>
        {open && people.length > 1 && <><IconButton name="chevron-left" title="Reader before" type="button" onClick={() => setAt((at + people.length - 1) % people.length)} /><IconButton name="chevron-right" title="Next reader" type="button" onClick={() => setAt((at + 1) % people.length)} /></>}
        <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="eye" size={13} />{open ? "Close" : "Preview"}</Button>
      </Row>}
      {!off && who && open && <Pad className="flex flex-col gap-3" >
        <div aria-live="polite" className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-4">{wordsOfDraft(s).map((t, n) => <p key={n} className={n === 0 && s.title.trim() && !hasDocForm(s.type) ? "mb-3 font-semibold" : "mb-3 last:mb-0"}>{pieces(t, s.type, who, typed, sender).map((x, i) => (x.mark ? <mark key={i} className={x.mark === "filled" ? "rounded-tiny bg-lime-soft px-0.5 text-fg" : "rounded-tiny bg-hover px-0.5 italic text-fg-2"}>{x.text}</mark> : x.text))}</p>)}</div>
        {file && <p className="text-meta text-fg-2">The lines of your file that have a blank.</p>}
        {blanks.some((b) => b.kind === "own" && !b.fallback && !typed[b.raw]) && <p className="text-meta text-fg-2">{cv ? "What you don’t type is made up when the test starts. Type at least your name and your employers." : "Lines only you could know are written for each reader when the test starts, from your text and who they are."}</p>}
      </Pad>}
    </Card>
  );
}
