"use client";
// An ad-to-page test on one page: where it stands, how many people got how far, and what those who clicked said on the page.
import { asideNote, journey, journeySteps, KINDS, messageMatch, missingNote, adNotes, title, type Run } from "@climbos/engine";
import { plural } from "@/lib/format";
import { begun, isOver, journeyNow, type JourneySide } from "@/lib/journey";
import { ButtonLink, Card, cx, Meter, Row, Tag, Waiting } from "@/ui/kit";
import { Badge } from "./visitors";

/** One of the two tests: its row, and its run once that is loaded. */
export type JourneyPart = { info: JourneySide & { uuid: string }; run: Run | null };
const RESULT = { pass: { text: "Passed", tone: "green" }, warning: { text: "Could be better", tone: "amber" }, fail: { text: "Problem", tone: "red" }, notChecked: { text: "Not checked", tone: "gray" } } as const;

/** How far one side is. A test that hasn't started shows an empty bar, not the people it was first planned for. */
function Progress({ part, name, one }: { part: JourneyPart; name: string; one: string }) {
  const { status, done, visitors } = part.info, all = done >= visitors && visitors > 0;
  const says = status === "queued" ? (done ? `Waiting for a free spot with ${done} of ${plural(visitors, one)} done` : "Waiting to start") : status === "paused" ? `Paused with ${done} of ${plural(visitors, one)} done` : all ? "Writing the report" : done ? `${done} of ${plural(visitors, one)} done` : "Getting ready";
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4"><h2 className="text-section-title">{name}</h2><p className="tabular-nums text-fg-2">{says}</p></div>
      <Meter value={done} total={visitors} label={`Progress of ${name}`} />
    </div>
  );
}

export function JourneyCard({ ad, page }: { ad: JourneyPart | null; page: JourneyPart | null }) {
  // Nothing is counted until every test that is over has been read, or people would look as if they never finished.
  const loading = ad?.info.status === "finished" && (!ad.run || Boolean(page && isOver(page.info) && !page.run)), read = !loading && ad?.info.status === "finished" ? ad.run : null, j = read && journey(read, page?.run ?? null), now = journeyNow(ad?.info, page?.info, j && read ? { ...j, ad: read } : null, Boolean(page?.run && begun(page.run.visits)));
  if (!now) return null;
  const { state } = now, live = (p: JourneyPart | null) => (p && !isOver(p.info) ? p : null), adLive = live(ad), pageLive = state === "playing" || (state === "alone" && page?.info.status !== "queued") ? live(page) : null;
  // The page's numbers wait until its people are done, so they never count half of them.
  const steps = j ? journeySteps(j).slice(0, page && !isOver(page.info) ? 3 : undefined) : [], over = page && isOver(page.info), gone = j && over ? j.people.filter((p) => p.clicked) : [];
  const match = read && messageMatch(read), notes = [read && adNotes(read).missed, j && over && j.arrived ? missingNote(j) : null, /* The heading says it when they are all who clicked. */ j && j.aside < j.clicked ? asideNote(j) : null].filter(Boolean);
  const link = (p: JourneyPart, name: string) => <ButtonLink href={`/app/tests/${p.info.uuid}`}>{p.info.status === "finished" ? `Full report: ${name}` : `Open the ${name} test`}</ButtonLink>;
  return (
    <div className="flex min-w-0 flex-col gap-6" data-state={state}>
      <div role="status"><p className="text-title text-pretty">{now.text}</p>{now.more && <p className="text-pretty text-fg-2">{now.more}</p>}</div>
      {adLive && <Progress part={adLive} name="The ad test" one="searcher" />}
      {pageLive && <Progress part={pageLive} name="The landing page test" one="visitor" />}
      {steps.length > 0 ? (
        <section className="flex flex-col gap-3" aria-label="From the ad to the page">
          <dl className={cx("grid gap-3", steps.length > 3 ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" : "grid-cols-3")}>
            {steps.map((s) => (
              <div key={s.id} className="flex min-w-0 flex-col gap-1.5 rounded-card border border-line-2 p-4">
                <dt className="text-meta text-fg-2">{s.title}</dt>
                <dd className="mt-auto text-figure tabular-nums">{s.n ?? <span className="text-fg-3">—</span>}{s.id !== "searched" && s.n !== null && <span className="text-meta text-fg-2"> of {s.of}</span>}</dd>
              </div>
            ))}
          </dl>
          {steps.length > 3 && <p className="text-meta text-fg-2">The last three count only the {plural(j!.arrived, "person", "people")} who finished a visit to the page.</p>}
          {notes.map((n) => <p key={n} className="text-meta text-fg-2">{n}</p>)}
        </section>
      ) : loading && <Waiting text="Counting who clicked the ad" />}
      {gone.length > 0 && (
        <Card title="The people who clicked">
          {gone.map((p) => (
            <Row key={p.persona.id} title={<span className="flex min-w-0 items-center gap-2.5"><Badge person={p.persona} size={30} /><span className="font-medium">{p.persona.name}</span></span>}
              note={p.firstWords ? <span className="[overflow-wrap:anywhere]">First words on the page: “{p.firstWords}”</span> : undefined}>
              <span className="text-meta text-fg-2">{p.left ? title("leave", p.left) : p.aside ? "Chose a link under the ad" : "Didn’t finish a visit to the page"}</span>
            </Row>
          ))}
        </Card>
      )}
      {match && <Card title="Does the page keep the ad’s promise?"><Row title={match.title} note={match.detail}><Tag {...RESULT[match.result]} /></Row></Card>}
      <div className="flex flex-wrap gap-2">{ad && link(ad, "ad")}{page && link(page, "landing page")}</div>
      <p className="text-meta text-fg-2">{KINDS.searchAd!.caveat}</p>
    </div>
  );
}
