"use client";

// The table behind "Real visitors and links": p75 LCP, INP, CLS, FCP and TTFB
// from the Chrome UX Report for each site on phones or desktops, whether it
// passes Core Web Vitals, and its Common Crawl link rank. Reads today's
// numbers when they aren't saved yet (with a progress bar: PageSpeed's copy
// of the data can take a minute a site), and follows the one-time download
// of Common Crawl's rank file.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatVital, passesCoreWebVitals, VITAL_LABEL, VITAL_METRICS, vitalRating, type CruxRecord, type CruxRow, type FormFactor, type RankRow, type VitalMetric } from "@climbos/seo/vitals";
import { useActionForm } from "@/components/action-form";
import { IconX } from "@/components/icons";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { Button, Disclosure, ErrorText, inputClass, Segmented, Tooltip } from "@/components/ui";
import { addCompetitor, refreshSiteMetrics, removeCompetitor, siteRankStatus } from "@/app/site-metrics-actions";

export type SiteVitalsRow = { domain: string; own: boolean; crux: CruxRow | null; rank: RankRow | null };
export type TrendPoint = { at: string; lcp: number | null };

const SHORT: Record<VitalMetric, string> = { lcp: "LCP", inp: "INP", cls: "CLS", fcp: "FCP", ttfb: "TTFB" };
const DOT = { good: "bg-leaf", needs_improvement: "bg-amber", poor: "bg-red" } as const;
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${Math.round(v * 100)}%`);

function VitalCell({ metric, record }: { metric: VitalMetric; record: CruxRecord | null }) {
  const m = record?.metrics[metric];
  if (!m || m.p75 === null) return <span className="text-fg-3">–</span>;
  const rating = vitalRating(metric, m.p75);
  return (
    <Tooltip content={`${VITAL_LABEL[metric]}: ${pct(m.good)} good, ${pct(m.needsImprovement)} needs improvement, ${pct(m.poor)} poor`}>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${rating ? DOT[rating] : "bg-fg-3"}`} />
        <span className="tnum">{formatVital(metric, m.p75)}</span>
      </span>
    </Tooltip>
  );
}

function RankCell({ row }: { row: RankRow | null }) {
  if (!row) return <span className="text-fg-3">–</span>;
  if (!row.rank) return <span className="text-meta text-fg-2">Not linked yet</span>;
  const top = row.rank.topPercent < 1 ? `top ${row.rank.topPercent.toFixed(2)}%` : `top ${Math.ceil(row.rank.topPercent)}%`;
  return (
    <Tooltip content={`Common Crawl rank ${row.rank.rank.toLocaleString("en")} of ${row.rank.of.toLocaleString("en")} sites by links (${row.release})`}>
      <span className="flex flex-col leading-tight">
        <span className="tnum">#{row.rank.rank.toLocaleString("en")}</span>
        <span className="text-meta text-fg-2">{top}</span>
      </span>
    </Tooltip>
  );
}

function Sparkline({ points }: { points: TrendPoint[] }) {
  const vals = points.map((p) => p.lcp).filter((v): v is number => v !== null);
  if (vals.length < 2) return null;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const w = 140;
  const h = 28;
  const step = w / (points.length - 1);
  const d = points
    .map((p, i) => (p.lcp === null ? null : `${i * step},${h - 2 - ((p.lcp - min) / span) * (h - 4)}`))
    .filter(Boolean)
    .join(" L");
  const first = vals[0]!;
  const last = vals[vals.length - 1]!;
  return (
    <div className="flex items-center gap-3 text-meta text-fg-2">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Largest Contentful Paint went from ${formatVital("lcp", first)} to ${formatVital("lcp", last)}`} className="shrink-0 text-leaf">
        <path d={`M${d}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <span className="tnum">
        LCP {formatVital("lcp", first)} to {formatVital("lcp", last)} since {new Date(points[0]!.at).toLocaleDateString("en", { month: "short", day: "numeric" })}
      </span>
    </div>
  );
}

