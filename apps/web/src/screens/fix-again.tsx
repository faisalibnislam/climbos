"use client";
// Fix and test again: from a finding about an email's subject line or preview, climbOS writes two options. The person edits them,
// then the original and the options are tested as one comparison, read by the same people in the same inbox.
import { useState } from "react";
import { chatApp, type Finding, type Run } from "@climbos/engine";
import { About, limitSaid, mostSaid } from "@/lib/format";
import { canRewriteAd } from "@/lib/ad-lines";
import { canRewriteSocial } from "@/lib/post-words";
import { call, refresh, type Answer } from "@/lib/call";
import { playHere } from "@/lib/mac";
import { canRewrite, charCount, HIDDEN, MIN_LIMIT, MOST_PREVIEW, MOST_SUBJECT, oneLine, same } from "@/lib/subject-lines";
import { Button, Field, Icon, Notice, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { FixAgainAd } from "./fix-again-ad";
import { FixAgainSocial } from "./fix-again-social";
import { FixAgainSheet, keeper, LETTERS, playedBy, SIDES, type Starting } from "./fix-again-sheet";

export { FixAgainFooter, STUCK_AFTER } from "./fix-again-sheet";

type Got = Answer<"tests.subjectOptions">;
type Draft = { subject: string; preview: string };
type Part = "subject" | "preview";

/** What stops an option from being tested, in the words the person reads, or null. `other` is the option before it. */
export function optionTrouble(o: Draft, part: Part, original: Draft, other?: Draft): string | null {
  const subject = oneLine(o.subject), preview = oneLine(o.preview);
  // As typed: tidying the spaces would turn a byte order mark into a space.
  if (HIDDEN.test(o.subject) || HIDDEN.test(o.preview)) return "Take out the hidden character, such as one that turns text the other way.";
  if (!subject) return "Type a subject line.";
  if (charCount(subject) > MOST_SUBJECT) return `Keep the subject line to ${MOST_SUBJECT} characters.`;
  if (charCount(preview) > MOST_PREVIEW) return `Keep the preview to ${MOST_PREVIEW} characters.`;
  if (part === "preview" && !preview) return "Type a preview.";
  if (part === "preview" ? same(preview, original.preview) : same(subject, original.subject)) return part === "preview" ? "Change the preview." : "Change the subject line.";
  if (other && same(subject, oneLine(other.subject)) && same(preview, oneLine(other.preview))) return "Make the two options different.";
  return null;
}

/** "Fix and test again" under a finding about the subject line or preview of a finished email test, or the words of a search ad, a social ad or a post. Members and up. `run` is the finished report's. */
export function FixAgainButton({ run, uuid, finding }: { run: Run; uuid: string; finding: Finding }) {
  const { role } = useApp(), [open, setOpen] = useState(false), ad = canRewriteAd(run, finding), social = canRewriteSocial(run, finding), Dialog = social ? FixAgainSocial : ad ? FixAgainAd : FixAgain;
  if (!spends(role) || !(social || ad || canRewrite(run, finding))) return null;
  return <div className="pt-1"><Button size="small" icon="pen" onClick={() => setOpen(true)}>Fix and test again</Button>{open && <Dialog uuid={uuid} finding={finding} chat={chatApp(run.setup.visitorModel)} onClose={() => setOpen(false)} />}</div>;
}

/** Subject lines written this session, with the person's edits. */
export const written = keeper<Got, Draft>();

/**
 * Starts the comparison, forgets the kept options and edits, then goes to it. A start that fails keeps them to try again.
 * Opened again within half an hour, the sheet shows the options as they were written, and others can be asked for.
 */
export async function startComparison(w: Starting<Draft>, go: (to: string) => void) {
  const r = await call("tests.compareSubjects", { team: w.team as never, uuid: w.uuid, finding: w.finding, options: w.drafts.map((d) => ({ subject: oneLine(d.subject), preview: oneLine(d.preview) })), ...playedBy(w) });
  if (w.by) await playHere(w.team as never, r.uuid).catch(() => undefined); // its page has a button
  written.drop(w.team, w.uuid, w.finding);
  refresh("runs.list");
  go(`/app/compare/${r.pair ?? r.uuid}`);
}

/** Writes the options as soon as it opens, then starts the comparison and goes to it. `chat` is the chat app that made the report, if one did. */
export function FixAgain({ uuid, finding, chat, onClose }: { uuid: string; finding: Finding; chat?: string | null; onClose: () => void }) {
  const part: Part = finding.part === "preview" ? "preview" : "subject";
  return (
    <FixAgainSheet<Got, Draft> uuid={uuid} finding={finding.id} what="subject" chat={chat} onClose={onClose} width="max-w-[560px]" kept={written} sorry="climbOS couldn’t write subject lines. Try again."
      ask={(team, signal, more) => call("tests.subjectOptions", { team, uuid, finding: finding.id, ...more }, signal)} draftsOf={(g) => g.options.map(({ subject, preview }) => ({ subject, preview }))}
      ready={(got, drafts) => startable(got, drafts, part)} start={startComparison}>
      {(v) => <FixAgainView part={part} chat={chat} {...v} />}
    </FixAgainSheet>
  );
}
/** Whether the comparison can start: the options are written, every one can be tested, and the limit splits between the sides. */
export const startable = (got: Got | null, drafts: Draft[], part: Part) => Boolean(got && !got.limit.low && drafts.length && drafts.every((d, n) => !optionTrouble(d, part, got.original, drafts[n - 1])));
/** The dialog's body: a progress bar until the options come, then the original and each option to edit. */
export function FixAgainView({ part, got, drafts, edit, busy, chat, by, writeMore }: { part: Part; got: Got | null; drafts: Draft[]; edit: (n: number, d: Partial<Draft>) => void; busy: boolean; chat?: string | null; /** The chat app that writes and plays them on the person’s own plan. */ by?: string | null; writeMore: () => void }) {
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
      {got.kept && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-2 pt-5"><Button size="small" icon="pen" disabled={busy} onClick={writeMore}>Write two more</Button><p className="text-meta text-fg-2">{by ? "Takes no credits" : `Takes up to ${mostSaid(got.more)}`} and replaces {drafts.length > 1 ? "these two" : "this one"}.</p></div>}
      <div className="flex flex-col gap-1 border-t border-line-2 pt-5">
        <p>The same {got.people} people read {sides > 2 ? "all three" : "both"}, in the same inbox. {by ? `${by} plays them on this Mac, one after another.` : `${About(got.estimate)}.`}</p>
        <p className="text-meta text-fg-2">{by ? "It is on your own plan, so no credits are used." : `Each can use up to ${limitSaid(got.limit.each)}, ${limitSaid(got.limit.total)} in all.${chat ? ` ${chat} made this report, so these take the team’s credits.` : ""}`}</p>
      </div>
      {got.limit.low && <Notice tone="amber" text={`This test’s limit of ${limitSaid(got.limit.total)} is too low for ${SIDES[sides]} versions. Each needs at least ${limitSaid(MIN_LIMIT)}.`} />}
      {busy && <Waiting text={`Starting ${sides > 2 ? "the three tests" : "both tests"}`} />}
    </div>
  );
}
/** A labelled one-line field with how many characters are left. */
function Line({ label, value, most, onChange }: { label: string; value: string; most: number; onChange: (v: string) => void }) {
  const left = most - charCount(oneLine(value));
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3"><span className="font-medium">{label}</span><span className={`text-meta tabular-nums ${left < 0 ? "text-red" : "text-fg-2"}`}>{left}</span></span>
      <Field label={label} value={value} onChange={onChange} />
    </label>
  );
}
