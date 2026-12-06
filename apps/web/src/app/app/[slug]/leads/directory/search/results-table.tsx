"use client";

// The results: a checkbox column, the person, their company, where they are,
// their full contact details, and whether they're in your leads already.
// Clicking a row (or its name) opens the side sheet. Every value has a copy
// button beside it (on hover or focus); links keep opening as links.

import { roleSinceText } from "@climbos/leads/directory-fields";
import type { MouseEvent } from "react";
import { Checkbox, ContextOnlyMenu, CopyMenuItem, MenuItem, MenuSeparator, OpenMenuItem, Pill, Skeleton, Tooltip } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import {
  contactOf,
  departmentLabel,
  emailClassLabel,
  emailStatusText,
  formatEmployees,
  humanise,
  placeOf,
  seniorityLabel,
  type DirectoryCompany,
  type DirectoryPerson,
} from "@/lib/directory-search";

export function CompanyMark({ company, size = 24 }: { company: DirectoryCompany | null; size?: number }) {
  const name = company?.name ?? company?.domain ?? "?";
  if (company?.logo_url) {
    // eslint-disable-next-line @next/next/no-img-element -- remote logos from the local Directory, any host
    return <img src={company.logo_url} alt="" width={size} height={size} className="shrink-0 rounded-chip border border-line bg-surface object-contain" />;
  }
  return (
    <span aria-hidden="true" style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-chip border border-line bg-surface-2 text-caption text-fg-2">
      {name.trim()[0]?.toUpperCase() ?? "?"}
    </span>
  );
}

export function EmailStatusTag({ status, checkedAt }: { status: string | null; checkedAt?: string | null }) {
  if (!status) return null;
  const tone = status === "valid" ? "good" : status === "risky" || status === "catch_all" ? "warn" : status === "invalid" ? "bad" : "neutral";
  return <Pill tone={tone}>{emailStatusText(status, checkedAt)}</Pill>;
}