export function SiteVitalsCard({
  slug,
  rows,
  canEdit,
  needsRefresh,
  expectSlow,
  showCrux,
  showRank,
  trend,
}: {
  slug: string;
  rows: SiteVitalsRow[];
  canEdit: boolean;
  needsRefresh: boolean;
  expectSlow: boolean;
  showCrux: boolean;
  showRank: boolean;
  trend: Record<FormFactor, TrendPoint[]>;
}) {
  const router = useRouter();
  const [ff, setFf] = useState<FormFactor>("phone");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<{ percent: number; detail: string } | null>(null);
  const asked = useRef(false);

  const read = () =>
    start(async () => {
      const r = await refreshSiteMetrics(slug);
      setError(r.error ?? null);
      setPreparing(r.rankPreparing);
      if (r.read) router.refresh();
    });

  useEffect(() => {
    if (!needsRefresh || asked.current) return;
    asked.current = true;
    read();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per page load
  }, [needsRefresh]);

  // Common Crawl's rank file is downloading: follow it, then read the ranks.
  useEffect(() => {
    if (!preparing) return;
    const t = setInterval(async () => {
      const s = await siteRankStatus();
      if (s.state === "ready") {
        setPreparing(null);
        read();
      } else if (s.state === "downloading" || s.state === "building") setPreparing({ percent: s.percent, detail: s.detail });
    }, 5_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restarts only when a download starts or ends
  }, [!!preparing]);

  const add = useActionForm(addCompetitor);
  const own = rows.find((r) => r.own);
  const pages = own?.crux?.urls.filter((u) => u.records[ff]) ?? [];
  const notes = own?.crux?.notes ?? [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showCrux ? (
          <Segmented
            size="sm"
            aria-label="Device"
            value={ff}
            onValueChange={(v) => setFf(v as FormFactor)}
            options={[
              { value: "phone", label: "Phones" },
              { value: "desktop", label: "Desktops" },
            ]}
          />
        ) : (
          <span />
        )}
        {showCrux && trend[ff].length > 1 ? <Sparkline points={trend[ff]} /> : null}
      </div>

      <PendingProgress
        pending={pending}
        expectedMs={expectSlow ? 45_000 : 6_000}
        title="Reading real visitors' numbers"
        stages={
          expectSlow
            ? ["Asking Google for real visitors' numbers", "PageSpeed is slow: up to a minute a site", "Comparing with your competitors", "Saving today's numbers"]
            : ["Asking the Chrome UX Report", "Looking up Common Crawl's link rank", "Comparing with your competitors", "Saving today's numbers"]
        }
      />
      {preparing ? (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={preparing.percent} label="Preparing Common Crawl's rank file" />
          <p className="text-meta text-fg-2">{preparing.detail}. Ranks show when it&apos;s done; you can leave this page.</p>
        </div>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}

      <div className="overflow-x-auto">
        <table className="w-full text-ui">
          <caption className="sr-only">Real visitors&apos; Core Web Vitals and link rank by site</caption>
          <thead>
            <tr className="border-b border-line text-left text-meta text-fg-2">
              <th scope="col" className="py-1.5 pr-3 font-normal">Site</th>
              {showCrux
                ? VITAL_METRICS.map((m) => (
                    <th key={m} scope="col" className="py-1.5 pr-3 font-normal">
                      <Tooltip content={VITAL_LABEL[m]}>
                        <span>{SHORT[m]}</span>
                      </Tooltip>
                    </th>
                  ))
                : null}
              {showCrux ? <th scope="col" className="py-1.5 pr-3 font-normal">Core Web Vitals</th> : null}
              {showRank ? <th scope="col" className="py-1.5 pr-3 font-normal">Link rank</th> : null}
              {canEdit ? <th scope="col" className="w-8"><span className="sr-only">Remove</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const rec = r.crux?.originRecords[ff] ?? null;
              const passes = passesCoreWebVitals(rec);
              return (
                <tr key={r.domain} className="border-b border-line last:border-0">
                  <th scope="row" className="max-w-48 truncate py-2 pr-3 text-left font-medium">
                    {r.domain}
                    {r.own ? <span className="ml-1.5 text-meta font-normal text-fg-2">you</span> : null}
                  </th>
                  {showCrux ? VITAL_METRICS.map((m) => <td key={m} className="py-2 pr-3"><VitalCell metric={m} record={rec} /></td>) : null}
                  {showCrux ? (
                    <td className="py-2 pr-3 text-meta">{passes === null ? <span className="text-fg-3">{r.crux ? "Too few visits" : "–"}</span> : passes ? "Passes" : "Doesn't pass"}</td>
                  ) : null}
                  {showRank ? <td className="py-2 pr-3"><RankCell row={r.rank} /></td> : null}
                  {canEdit ? (
                    <td className="py-2 text-right">{r.own ? null : <RemoveCompetitor slug={slug} domain={r.domain} />}</td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pages.length ? (
        <Disclosure summary={<span className="text-meta">Key pages ({pages.length})</span>}>
          <ul className="flex flex-col gap-1.5 pt-1">
            {pages.map((p) => (
              <li key={p.url} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
                <span className="min-w-0 max-w-64 truncate text-fg-2">{p.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
                {VITAL_METRICS.slice(0, 3).map((m) => (
                  <span key={m} className="inline-flex items-center gap-1">
                    <span className="text-fg-3">{SHORT[m]}</span>
                    <VitalCell metric={m} record={p.records[ff]} />
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}

      {notes.length ? <p className="text-meta text-fg-2">{notes[0]}</p> : null}

      {canEdit && rows.length < 6 ? (
        <form {...add.form} className="flex flex-wrap items-start gap-2">
          <input type="hidden" name="slug" value={slug} />
          <label className="sr-only" htmlFor="competitor-site">Competitor&apos;s website</label>
          <input id="competitor-site" name="site" placeholder="Compare with a competitor, like rival.com" className={`${inputClass} min-w-0 flex-1`} autoComplete="off" />
          <Button type="submit" variant="secondary" size="md" disabled={add.pending}>
            Compare
          </Button>
          {add.error ? <ErrorText>{add.error}</ErrorText> : null}
        </form>
      ) : null}
      <p className="text-meta text-fg-3">Sources: Chrome UX Report (Google){showRank ? ", Common Crawl web graph" : ""}. Read once a day.</p>
    </div>
  );
}

function RemoveCompetitor({ slug, domain }: { slug: string; domain: string }) {
  const f = useActionForm(removeCompetitor);
  return (
    <form {...f.form}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="domain" value={domain} />
      <Button type="submit" variant="ghost" size="sm" aria-label={`Stop comparing with ${domain}`} disabled={f.pending}>
        <IconX />
      </Button>
    </form>
  );
}
