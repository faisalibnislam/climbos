"use client";

import { useMemo, useRef, useState } from "react";
import { exclusionOf, whyCompany, type ProfileTargets } from "@climbos/leads/business-profile";
import { displayAddress } from "@/lib/address-case";
import { WhyLine } from "@/components/why-line";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import type { Company } from "@climbos/leads";
import { addCompanies, searchBusinesses, type FoundState } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner, Button, Checkbox, EmptyState, ErrorText, Field, Pill, Section, Tooltip, buttonClass, inputClass } from "@/components/ui";
import { IconCheck, IconCoins, IconGlobe, IconInbox, IconSearch, IconTarget, IconUsers } from "@/components/icons";
import { useJobRequest, type JobProgress } from "@/lib/use-job-request";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";
import { FundingSearch } from "./funding-search";

/** A map tag such as "dental_clinic" as words: "Dental clinic". */
const categoryLabel = (c: string | null | undefined) => (c ? (c.charAt(0).toUpperCase() + c.slice(1)).replace(/_/g, " ") : null);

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

/**
 * The ways to find leads, as choice tiles: two searches here (kept in the
 * address, ?find=funding, so a notification can link to either), the
 * climbOS Directory and a CSV import.
 */
function SourceTiles({ slug, funding, directory, b2b }: { slug: string; funding: boolean; directory: boolean; b2b: boolean }) {
  const base = `/app/${slug}/leads`;
  const tiles = [
    { href: base, on: !funding, icon: <IconSearch />, title: "Map listings", body: b2b ? "Businesses on public maps, by industry and city." : "Businesses on public maps, by kind and place." },
    { href: `${base}?find=funding`, on: funding, icon: <IconCoins />, title: "Raised money", body: "US companies that just filed a Form D." },
    ...(directory ? [{ href: `${base}/directory`, on: false, icon: <IconUsers />, title: "Directory", body: "Business people from public sources." }] : []),
    { href: `${base}/import`, on: false, icon: <IconInbox />, title: "Import a CSV", body: "A spreadsheet of companies or people." },
  ];
  return (
    <nav aria-label="Ways to find leads" className={`grid gap-3 sm:grid-cols-2 ${tiles.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
      {tiles.map((t) => (
        <Link
          key={t.title}
          href={t.href}
          replace={t.href.startsWith(`${base}?`) || t.href === base}
          scroll={false}
          aria-current={t.on ? "page" : undefined}
          className={`relative flex min-w-0 flex-col gap-1 rounded-card border p-3 active:scale-[0.97] transition-[scale,border-color] duration-(--dur-press) ${t.on ? "border-leaf bg-lime-soft" : "border-line bg-surface [@media(hover:hover)]:hover:border-line-3 [@media(hover:hover)]:hover:shadow-sm"}`}
        >
          <span className="flex items-center gap-2 text-ui font-medium">
            <span className="text-fg-2 [&_svg]:size-4">{t.icon}</span>
            {t.title}
            {t.on ? <IconCheck className="ml-auto size-4 text-sage" /> : null}
          </span>
          <span className="text-meta text-fg-2">{t.body}</span>
        </Link>
      ))}
    </nav>
  );
}

/** "From your profile": the business profile's industries and places as one-click choices (Who buys, Settings › Business profile). */
function ProfileChips({ label, items, onPick }: { label: string; items: string[]; onPick: (v: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="text-meta text-fg-3">{label}</span>
      {items.slice(0, 6).map((x) => (
        <button key={x} type="button" onClick={() => onPick(x)} className="rounded-chip border border-line bg-surface px-2.5 py-0.5 text-meta text-fg-2 [@media(hover:hover)]:hover:border-line-3 [@media(hover:hover)]:hover:text-fg">
          {x}
        </button>
      ))}
    </div>
  );
}

export function FindForm({ model, fundingReady = false, directory = false, targets = null }: { model?: string | null; fundingReady?: boolean; directory?: boolean; targets?: ProfileTargets | null }) {
  const categoryRef = useRef<HTMLInputElement>(null);
  const placeRef = useRef<HTMLInputElement>(null);
  const { slug } = useParams<{ slug: string }>();
  const b2b = ONLINE_B2B.has(model ?? "");
  const query = useSearchParams();
  const funding = query.get("find") === "funding";
  // A notification links here with ?request= to show a finished background search.
  const request = query.get("request");
  const linked = funding ? null : request;
  const { state, pending: submitting, form } = useActionForm<FoundState>(searchBusinesses, { resetOnSuccess: false, onSubmit: () => setPicked(new Set()) });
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
  // The business profile's exclusions are a hard filter; every other result says why it fits (or nothing).
  const all = useMemo(() => view?.companies ?? [], [view]);
  const companies = useMemo(() => (targets ? all.filter((c) => !exclusionOf({ name: c.name, domain: c.domain, website: c.website, category: c.category, city: c.city, country: c.country, address: c.address }, targets)) : all), [all, targets]);
  const hidden = all.length - companies.length;
  const whyOf = (c: Company) => (targets && !targets.empty ? whyCompany(targets, { category: c.category, city: c.city, country: c.country, address: c.address }).text : "");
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
        <SourceTiles slug={slug} funding directory={directory} b2b={b2b} />
        <FundingSearch key={request ?? "new"} slug={slug} ready={fundingReady} linked={request} />
      </>
    );
  }

  return (
    <>
      <SourceTiles slug={slug} funding={false} directory={directory} b2b={b2b} />
      <Section title="Search public map listings" description="Free listings from OpenStreetMap, Overture Maps and public registers. climbOS keeps business details only.">
        <form {...form} className="grid gap-3 sm:grid-cols-[minmax(160px,1fr)_minmax(160px,1fr)_auto] sm:items-end">
          <input type="hidden" name="slug" value={slug} />
          <Field label="Kind of business">
            <input ref={categoryRef} name="category" required defaultValue={targets?.find.category ?? ""} placeholder={b2b ? "software company, agency, accountant" : "dentist, plumber, gym, accountant"} className={inputClass} />
          </Field>
          <Field label="Where">
            <input ref={placeRef} name="place" required defaultValue={targets?.find.place ?? ""} placeholder={b2b ? "Manchester, UK" : "Leeds, UK"} className={inputClass} />
          </Field>
          <SubmitButton icon={<IconSearch />} pendingLabel="Searching…" pending={pending}>
            Find businesses
          </SubmitButton>
          {targets && (targets.find.industries.length > 1 || targets.find.places.length > 1) ? (
            <div className="flex flex-col gap-1.5 sm:col-span-3" data-testid="profile-chips">
              <ProfileChips label="Your buyers:" items={targets.find.industries} onPick={(v) => categoryRef.current && (categoryRef.current.value = v)} />
              <ProfileChips label="Where they are:" items={targets.find.places} onPick={(v) => placeRef.current && (placeRef.current.value = v)} />
            </div>
          ) : null}
        </form>
        {waiting ? (
          <JobProgressPanel job={job} title="Finding businesses" stages={JOB_STAGES.lead_search} />
        ) : submitting ? (
          <PendingProgress pending stages={JOB_STAGES.lead_search} expectedMs={20_000} title="Finding businesses" />
        ) : b2b ? (
          <p className="text-meta text-fg-2">Works best for businesses with an office people can visit. Selling online? Import a list of company websites instead.</p>
        ) : null}
      </Section>

      <ErrorText>{view?.error}</ErrorText>
      {companies.length > 0 && view?.notice ? <Banner>{view.notice}</Banner> : null}

      {companies.length > 0 ? (
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          <form {...addForm}>
            <input type="hidden" name="slug" value={slug} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="text-ui">
                <span className="tnum font-medium">{companies.length}</span> in {view?.areas?.length ? listOf(view.areas) : shortPlace(view?.place)}
                <span className="text-fg-2">, {withSite} with a website</span>
                {hidden ? <span className="text-fg-2">{` · ${hidden} left out by your business profile's exclusions`}</span> : null}
              </p>
              <div className="flex gap-1.5">
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set(companies.map((_, i) => i)))}>Select all</Button>
                {picked.size ? <SubmitButton size="sm" icon={<IconCheck />}>{`Add ${picked.size} to leads`}</SubmitButton> : null}
              </div>
            </div>
            {addState?.error ? (
              <p role="alert" className="border-b border-line bg-red-soft px-4 py-2 text-ui text-red">{addState.error}</p>
            ) : addState?.ok ? (
              <p role="status" className="flex flex-wrap items-center gap-2 border-b border-line bg-lime-soft px-4 py-2 text-ui text-sage">
                {addState.ok}
                <Link href={`/app/${slug}/leads/companies`} className="font-medium underline-offset-2 hover:underline">See companies</Link>
              </p>
            ) : null}
            <ul className="max-h-[560px] overflow-auto">
              {companies.map((c, i) => (
                <li key={`${c.source.kind}-${i}`}>
                  <label className={`flex cursor-pointer items-center gap-3 border-b border-line px-4 py-2.5 hover:bg-hover ${picked.has(i) ? "bg-lime-soft/60" : ""}`}>
                    <Checkbox name="company" value={JSON.stringify(c)} checked={picked.has(i)} onCheckedChange={() => toggle(i)} aria-label={`Select ${c.name}`} />
                    <div className="min-w-0 flex-1">
                      <p className="flex min-w-0 items-center gap-1.5 text-ui font-medium">
                        <span className="truncate">{c.name}</span>
                        {c.prospectFlag ? (
                          <Tooltip content={`${c.prospectFlag.reason}. Ranked last and left out of Make it happen lists.`}>
                            <Pill>{c.prospectFlag.kind === "chain" ? "Chain" : "Public body"}</Pill>
                          </Tooltip>
                        ) : null}
                      </p>
                      <p className="truncate text-meta text-fg-2">{[categoryLabel(c.category), displayAddress(c.address ?? c.city), licensedOn(c)].filter(Boolean).join(" · ")}</p>
                      <WhyLine text={whyOf(c)} />
                    </div>
                    {c.website ? (
                      <span className="hidden items-center gap-1 text-meta text-fg-2 sm:flex"><IconGlobe width={12} height={12} /> {c.domain ?? "website"}</span>
                    ) : (
                      <span className="hidden text-meta text-fg-2 sm:inline">No website</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </form>
          {view?.attributions?.length ? (
            <div className="flex flex-col gap-0.5 border-t border-line px-4 py-2 text-meta text-fg-2">
              {view.attributions.map((a) => <p key={a}>{a}</p>)}
            </div>
          ) : null}
        </div>
      ) : view && !view.error && !pending ? (
        <div className="rounded-card border border-line">
        <EmptyState
          icon={<IconTarget />}
          title={view.notice ? "The map can't find these" : "No businesses found"}
          body={
            view.notice ??
            (view.areas?.length
              ? `Nothing matched in ${listOf(view.areas)}. Try another word for the kind of business, like "accountant" or "IT company".`
              : `Nothing matched around ${shortPlace(view.place) || "that place"}. Try another word for the kind of business, or a nearby big city.`)
          }
          kind="no-results"
          action={view.notice ? <Link href={`/app/${slug}/leads/import`} className={buttonClass("secondary")}>Import a list instead</Link> : undefined}
        />
        </div>
      ) : !pending ? (
        <div className="rounded-card border border-dashed border-line-2">
          <EmptyState
            icon={<IconTarget />}
            title="Find businesses that fit"
            body="Add the ones you want, and climbOS reads each website for contact details, the team and the tools they use."
          />
        </div>
      ) : null}
    </>
  );
}
