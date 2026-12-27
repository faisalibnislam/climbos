"use client";
// Fix and test again for a social ad or a post: from a finding about its text or headline, climbOS writes two versions of the words. The person
// edits them, then the original and the versions are tested as one comparison, seen by the same viewers in the same feed.
import { graphemes, POST_LIMITS, type Finding } from "@climbos/engine";
import { About, limitSaid, mostSaid } from "@/lib/format";
import { call, refresh, type Answer } from "@/lib/call";
import { playHere } from "@/lib/mac";
import { partOf, tidyWords, wordsTrouble, type PostWords } from "@/lib/post-words";
import { MIN_LIMIT, oneLine } from "@/lib/subject-lines";
import { Button, Field, Icon, Notice, Waiting } from "@/ui/kit";
import { FixAgainSheet, keeper, playedBy, SIDES, type Starting } from "./fix-again-sheet";
import { Labelled } from "./new-test-ad";
import { Count } from "./new-test-parts";
import { CutText } from "./new-test-social";

type Got = Answer<"tests.socialOptions">;
export const writtenTexts = keeper<Got, PostWords>();
/** What the comparison calls the versions, after the original, which is Version A there. */
const VERSIONS = ["Version B", "Version C"];

/** What stops option `n` from being tested, or null. */
const trouble = (got: Got, drafts: PostWords[], n: number, finding: Finding) => wordsTrouble(drafts[n]!, got.original, { feed: got.feed, ad: got.ad, part: partOf(finding, got.ad) }, drafts[n - 1]);
/** Whether the comparison can start: the options are written, every one can be tested, and the limit splits between the sides. */
export const startableSocial = (got: Got | null, drafts: PostWords[], finding: Finding) => Boolean(got && !got.limit.low && drafts.length && drafts.every((_, n) => !trouble(got, drafts, n, finding)));

/** Starts the comparison, forgets the kept options, then goes to it. A start that fails keeps them to try again. */
export async function startSocial(w: Starting<PostWords>, go: (to: string) => void) {
  const r = await call("tests.compareSocial", { team: w.team as never, uuid: w.uuid, finding: w.finding, options: w.drafts.map((d) => tidyWords(d, true)), ...playedBy(w) });
  if (w.by) await playHere(w.team as never, r.uuid).catch(() => undefined); // its page has a button
  writtenTexts.drop(w.team, w.uuid, w.finding);
  refresh("runs.list");
  go(`/app/compare/${r.pair ?? r.uuid}`);
}

/** Writes the options as soon as it opens, then starts the comparison and goes to it. `chat` is the chat app that made the report, if one did. */
export function FixAgainSocial({ uuid, finding, chat, onClose }: { uuid: string; finding: Finding; chat?: string | null; onClose: () => void }) {
  return (
    <FixAgainSheet<Got, PostWords> uuid={uuid} finding={finding.id} what="social" chat={chat} onClose={onClose} width="max-w-[1040px]" kept={writtenTexts} sorry="climbOS couldn’t write new words. Try again."
      ask={(team, signal, more) => call("tests.socialOptions", { team, uuid, finding: finding.id, ...more }, signal)}
      draftsOf={(g) => g.options.map(({ text, headline }) => ({ text, headline }))}
      ready={(got, drafts) => startableSocial(got, drafts, finding)} start={startSocial}>
      {(v) => <SocialOptionsView finding={finding} chat={chat} {...v} />}
    </FixAgainSheet>
  );
}

/** The dialog's body: a progress bar until the options come, then the original and each version side by side. */
export function SocialOptionsView({ finding, got, drafts, edit, busy, chat, by, writeMore }: { finding: Finding; got: Got | null; drafts: PostWords[]; edit: (n: number, d: Partial<PostWords>) => void; busy: boolean; chat?: string | null; /** The chat app that writes and plays them on the person’s own plan. */ by?: string | null; writeMore: () => void }) {
  if (!got) return <Waiting text="Writing two versions of the words" />;
  const sides = drafts.length + 1, limits = POST_LIMITS[got.feed];
  return (
    <div className="flex flex-col gap-5">
      <p className="text-fg-2">climbOS suggests these words. Change them as you like, and check that they are true of your business.</p>
      <div className={`grid gap-5 ${sides > 2 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
        <section className="flex min-w-0 flex-col gap-4">
          <h3 className="text-section-title">Original</h3>
          <Words title="Text" text={got.original.text} of={limits.cut} most={limits.most} />
          {got.ad && <Words title="Headline" text={got.original.headline} of={limits.headline} most={limits.headline} />}
        </section>
        {drafts.map((d, n) => {
          const why = trouble(got, drafts, n, finding), name = VERSIONS[n]!, long = graphemes(oneLine(d.headline));
          return (
            <section key={n} aria-label={name} className="flex min-w-0 flex-col gap-4 border-t border-line-2 pt-5 md:border-t-0 md:pt-0">
              <h3 className="text-section-title">{name}</h3>
              <CutText label="Text" name={`${name} text`} rows={8} value={d.text} limits={limits} onChange={(text) => edit(n, { text })} />
              {got.ad && <Labelled title="Headline" count={long > 0 && <Count n={long} of={limits.headline} over={long > limits.headline} />}><Field label={`${name} headline`} maxLength={300} value={d.headline} onChange={(headline) => edit(n, { headline })} /></Labelled>}
              {why ? <p className="flex items-start gap-1.5 text-meta text-red"><Icon name="circle-exclamation" size={14} className="mt-px shrink-0" />{why}</p> : got.options[n]?.why && <p className="text-meta text-fg-2">{got.options[n]!.why}</p>}
            </section>
          );
        })}
      </div>
      {got.kept && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-2 pt-5"><Button size="small" icon="pen" disabled={busy} onClick={writeMore}>Write two more</Button><p className="text-meta text-fg-2">{by ? "Takes no credits" : `Takes up to ${mostSaid(got.more)}`} and replaces {drafts.length > 1 ? "these two" : "this one"}.</p></div>}
      <div className="flex flex-col gap-1 border-t border-line-2 pt-5">
        <p>The same {got.people} {got.people === 1 ? "viewer sees" : "viewers see"} {sides > 2 ? "all three" : "both"}, {got.shows ? `with the same ${got.shows}, ` : ""}among the same posts. {by ? `${by} plays them on this Mac, one after another.` : `${About(got.estimate)}.`}</p>
        <p className="text-meta text-fg-2">{by ? "It is on your own plan, so no credits are used." : `Each can use up to ${limitSaid(got.limit.each)}, ${limitSaid(got.limit.total)} in all.${chat ? ` ${chat} made this report, so these take the team’s credits.` : ""}`}</p>
      </div>
      {got.limit.low && <Notice tone="amber" text={`This test’s limit is too low for ${SIDES[sides]} versions. Each version needs at least ${limitSaid(MIN_LIMIT)}.`} />}
      {busy && <Waiting text={`Starting ${sides > 2 ? "the three tests" : "both tests"}`} />}
    </div>
  );
}
/** The original's words, to read beside the versions. */
function Words({ title, text, of, most }: { title: string; text: string; of: number; most: number }) {
  const n = graphemes(text);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3"><h4 className="text-ui font-medium">{title}</h4>{n > 0 && <Count n={n} of={of} over={n > most} />}</div>
      {text ? <p dir="auto" className="whitespace-pre-line [overflow-wrap:anywhere]">{text}</p> : <p className="text-fg-2">None</p>}
    </div>
  );
}
