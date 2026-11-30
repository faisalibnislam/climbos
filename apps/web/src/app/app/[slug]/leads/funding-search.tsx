"use client";

// "Recently raised money": US companies that filed an SEC Form D, found by the
// worker's funding_search job (apps/worker/src/tasks/funding-search.ts).

import { useMemo, useState } from "react";
import Link from "next/link";
import type { FundedCompany } from "@climbos/leads";
import { FORM_D_ATTRIBUTION, FORM_D_INDUSTRIES, FORM_D_NOT_SET_UP, FORM_D_WINDOWS, US_STATES, type FormDIndustry } from "@climbos/leads/form-d-options";
import { addCompanies, searchFunding, type FoundState } from "@/app/leads-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Checkbox, Combobox, EmptyState, ErrorText, Pill, Select, inputClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconCoins, IconSearch } from "@/components/icons";
import { useJobRequest, type JobProgress } from "@/lib/use-job-request";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

type FundingResult = { companies?: FundedCompany[]; query?: { label?: string }; notice?: string; attributions?: string[] };
type View = { error?: string; companies?: FundedCompany[]; label?: string; notice?: string; attributions?: string[] } | undefined;

const STATES = Object.entries(US_STATES).sort((a, b) => a[1].localeCompare(b[1]));
const STATE_OPTIONS = [{ value: "all", label: "All states" }, ...STATES.map(([code, name]) => ({ value: code, label: name, keywords: code }))];
const DAYS_OPTIONS = FORM_D_WINDOWS.map((d) => ({ value: String(d), label: `${d} days` }));
const INDUSTRY_LABEL: Record<FormDIndustry, string> = {
  ...(Object.fromEntries(Object.entries(FORM_D_INDUSTRIES).map(([k, v]) => [k, v.label])) as Record<FormDIndustry, string>),
  other: "Other (manufacturing, retail, services…)",
};
const INDUSTRY_OPTIONS = [
  { value: "any", label: "All industries" },
  ...(Object.keys(FORM_D_INDUSTRIES) as FormDIndustry[]).map((k) => ({ value: k, label: INDUSTRY_LABEL[k] })),
];

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function shown(state: FoundState, job: JobProgress): View {
  if (job.state === "done") {
    const r = (job.result ?? {}) as FundingResult;
    return { companies: r.companies ?? [], label: r.query?.label, notice: r.notice, attributions: r.attributions?.length ? r.attributions : [FORM_D_ATTRIBUTION] };
  }
  if (job.state === "failed") {
    return { error: job.error === FORM_D_NOT_SET_UP || job.error.startsWith("Pick ") ? job.error : "We couldn't read the SEC filings right now. Try again in a few minutes." };
  }
  return state?.error ? { error: state.error } : undefined;
}

/** "Raised $55,000 of $1,500,000" */
function raised(f: FundedCompany["formD"]): string {
  const sold = f.amountSold !== null ? usd.format(f.amountSold) : null;
  const of = f.offeringIndefinite ? "an open-ended offering" : f.offeringAmount !== null ? usd.format(f.offeringAmount) : null;
  if (sold && of) return `Raised ${sold} of ${of}`;
  if (sold) return `Raised ${sold}`;
  return of ? `Offering ${of}` : "Amount not stated";
}

/** "Technology: Computers", or just "Technology" for "Other Technology". */
function industryText(f: FundedCompany["formD"]): string {
  const group = FORM_D_INDUSTRIES[f.industry].label;
  return f.industryType && !/^other\b/i.test(f.industryType) ? `${group}: ${f.industryType}` : group;
}

function people(f: FundedCompany["formD"]): string {
  const one = (p: FundedCompany["formD"]["relatedPersons"][number]) => {
    const role = [p.roles.join(", "), p.clarification].filter(Boolean).join(": ");
    return role ? `${p.name} (${role})` : p.name;
  };
  const list = f.relatedPersons.slice(0, 3).map(one).join("; ");
  const more = f.relatedPersons.length - 3;
  return more > 0 ? `${list}; and ${more} more` : list;
}