/** "Work", "Personal", "Team inbox", "Sole trader". Personal gets a quiet warning: outreach to it is limited in the UK, EU and Canada. */
export function EmailClassTag({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  const personal = value === "personal";
  return (
    <span
      aria-label={personal ? "Personal email: outreach is limited in the UK, EU and Canada" : `${emailClassLabel(value)} email`}
      className={`inline-flex h-5 shrink-0 items-center rounded-chip px-1.5 text-meta ${personal ? "bg-amber-soft text-amber" : "border border-line text-fg-2"}`}
    >
      {emailClassLabel(value)}
    </span>
  );
}

const dash = <span className="text-fg-3">–</span>;

export function ResultsTable({
  people,
  canSelect,
  isSelected,
  onToggle,
  allOnPage,
  someOnPage,
  onTogglePage,
  onOpen,
  inLeads,
  busy,
  reasonOf,
}: {
  people: DirectoryPerson[];
  canSelect: boolean;
  isSelected: (id: number) => boolean;
  onToggle: (p: DirectoryPerson, on: boolean) => void;
  allOnPage: boolean;
  someOnPage: boolean;
  onTogglePage: (on: boolean) => void;
  onOpen: (p: DirectoryPerson) => void;
  inLeads: (p: DirectoryPerson) => boolean;
  busy?: boolean;
  /** Why the person fits the business profile (the Best fit order), one short line under their title. */
  reasonOf?: (p: DirectoryPerson) => string | undefined;
}) {
  const openRow = (e: MouseEvent, p: DirectoryPerson) => {
    // Clicks on the checkbox or a link keep their own meaning.
    if ((e.target as HTMLElement).closest("button, a, label, [role=checkbox]")) return;
    onOpen(p);
  };
  return (
    <table className={`w-full table-fixed border-collapse text-ui transition-opacity duration-150 ${busy ? "opacity-60" : ""}`} aria-busy={busy || undefined}>
      <thead className="bg-surface-2 text-left text-meta font-medium text-fg-2">
        <tr className="h-9 border-b border-line">
          {canSelect ? (
            <th scope="col" className="w-10 pl-4">
              <Checkbox checked={allOnPage} indeterminate={someOnPage && !allOnPage} onCheckedChange={onTogglePage} aria-label="Select everyone shown" />
            </th>
          ) : null}
          <th scope="col" className="px-3 font-medium">Person</th>
          <th scope="col" className="hidden px-3 font-medium md:table-cell">Company</th>
          <th scope="col" className="hidden w-44 px-3 font-medium xl:table-cell">Location</th>
          <th scope="col" className="w-64 px-3 font-medium max-sm:w-44">Contact</th>
        </tr>
      </thead>
      <tbody>
        {people.map((p) => {
          const leads = inLeads(p);
          const sub = [p.seniority ? seniorityLabel(p.seniority) : null, p.department ? departmentLabel(p.department) : null].filter(Boolean).join(" · ");
          const co = p.company;
          return (
            <tr key={p.id} data-context-row="" onClick={(e) => openRow(e, p)} className={`cursor-pointer border-b border-line align-top last:border-0 hover:bg-hover ${isSelected(p.id) ? "bg-lime-soft/50" : ""}`}>
              {canSelect ? (
                <td className="pl-4 pt-3.5">
                  <Checkbox checked={isSelected(p.id)} disabled={leads} onCheckedChange={(on) => onToggle(p, on)} aria-label={`Select ${p.full_name ?? "this person"}`} />
                </td>
              ) : null}
              <td className="min-w-0 px-3 py-2.5">
                <RowMenu person={p} onOpen={onOpen} />
                <div className="flex min-w-0 items-center gap-2">
                  <CopyValue value={p.full_name} label="name">
                    <button type="button" onClick={() => onOpen(p)} className="min-w-0 truncate text-left font-medium text-fg outline-none hover:underline focus-visible:rounded-tiny focus-visible:ring-2 focus-visible:ring-sage">
                      {p.full_name ?? "Name unknown"}
                    </button>
                  </CopyValue>
                  {leads ? <Pill tone="good">In your leads</Pill> : null}
                </div>
                <p className="flex min-w-0 text-meta text-fg-2">
                  <CopyValue value={p.job_title} label="job title">
                    <span className="min-w-0 truncate">
                      {p.job_title ?? "Role unknown"}
                      <span className="md:hidden">{co?.name ? ` at ${co.name}` : ""}</span>
                    </span>
                  </CopyValue>
                </p>
                {sub ? <p className="truncate text-meta text-fg-2">{sub}</p> : null}
                {/* Quiet, and nothing at all when unknown. */}
                {roleSinceText(p.job_start_date) ? <p className="tnum truncate text-meta text-fg-2">{roleSinceText(p.job_start_date)}</p> : null}
                {reasonOf?.(p) ? (
                  <p className="truncate text-meta text-sage" data-testid="fit-reason">
                    {reasonOf(p)}
                  </p>
                ) : null}
              </td>
              <td className="hidden min-w-0 px-3 py-2.5 md:table-cell">
                {co ? (
                  <div className="flex min-w-0 items-start gap-2">
                    <CompanyMark company={co} />
                    <div className="min-w-0">
                      {/* A company known only by its domain shows the domain once (with Copy and ↗), not twice. */}
                      <p className="flex min-w-0 font-medium">
                        {sameAsDomain(co.name, co.domain) ? (
                          <CopyValue value={co.domain} label="domain" open={co.domain} />
                        ) : (
                          <CopyValue value={co.name} label="company name">
                            <span className="min-w-0 truncate">{co.name ?? "Unknown company"}</span>
                            {co.name_source === "domain_guess" ? <span className="ml-1 shrink-0 font-normal text-fg-2">(guess)</span> : null}
                          </CopyValue>
                        )}
                      </p>
                      <CompanyLine domain={sameAsDomain(co.name, co.domain) ? null : co.domain} rest={[co.industry ? humanise(co.industry) : null, formatEmployees(co.employees)].filter((x): x is string => !!x).join(" · ")} />
                    </div>
                  </div>
                ) : (
                  dash
                )}
              </td>
              <td className="hidden px-3 py-2.5 text-fg-2 xl:table-cell">
                {placeOf(p) ? (
                  <CopyValue value={placeOf(p)} label="location">
                    <span className="line-clamp-2 min-w-0">{placeOf(p)}</span>
                  </CopyValue>
                ) : (
                  dash
                )}
              </td>
              <td className="min-w-0 px-3 py-2.5">
                <ContactCell person={p} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Whether a company's name says nothing more than its domain: no name, the domain itself, or the domain's first
 * label in lowercase ("upmerch" for upmerch.com), as weak_company_name() in the Directory.
 */
export function sameAsDomain(name: string | null | undefined, domain: string | null | undefined): boolean {
  if (!domain) return false;
  const raw = (name ?? "").trim();
  const n = raw.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  const d = domain.trim().toLowerCase().replace(/^www\./, "");
  if (!n || n === d) return true;
  const letters = (s: string) => s.replace(/[^a-z0-9]/g, "");
  return raw === raw.toLowerCase() && letters(raw) === letters(d.split(".")[0] ?? "");
}

/** The domain (copyable, with ↗ to open the site) on its own line, then "Software · 120 employees". */
function CompanyLine({ domain, rest }: { domain: string | null; rest: string }) {
  if (!domain && !rest) return <p className="truncate text-meta text-fg-2">No details</p>;
  return (
    <>
      {domain ? (
        <p className="flex min-w-0 text-meta text-fg-2">
          <CopyValue value={domain} label="domain" open={domain} />
        </p>
      ) : null}
      {rest ? <p className="truncate text-meta text-fg-2">{rest}</p> : null}
    </>
  );
}

/** The Mac app's right-click on a row: Open (the person's sheet) and one-click copies of everything the row shows. */
function RowMenu({ person: p, onOpen }: { person: DirectoryPerson; onOpen: (p: DirectoryPerson) => void }) {
  const c = contactOf(p);
  return (
    <ContextOnlyMenu kind="row" label={`Actions for ${p.full_name ?? "this person"}`}>
      <MenuItem onClick={() => onOpen(p)}>Open</MenuItem>
      <MenuSeparator />
      <CopyMenuItem label="name" value={p.full_name} />
      <CopyMenuItem label="email" value={c.email} />
      <CopyMenuItem label="phone" value={c.phone?.text} />
      <CopyMenuItem label="LinkedIn" value={c.linkedin?.url} />
      <OpenMenuItem value={c.linkedin?.url} />
      <OpenMenuItem value={p.company?.domain} />
    </ContextOnlyMenu>
  );
}

const linkClass = "min-w-0 truncate rounded-tiny outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sage";

/** The full email (a mailto link, truncated with the whole address on hover), its kind and check, the phone and LinkedIn. */
export function ContactCell({ person: p }: { person: DirectoryPerson }) {
  const c = contactOf(p);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {c.email ? (
        <CopyValue value={c.email} label="email">
          <Tooltip content={c.email}>
            <a href={`mailto:${c.email}`} className={`${linkClass} text-fg`}>
              {c.email}
            </a>
          </Tooltip>
        </CopyValue>
      ) : (
        <span className="truncate text-fg-2">{c.emailMasked ?? (p.has_email ? "Email on file" : "No email")}</span>
      )}
      {p.has_email && (p.email_class || p.email_status) ? (
        <span className="flex flex-wrap items-center gap-1">
          <EmailClassTag value={p.email_class} />
          <EmailStatusTag status={p.email_status} checkedAt={p.email_checked_at} />
        </span>
      ) : null}
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-meta text-fg-2">
        {c.phone ? (
          <CopyValue value={c.phone.text} label="phone">
            <a href={`tel:${c.phone.tel}`} className={`${linkClass} text-fg`}>
              {c.phone.text}
            </a>
          </CopyValue>
        ) : (
          <span>{c.phoneOnFile ? "Phone on file" : "No phone"}</span>
        )}
        {c.linkedin ? (
          <CopyValue value={c.linkedin.url} label="LinkedIn URL" open={c.linkedin.url}>
            <a href={c.linkedin.url} target="_blank" rel="noreferrer" className={`${linkClass} text-sage`}>
              LinkedIn
            </a>
          </CopyValue>
        ) : (
          <span>No LinkedIn</span>
        )}
      </span>
    </div>
  );
}

/** Skeleton rows in the table's real layout, shown only after 300ms. */
export function ResultsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="skeleton-delay flex flex-col" aria-hidden="true">
      <div className="h-9 border-b border-line bg-surface-2" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-start gap-4 border-b border-line px-4 py-3 last:border-0">
          <Skeleton className="mt-0.5 size-4 rounded-tiny" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </div>
          <div className="hidden flex-1 gap-2 md:flex">
            <Skeleton className="size-6" />
            <Skeleton className="h-4 w-36" />
          </div>
          <Skeleton className="h-4 w-32" />
        </div>
      ))}
    </div>
  );
}
