"use client";
// A whole campaign on one page: where it stands, how many people got how far, each part with its report, and everyone with the place where they stopped.
import { campaign, CAMPAIGN_CAVEAT, campaignMissed, campaignSteps, SIGNED_UP, type Run } from "@climbos/engine";
import { campaignNow, PART_NAMES, partNow, type CampaignSide } from "@/lib/campaign";
import { isOver } from "@/lib/journey";
import { ButtonLink, Card, Meter, Row, Waiting } from "@/ui/kit";
import { Badge } from "./visitors";

/** One of the three tests: its row, and its run once that is loaded. */
export type CampaignPart = { info: CampaignSide & { uuid: string }; run: Run | null };
const LINKS = ["ad", "page", "email"] as const;

/** `open` gives the address of a part's report. */
export function CampaignCard({ ad, page, emails, open }: { ad: CampaignPart | null; page: CampaignPart | null; emails: CampaignPart | null; open: (uuid: string) => string }) {
  const parts = [ad, page, emails], sides = parts.map((p) => p?.info ?? null) as [CampaignSide | null, CampaignSide | null, CampaignSide | null];
  // Nothing is counted until every report that is ready has been read, or people would look as if they never finished.
  const ready = ad?.info.status === "finished", loading = ready && parts.some((p) => p && isOver(p.info) && !p.run), read = ready && !loading ? ad.run : null;
  const c = read && campaign(read, page?.run ?? null, emails?.run ?? null), now = campaignNow(sides, c, read);
  if (!now) return null;
  const missed = c ? campaignMissed(c, page?.run ?? null, emails?.run ?? null) : [];
  return (
    <div className="flex min-w-0 flex-col gap-6" data-state={now.state}>
      <div role="status"><p className="text-title text-pretty">{now.text}</p>{now.more && <p className="text-pretty text-fg-2">{now.more}</p>}</div>
      <Card title="The three parts">
        {parts.map((p, n) => {
          const { text, going } = partNow(sides, n);
          return (
            <Row key={n} title={<span className="font-medium">{PART_NAMES[n]}</span>} note={<><span className="tabular-nums">{text}</span>{going && p && <Meter className="mt-2 max-w-80" value={p.info.done} total={p.info.visitors} label={`Progress of ${PART_NAMES[n]}`} />}</>}>
              {p && <ButtonLink href={open(p.info.uuid)}>{p.info.status === "finished" ? `Open the ${LINKS[n]} report` : `Open the ${LINKS[n]} test`}</ButtonLink>}
            </Row>
          );
        })}
      </Card>
      {c ? (
        <>
          <Card title="From the ad to the last email" note={<div className="flex flex-col gap-1">{missed.map((m) => <p key={m}>{m}</p>)}{c.arrived > 0 && <p>{SIGNED_UP}</p>}<p>{CAMPAIGN_CAVEAT}</p></div>}>
            <dl className="divide-y divide-line">
              {campaignSteps(c).map((s) => (
                <div key={s.title} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2.5 sm:grid-cols-[13rem_minmax(0,1fr)_4.5rem]">
                  <dt className="min-w-0">{s.title}</dt>
                  <dd className="text-right tabular-nums sm:order-last">{s.n === null ? <span className="text-fg-3">—</span> : <><span className="font-medium">{s.n}</span><span className="text-fg-2"> of {s.of}</span></>}</dd>
                  {/* Out of everyone who saw the ad, so the bars narrow the way the campaign does. The figure says out of whom. */}
                  <Meter className="col-span-2 sm:col-span-1" value={s.n ?? 0} total={c.people} />
                </div>
              ))}
            </dl>
          </Card>
          <Card title="How far each person got" note="With their first words where they stopped.">
            {c.rows.map((r) => (
              <Row key={r.persona.id} title={<span className="flex min-w-0 items-center gap-2.5"><Badge person={r.persona} size={30} /><span className="font-medium">{r.persona.name}</span></span>}
                note={r.stopped ? <span className="[overflow-wrap:anywhere]">“{r.stopped}”</span> : undefined}>
                <span className="text-meta text-fg-2">{r.where}</span>
              </Row>
            ))}
          </Card>
        </>
      ) : <>{loading && <Waiting text="Counting how far people got" />}<p className="text-meta text-fg-2">{CAMPAIGN_CAVEAT}</p></>}
    </div>
  );
}