export function FundingSearch({ slug, ready, linked }: { slug: string; ready: boolean; linked: string | null }) {
  const { state, pending: submitting, form } = useActionForm<FoundState>(searchFunding, { onSubmit: () => setPicked(new Set()) });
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
  const view = shown(state, job);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const companies = useMemo(() => view?.companies ?? [], [view]);

  const toggle = (i: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  if (!ready) {
    return (
      <EmptyState
        icon={<IconCoins />}
        title="Not set up yet"
        body={`${FORM_D_NOT_SET_UP} Until then, search public map listings or import a list.`}
        action={<Link href={`/app/${slug}/leads/import`} className="text-[13px] font-medium text-sage underline-offset-2 hover:underline">Import a list</Link>}
      />
    );
  }

  return (
    <>
      <form {...form} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <label className="flex min-w-40 flex-1 flex-col gap-1.5">
          <span className="text-[13px] font-medium">State</span>
          <Combobox name="state" defaultValue="all" required options={STATE_OPTIONS} />
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1.5">
          <span className="text-[13px] font-medium">Industry</span>
          <Select name="industry" defaultValue="technology" options={INDUSTRY_OPTIONS} />
        </label>
        <label className="flex min-w-32 flex-col gap-1.5">
          <span className="text-[13px] font-medium">Filed in the last</span>
          <Select name="days" defaultValue="30" options={DAYS_OPTIONS} />
        </label>
        <label className="flex min-w-32 flex-col gap-1.5">
          <span className="text-[13px] font-medium">Raised at least</span>
          <input name="min_amount" inputMode="numeric" placeholder="Any amount" aria-describedby="min-amount-hint" className={inputClass} />
        </label>
        <SubmitButton icon={<IconSearch />} pendingLabel="Searching…" pending={pending}>
          Find companies
        </SubmitButton>
      </form>
      {waiting ? (
        <div className="mt-3">
          <JobProgressPanel job={job} title="Reading SEC filings" stages={JOB_STAGES.funding_search} />
        </div>
      ) : submitting ? (
        <div className="mt-3">
          <PendingProgress pending stages={JOB_STAGES.funding_search} expectedMs={20_000} title="Reading SEC filings" />
        </div>
      ) : (
        <p id="min-amount-hint" className="mt-2 text-xs text-fg-3">
          US companies file a Form D with the SEC when they raise private money. Amounts are in dollars, like 500000 or 2m. Investment funds are left out.
        </p>
      )}

      <div className="mt-3 flex flex-col gap-3">
        <ErrorText>{view?.error}</ErrorText>
        {companies.length > 0 && view?.notice ? <p className="rounded-md bg-hover px-3 py-2 text-[13px] text-fg-2">{view.notice}</p> : null}

        {companies.length > 0 ? (
          <div className="overflow-hidden rounded-lg border border-line">
            <form {...addForm}>
              <input type="hidden" name="slug" value={slug} />
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                <p className="text-[13px]">
                  <span className="font-medium">{companies.length}</span> {companies.length === 1 ? "company" : "companies"}
                  {view?.label ? <span className="text-fg-3"> · {view.label}</span> : null}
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
                  {addState.ok} Enrichment looks up each one&apos;s website by web search.
                  <Link href={`/app/${slug}/leads/companies`} className="font-medium underline-offset-2 hover:underline">See companies</Link>
                </p>
              ) : null}
              <ul className="max-h-[640px] overflow-auto">
                {companies.map((c, i) => {
                  const f = c.formD;
                  return (
                    <li key={f.accession} className={`flex items-start gap-3 border-b border-line px-4 py-2.5 hover:bg-hover ${picked.has(i) ? "bg-lime-soft/60" : ""}`}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                        <Checkbox name="company" value={JSON.stringify({ ...c, formD: undefined }) /* the filing details are shown here only; the lead keeps the filing as its source */} checked={picked.has(i)} onCheckedChange={() => toggle(i)} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                            <span className="truncate">{c.name}</span>
                            <Pill tone={f.amendment ? "neutral" : "good"}>{f.amendment ? "Amendment" : "New filing"}</Pill>
                          </p>
                          <p className="text-xs text-fg-2">
                            {[
                              [c.city, f.state].filter(Boolean).join(", "),
                              industryText(f),
                              `Filed ${day(f.filedOn)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          <p className="text-xs text-fg-2">{raised(f)}</p>
                          {f.relatedPersons.length ? <p className="text-xs text-fg-3">{people(f)}</p> : null}
                        </div>
                      </label>
                      <a href={f.url} target="_blank" rel="noopener noreferrer" className="flex shrink-0 items-center gap-1 text-xs text-fg-2 underline-offset-2 hover:text-fg hover:underline">
                        Filing <IconArrowUpRight width={12} height={12} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </form>
            <div className="flex flex-col gap-0.5 px-4 py-2 text-[11px] text-fg-3">
              {(view?.attributions ?? [FORM_D_ATTRIBUTION]).map((a) => <p key={a}>{a}</p>)}
              <p>People are shown by name and role exactly as filed. Form D has no website: enrichment looks for one by web search.</p>
            </div>
          </div>
        ) : view && !view.error && !pending ? (
          <EmptyState
            icon={<IconCoins />}
            title="No filings matched"
            body={`Nothing matched${view.label ? `: ${view.label}` : ""}. Try all industries, a longer time or a lower amount.`}
          />
        ) : !view && !pending ? (
          <EmptyState
            icon={<IconCoins />}
            title="Find companies that just raised money"
            body="A company that just raised money is often hiring and buying. Pick a state and an industry to see who filed a Form D recently."
          />
        ) : null}
      </div>
    </>
  );
}
