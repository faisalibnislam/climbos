"use client";
// Fix and test again: from a finding about an email's subject line or preview, climbOS writes two options. The person edits them,
// then the original and the options are tested as one comparison, read by the same people in the same inbox.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DOLLAR } from "@climbos/cloud/money";
import { chatApp, type Finding, type Run } from "@climbos/engine";
import { call, Problem, refresh, useAct, type Answer } from "@/lib/call";
import { money } from "@/lib/format";
import { canRewrite, charCount, HIDDEN, MIN_LIMIT, MOST_PREVIEW, MOST_SUBJECT, oneLine, same } from "@/lib/subject-lines";
import { Button, Field, Icon, Notice, Sheet, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";

type Got = Answer<"tests.subjectOptions">;
type Draft = { subject: string; preview: string };
type Part = "subject" | "preview";
const LETTERS = ["A", "B"], SIDES = ["", "", "two", "three"];
const usd = (dollars: number) => money(Math.round(dollars * DOLLAR));

/** What stops an option from being tested, in the words the person reads, or null. `other` is the option before it. */
export function optionTrouble(o: Draft, part: Part, original: Draft, other?: Draft): string | null {
  const subject = oneLine(o.subject), preview = oneLine(o.preview);
  if (!subject) return "Type a subject line.";
  if (charCount(subject) > MOST_SUBJECT) return `Keep the subject line to ${MOST_SUBJECT} characters.`;
  if (charCount(preview) > MOST_PREVIEW) return `Keep the preview to ${MOST_PREVIEW} characters.`;
  if (HIDDEN.test(subject) || HIDDEN.test(preview)) return "Take out the hidden character, such as one that turns text the other way.";
  if (part === "preview" && !preview) return "Type a preview.";
  if (part === "preview" ? same(preview, original.preview) : same(subject, original.subject)) return part === "preview" ? "Change the preview." : "Change the subject line.";
  if (other && same(subject, oneLine(other.subject)) && same(preview, oneLine(other.preview))) return "Make the two options different.";
  return null;
}

/** "Fix and test again" under a finding about the subject line or preview of a finished email test. Members and up. `run` is the finished report's. */
export function FixAgainButton({ run, uuid, finding }: { run: Run; uuid: string; finding: Finding }) {
  const { role } = useApp(), [open, setOpen] = useState(false);
  if (!spends(role) || !canRewrite(run, finding)) return null;
  return <div className="pt-1"><Button size="small" icon="pen" onClick={() => setOpen(true)}>Fix and test again</Button>{open && <FixAgain uuid={uuid} finding={finding} chat={chatApp(run.setup.visitorModel)} onClose={() => setOpen(false)} />}</div>;
}

/** Writes the options as soon as it opens, then starts the comparison and goes to it. `chat` is the chat app that made the report, if one did. */
export function FixAgain({ uuid, finding, chat, onClose }: { uuid: string; finding: Finding; chat?: string | null; onClose: () => void }) {
  const { team } = useApp(), router = useRouter(), [got, setGot] = useState<Got | null>(null), [drafts, setDrafts] = useState<Draft[]>([]), [failed, setFailed] = useState<string | null>(null);
  const { busy, error, act } = useAct(), asked = useRef<AbortController | null>(null), part: Part = finding.part === "preview" ? "preview" : "subject";
  const write = () => {
    const stop = new AbortController();
    asked.current = stop; setFailed(null); setGot(null);
    call("tests.subjectOptions", { team, uuid, finding: finding.id }, stop.signal).then((g) => {
      if (stop.signal.aborted) return;
      setGot(g); setDrafts(g.options.map(({ subject, preview }) => ({ subject, preview })));
    }, (e: unknown) => { if (!stop.signal.aborted) setFailed(e instanceof Problem ? e.message : "climbOS couldn’t write subject lines. Try again."); });
  };
  // Once per opening, even when React runs effects twice while developing: writing options costs credit.
  useEffect(() => { if (!asked.current) write(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { asked.current?.abort(); onClose(); };
  const ready = startable(got, drafts, part);
  const start = () => act(async () => {
    const r = await call("tests.compareSubjects", { team, uuid, finding: finding.id, options: drafts.map((d) => ({ subject: oneLine(d.subject), preview: oneLine(d.preview) })), credit: Boolean(chat) });
    refresh("runs.list"); router.push(`/app/compare/${r.pair ?? r.uuid}`);
  });
  return (
    <Sheet open title="Fix and test again" width="max-w-[560px]" onClose={close} onSubmit={() => { if (ready && !busy) void start(); }}
      footer={<FixAgainFooter ready={ready} busy={busy} failed={Boolean(failed)} onCancel={close} onRetry={write} />}>
      {(got || !failed) && <FixAgainView part={part} got={got} drafts={drafts} busy={busy} chat={chat} edit={(n, d) => setDrafts((all) => all.map((x, i) => (i === n ? { ...x, ...d } : x)))} />}
      {(failed ?? error) && <div className="mt-4"><Notice text={(failed ?? error)!} /></div>}
    </Sheet>
  );
}
/** Whether the comparison can start: the options are written, every one can be tested, and the limit splits between the sides. */
export const startable = (got: Got | null, drafts: Draft[], part: Part) => Boolean(got && !got.limit.low && drafts.length && drafts.every((d, n) => !optionTrouble(d, part, got.original, drafts[n - 1])));
export function FixAgainFooter({ ready, busy, failed, onCancel, onRetry }: { ready: boolean; busy: boolean; failed: boolean; onCancel: () => void; onRetry: () => void }) {
  return <><Button onClick={onCancel}>Cancel</Button>{failed ? <Button kind="primary" onClick={onRetry}>Try again</Button> : <Button kind="primary" type="submit" disabled={!ready || busy}>{busy ? "Starting…" : "Start"}</Button>}</>;
}

/** The dialog's body: a progress bar until the options come, then the original and each option to edit. */
export function FixAgainView({ part, got, drafts, edit, busy, chat }: { part: Part; got: Got | null; drafts: Draft[]; edit: (n: number, d: Partial<Draft>) => void; busy: boolean; chat?: string | null }) {
  if (!got) return <Waiting text="Writing two subject lines" />;
  const sides = drafts.length + 1;
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1">
        <h3 className="text-section-title">Original</h3>
        <p className="font-medium [overflow-wrap:anywhere]">{got.original.subject}</p>
        {got.original.preview && <p className="text-fg-2 [overflow-wrap:anywhere]">{got.original.preview}</p>}
      </section>
      {drafts.map((d, n) => {
        const trouble = optionTrouble(d, part, got.original, drafts[n - 1]), why = got.options[n]?.why;
        return (
          <section key={n} className="flex flex-col gap-2.5 border-t border-line-2 pt-5">
            <h3 className="text-section-title">Option {LETTERS[n]}</h3>
            <Line label="Subject line" value={d.subject} most={MOST_SUBJECT} onChange={(subject) => edit(n, { subject })} />
            <Line label="Preview" value={d.preview} most={MOST_PREVIEW} onChange={(preview) => edit(n, { preview })} />
            {trouble ? <p className="flex items-start gap-1.5 text-meta text-red"><Icon name="circle-exclamation" size={14} className="mt-px shrink-0" />{trouble}</p> : why && <p className="text-meta text-fg-2">{why}</p>}
          </section>
        );
      })}
      <div className="flex flex-col gap-1 border-t border-line-2 pt-5">
        <p>The same {got.people} people read {sides > 2 ? "all three" : "both"}, in the same inbox. About {usd(got.estimate)}.</p>
        <p className="text-meta text-fg-2">Each can spend up to {usd(got.limit.each)} of this test’s {usd(got.limit.total)} limit.{chat ? ` ${chat} made this report, so these run on the team’s credit.` : ""}</p>
      </div>
      {got.limit.low && <Notice tone="amber" text={`This test’s spending limit of ${usd(got.limit.total)} is too low for ${SIDES[sides]} versions. Each needs at least ${usd(MIN_LIMIT)}.`} />}
      {busy && <Waiting text={`Starting ${sides > 2 ? "the three tests" : "both tests"}`} />}
    </div>
  );
}
/** A labelled one-line field with how many characters are left. */
function Line({ label, value, most, onChange }: { label: string; value: string; most: number; onChange: (v: string) => void }) {
  const left = most - charCount(oneLine(value));
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3"><span className="font-medium">{label}</span><span className={`text-meta tabular-nums ${left < 0 ? "text-red" : "text-fg-3"}`}>{left}</span></span>
      <Field label={label} value={value} onChange={onChange} />
    </label>
  );
}
