"use client";
// Fix and test again for a search ad: from a finding about its headlines or descriptions, climbOS writes two sets of them. The person edits
// them, then the original and the options are tested as one comparison, met by the same searchers among the same other results.
import { AD_LIMITS, adLength, type Finding } from "@climbos/engine";
import { About, limitSaid, mostSaid } from "@/lib/format";
import { adLines, adTrouble } from "@/lib/ad-lines";
import { call, refresh, type Answer } from "@/lib/call";
import { playHere } from "@/lib/mac";
import { MIN_LIMIT } from "@/lib/subject-lines";
import { Button, Icon, Notice, Waiting } from "@/ui/kit";
import { FixAgainSheet, keeper, LETTERS, playedBy, SIDES, type Starting } from "./fix-again-sheet";
import { LinesField } from "./new-test-ad";

type Got = Answer<"tests.adOptions">;
/** An option as it is typed: one headline or description per line. */
type Draft = { headlines: string; descriptions: string };
type Part = "headline" | "description";
export const writtenAds = keeper<Got, Draft>();

const typed = (d: Draft) => ({ headlines: [d.headlines], descriptions: [d.descriptions] });
/** What stops option `n` from being tested, or null. */
const trouble = (got: Got, drafts: Draft[], n: number, part: Part) => adTrouble(typed(drafts[n]!), got.original, part, n ? typed(drafts[n - 1]!) : undefined);
/** Whether the comparison can start: the options are written, every one can be tested, and the limit splits between the sides. */
export const startableAd = (got: Got | null, drafts: Draft[], part: Part) => Boolean(got && !got.limit.low && drafts.length && drafts.every((_, n) => !trouble(got, drafts, n, part)));

/** Starts the comparison, forgets the kept options, then goes to it. A start that fails keeps them to try again. */
export async function startAds(w: Starting<Draft>, go: (to: string) => void) {
  const r = await call("tests.compareAds", { team: w.team as never, uuid: w.uuid, finding: w.finding, options: w.drafts.map((d) => ({ headlines: adLines([d.headlines]), descriptions: adLines([d.descriptions]) })), ...playedBy(w) });
  if (w.by) await playHere(w.team as never, r.uuid).catch(() => undefined); // its page has a button
  writtenAds.drop(w.team, w.uuid, w.finding);
  refresh("runs.list");
  go(`/app/compare/${r.pair ?? r.uuid}`);
}

/** Writes the options as soon as it opens, then starts the comparison and goes to it. `chat` is the chat app that made the report, if one did. */
export function FixAgainAd({ uuid, finding, chat, onClose }: { uuid: string; finding: Finding; chat?: string | null; onClose: () => void }) {
  const part: Part = finding.part === "description" ? "description" : "headline";
  return (
    <FixAgainSheet<Got, Draft> uuid={uuid} finding={finding.id} what="ad" chat={chat} onClose={onClose} width="max-w-[1040px]" kept={writtenAds} sorry="climbOS couldn’t write new headlines. Try again."
      ask={(team, signal, more) => call("tests.adOptions", { team, uuid, finding: finding.id, ...more }, signal)}
      draftsOf={(g) => g.options.map((o) => ({ headlines: o.headlines.join("\n"), descriptions: o.descriptions.join("\n") }))}
      ready={(got, drafts) => startableAd(got, drafts, part)} start={startAds}>
      {(v) => <AdOptionsView part={part} chat={chat} {...v} />}
    </FixAgainSheet>
  );
}

/** The dialog's body: a progress bar until the options come, then the original and each option side by side. */
export function AdOptionsView({ part, got, drafts, edit, busy, chat, by, writeMore }: { part: Part; got: Got | null; drafts: Draft[]; edit: (n: number, d: Partial<Draft>) => void; busy: boolean; chat?: string | null; /** The chat app that writes and plays them on the person’s own plan. */ by?: string | null; writeMore: () => void }) {
  if (!got) return <Waiting text={`Writing two sets of ${part}s`} />;
  const sides = drafts.length + 1;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-fg-2">Check that every line is true of your business.</p>
      <div className={`grid gap-5 ${sides > 2 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
        <section className="flex min-w-0 flex-col gap-4">
          <h3 className="text-section-title">Original</h3>
          <Lines title="Headlines" lines={got.original.headlines} limit={AD_LIMITS.headline} />
          <Lines title="Descriptions" lines={got.original.descriptions} limit={AD_LIMITS.description} />
        </section>
        {drafts.map((d, n) => {
          const why = trouble(got, drafts, n, part), name = `Option ${LETTERS[n]}`;
          return (
            <section key={n} className="flex min-w-0 flex-col gap-4 border-t border-line-2 pt-5 md:border-t-0 md:pt-0">
              <h3 className="text-section-title">{name}</h3>
              <LinesField label={`${name} headlines`} title="Headlines" limit={AD_LIMITS.headline} most={AD_LIMITS.headlines[1]} value={d.headlines} onChange={(headlines) => edit(n, { headlines })} />
              <LinesField label={`${name} descriptions`} title="Descriptions" limit={AD_LIMITS.description} most={AD_LIMITS.descriptions[1]} value={d.descriptions} onChange={(descriptions) => edit(n, { descriptions })} />
              {why ? <p className="flex items-start gap-1.5 text-meta text-red"><Icon name="circle-exclamation" size={14} className="mt-px shrink-0" />{why}</p> : got.options[n]?.why && <p className="text-meta text-fg-2">{got.options[n]!.why}</p>}
            </section>
          );
        })}
      </div>
      {got.kept && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-2 pt-5"><Button size="small" icon="pen" disabled={busy} onClick={writeMore}>Write two more</Button><p className="text-meta text-fg-2">{by ? "Takes no credits" : `Takes up to ${mostSaid(got.more)}`} and replaces {drafts.length > 1 ? "these two" : "this one"}.</p></div>}
      <div className="flex flex-col gap-1 border-t border-line-2 pt-5">
        <p>The same {got.people} searchers see {sides > 2 ? "all three" : "both"}, among the same other results. {by ? `${by} plays them on this Mac, one after another.` : `${About(got.estimate)}.`}</p>
        <p className="text-meta text-fg-2">{by ? "It is on your own plan, so no credits are used." : `Each can use up to ${limitSaid(got.limit.each)}, ${limitSaid(got.limit.total)} in all.${chat ? ` ${chat} made this report, so these take the team’s credits.` : ""}`}</p>
      </div>
      {got.note && <Notice tone="amber" text={`${got.note}${got.page && !by ? ` Writing it costs up to ${limitSaid(got.page)}, which is in the amounts above.` : ""}`} />}
      {got.limit.low && <Notice tone="amber" text={`This test’s limit is too low for ${SIDES[sides]} versions. Each version needs at least ${limitSaid(MIN_LIMIT)}.`} />}
      {busy && <Waiting text={`Starting ${sides > 2 ? "the three tests" : "both tests"}`} />}
    </div>
  );
}
/** The original's words, to read beside the options. */
function Lines({ title, lines, limit }: { title: string; lines: string[]; limit: number }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-ui font-medium">{title}</h4>
      <ul className="flex flex-col gap-1">{lines.map((t, n) => <li key={n} className="flex items-baseline justify-between gap-3"><span dir="auto" className="min-w-0 [overflow-wrap:anywhere]">{t}</span><span className={`shrink-0 text-meta tabular-nums ${adLength(t) > limit ? "text-red" : "text-fg-2"}`}>{adLength(t)}/{limit}</span></li>)}</ul>
    </div>
  );
}
