"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useParams, useRouter, useSearchParams } from "next/navigation";
import type { Company } from "@climbos/leads";
import { addCompanies, searchBusinesses, type FoundState } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Card, Checkbox, EmptyState, ErrorText, inputClass, segmentActiveClass, segmentItemClass, segmentListClass } from "@/components/ui";
import { IconArrowRight, IconCheck, IconCoins, IconGlobe, IconInbox, IconPlus, IconSearch, IconTarget } from "@/components/icons";
import { useJobRequest, type JobProgress } from "@/lib/use-job-request";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";
import { FundingSearch } from "./funding-search";

type WorkerResult = { companies?: Company[]; place?: { name?: string }; areas?: string[]; notice?: string; attribution?: string; attributions?: string[] };

/** "New York, Los Angeles and Chicago" */
const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The place's short name: "Austin, Travis County, Texas, United States" becomes "Austin". */
const shortPlace = (p: string | undefined) => (p ?? "").split(",")[0]!.trim();

/** "Licensed Nov 2026" for a business found in city licence data. */
const licensedOn = (c: Company) => {
  if (c.source.kind !== "licence" || !c.source.issued) return null;
  const d = new Date(`${c.source.issued}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : `Licensed ${d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}`;
};

/** What to show: the inline answer, or the worker's answer once its job request is done. */
function shown(state: FoundState, job: JobProgress): FoundState {
  if (!state?.requestId && job.state === "idle") return state;
  if (job.state === "done") {
    const r = (job.result ?? {}) as WorkerResult;
    // Older cached answers carry one credit line; newer ones one per source (OpenStreetMap, Overture).
    const attributions = r.attributions?.length ? r.attributions : r.attribution ? [r.attribution] : [];
    return { companies: r.companies ?? [], place: r.place?.name, areas: r.areas, notice: r.notice, attributions };
  }
  if (job.state === "failed") {
    return { error: "We couldn't search right now. The map service may be busy; try again in a minute." };
  }
  return state?.error ? state : undefined;
}

/** Business models that mostly sell to other businesses online, not to people nearby. */
const ONLINE_B2B = new Set(["saas", "b2b", "agency"]);

function B2bOptions({ slug }: { slug: string }) {
  const base = `/app/${slug}/leads`;
  const options = [
    { href: `${base}/import`, icon: <IconInbox />, title: "Import a list of companies", body: "A spreadsheet of company websites is enough. Then climbOS finds people and emails on each site." },
    { href: `${base}/companies`, icon: <IconPlus />, title: "Add companies you know", body: "Type a name and website, for example from a conference list or your competitors' customers." },
    { href: `${base}#search`, icon: <IconSearch />, title: "Search by industry and area", body: "Look up businesses listed on public maps, such as software companies or agencies in a city." },
    { href: `${base}?find=funding#search`, icon: <IconCoins />, title: "Companies that just raised money", body: "US companies that filed a Form D with the SEC recently. A fresh raise often means they're hiring and buying." },
  ];
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div>
        <h2 className="text-[15px]">Find businesses to sell to</h2>
        <p className="text-[13px] text-fg-2">You sell to other businesses, so the best leads often come from a list you already have or can build. Pick a way to start.</p>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {options.map((o) => (
          <li key={o.title}>
            <Link href={o.href} className="group flex h-full flex-col gap-1.5 rounded-lg border border-line bg-surface-2 p-3 hover:-translate-y-px hover:border-line-3 hover:bg-surface hover:shadow-sm">
              <span className="flex items-center gap-2 text-[13px] font-medium">
                <span className="text-fg-2 group-hover:text-fg">{o.icon}</span>
                {o.title}
                <IconArrowRight className="ml-auto text-fg-3 opacity-0 transition-opacity group-hover:opacity-100" />
              </span>
              <span className="text-xs text-fg-2">{o.body}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The two ways to search, kept in the address (?find=funding) so a notification can link to either. */
function ModeSwitch({ funding }: { funding: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const modes = [
    { funding: false, label: "Public map listings" },
    { funding: true, label: "Recently raised money" },
  ];
  return (
    <div className={`mb-3 flex-wrap ${segmentListClass}`} role="radiogroup" aria-label="How to search">
      {modes.map((m) => (
        <button
          key={m.label}
          type="button"
          role="radio"
          aria-checked={funding === m.funding}
          onClick={() => router.replace(m.funding ? `${pathname}?find=funding` : pathname, { scroll: false })}
          className={`${segmentItemClass} ${funding === m.funding ? segmentActiveClass : ""}`}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

export function FindForm({ model, fundingReady = false }: { params: Promise<{ slug: string }>; model?: string | null; fundingReady?: boolean }) {
  const { slug } = useParams<{ slug: string }>();
  const b2b = ONLINE_B2B.has(model ?? "");
  const query = useSearchParams();
  const funding = query.get("find") === "funding";
  // A notification links here with ?request= to show a finished background search.
  const request = query.get("request");
  const linked = funding ? null : request;
  const { state, pending: submitting, form } = useActionForm<FoundState>(searchBusinesses, { onSubmit: () => setPicked(new Set()) });
  // The ticks are cleared once the companies are added; after an error they stay, to try again.
  const { state: addState, form: addForm } = useActionForm<FormState>(addCompanies, {
    onResult: (s) => {
      if (!s?.error) setPicked(new Set());
    },
  });
  const requestId = state ? state.requestId : linked;
  const job = useJobRequest(requestId);
  const waiting = job.state === "waiting";
  const pending = submitting || waiting;
  const view = shown(state ?? (linked ? { requestId: linked } : undefined), job);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const companies = useMemo(() => view?.companies ?? [], [view]);
  const withSite = companies.filter((c) => c.website).length;

  const toggle = (i: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  if (funding) {
    return (
      <>
        {b2b ? <B2bOptions slug={slug} /> : null}
        <div id="search" className="-mb-4 scroll-mt-20" />
        <Card className="p-4">
          <ModeSwitch funding />
          <FundingSearch key={request ?? "new"} slug={slug} ready={fundingReady} linked={request} />
        </Card>
      </>
    );
  }

  return (
    <>
      {b2b ? <B2bOptions slug={slug} /> : null}
      <div id="search" className="-mb-4 scroll-mt-20" />
      <Card className="p-4">
        <ModeSwitch funding={false} />
        <form {...form} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="slug" value={slug} />
          <label className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-[13px] font-medium">Kind of business</span>
            <input name="category" required placeholder={b2b ? "software company, agency, accountant…" : "dentist, plumber, gym, accountant…"} className={inputClass} />
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-[13px] font-medium">Where</span>
            <input name="place" required placeholder={b2b ? "Manchester, UK" : "Leeds, UK"} className={inputClass} />
          </label>
          <SubmitButton icon={<IconSearch />} pendingLabel="Searching…" pending={pending}>
            Find businesses
          </SubmitButton>
        </form>
        {waiting ? (
          <div className="mt-3">
            <JobProgressPanel job={job} title="Finding businesses" stages={JOB_STAGES.lead_search} />
          </div>
        ) : submitting ? (
          <div className="mt-3">
            <PendingProgress pending stages={JOB_STAGES.lead_search} expectedMs={20_000} title="Finding businesses" />
          </div>
        ) : (
          <p className="mt-2 text-xs text-fg-2">
            {b2b
              ? "Works best for businesses with an office people can visit. climbOS only collects business details, never personal ones."
              : "Free search of public map data from OpenStreetMap and Overture Maps. climbOS only collects business details, never personal ones."}
          </p>
        )}
      </Card>

      <ErrorText>{view?.error}</ErrorText>
      {companies.length > 0 && view?.notice ? <p className="rounded-md bg-hover px-3 py-2 text-[13px] text-fg-2">{view.notice}</p> : null}

      {companies.length > 0 ? (
        <Card className="overflow-hidden">
          <form {...addForm}>
            <input type="hidden" name="slug" value={slug} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="text-[13px]">
                <span className="font-medium">{companies.length}</span> in {view?.areas?.length ? listOf(view.areas) : shortPlace(view?.place)}
                <span className="text-fg-2"> · {withSite} with a website</span>
              </p>
              <div className="flex gap-1.5">
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set(companies.map((_, i) => i)))}>Select all</Button>
                <SubmitButton size="sm" icon={<IconCheck />} disabled={!picked.size}>{`Add ${picked.size || ""} to leads`}</SubmitButton>
              </div>
            </div>
            {addState?.error ? (
              <p role="alert" className="border-b border-line bg-red-soft px-4 py-2 text-[13px] text-red">{addState.error}</p>
            ) : addState?.ok ? (
              <p role="status" className="flex flex-wrap items-center gap-2 border-b border-line bg-lime-soft px-4 py-2 text-[13px] text-sage">
                {addState.ok}
                <Link href={`/app/${slug}/leads/companies`} className="font-medium underline-offset-2 hover:underline">See companies</Link>
              </p>
            ) : null}
            <ul className="max-h-[560px] overflow-auto">
              {companies.map((c, i) => (
                <li key={`${c.source.kind}-${i}`}>
                  <label className={`flex cursor-pointer items-center gap-3 border-b border-line px-4 py-2.5 hover:bg-hover ${picked.has(i) ? "bg-lime-soft/60" : ""}`}>
                    <Checkbox name="company" value={JSON.stringify(c)} checked={picked.has(i)} onCheckedChange={() => toggle(i)} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{c.name}</p>
                      <p className="truncate text-xs text-fg-2">{[c.category, c.address ?? c.city, licensedOn(c)].filter(Boolean).join(" · ")}</p>
                    </div>
                    {c.website ? (
                      <span className="hidden items-center gap-1 text-xs text-fg-2 sm:flex"><IconGlobe width={12} height={12} /> {c.domain ?? "website"}</span>
                    ) : (
                      <span className="hidden text-xs text-fg-2 sm:inline">No website</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </form>
          {view?.attributions?.length ? (
            <div className="flex flex-col gap-0.5 px-4 py-2 text-[11px] text-fg-2">
              {view.attributions.map((a) => <p key={a}>{a}</p>)}
            </div>
          ) : null}
        </Card>
      ) : view && !view.error && !pending ? (
        <EmptyState
          icon={<IconTarget />}
          title={view.notice ? "The map can't find these" : "No businesses found"}
          body={
            view.notice ??
            (view.areas?.length
              ? `Nothing matched in ${listOf(view.areas)}. Try another word for the kind of business, like "accountant" or "IT company".`
              : `Nothing matched around ${shortPlace(view.place) || "that place"}. Try another word for the kind of business, or a nearby big city.`)
          }
          action={view.notice ? <Link href={`/app/${slug}/leads/import`} className="text-[13px] font-medium text-sage underline-offset-2 hover:underline">Import a list instead</Link> : undefined}
        />
      ) : (
        <EmptyState
          icon={<IconTarget />}
          title="Find businesses that fit"
          body={
            b2b
              ? "Search by industry and city, or import a list of company websites. Add the ones you want, then climbOS reads each website for contact details, the team and the tools they use."
              : "Search by kind of business and place. Add the ones you want, then climbOS reads each website for contact details, the team and the tools they use."
          }
        />
      )}
    </>
  );
}
