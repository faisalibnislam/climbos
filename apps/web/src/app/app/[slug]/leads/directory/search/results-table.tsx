"use client";

// The results: a checkbox column, the person, their company, where they are,
// what contact details there are, and whether they're in your leads already.
// Clicking a row (or its name) opens the side sheet.

import type { MouseEvent } from "react";
import { Checkbox, Pill, Skeleton } from "@/components/ui";
import { departmentLabel, emailClassLabel, emailStatusLabel, formatEmployees, humanise, placeOf, seniorityLabel, type DirectoryCompany, type DirectoryPerson } from "@/lib/directory-search";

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

export function EmailStatusTag({ status }: { status: string | null }) {
  if (!status) return null;
  const tone = status === "valid" ? "good" : status === "risky" ? "warn" : status === "invalid" ? "bad" : "neutral";
  return <Pill tone={tone}>{emailStatusLabel(status)}</Pill>;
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

const dash = <span className="text-fg-3">-</span>;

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
          <th scope="col" className="w-52 px-3 font-medium max-sm:w-40">Contact</th>
        </tr>
      </thead>
      <tbody>
        {people.map((p) => {
          const leads = inLeads(p);
          const sub = [p.seniority ? seniorityLabel(p.seniority) : null, p.department ? departmentLabel(p.department) : null].filter(Boolean).join(" · ");
          const co = p.company;
          return (
            <tr key={p.id} onClick={(e) => openRow(e, p)} className={`cursor-pointer border-b border-line align-top last:border-0 hover:bg-hover ${isSelected(p.id) ? "bg-lime-soft/50" : ""}`}>
              {canSelect ? (
                <td className="pl-4 pt-3.5">
                  <Checkbox checked={isSelected(p.id)} disabled={leads} onCheckedChange={(on) => onToggle(p, on)} aria-label={`Select ${p.full_name ?? "this person"}`} />
                </td>
              ) : null}
              <td className="min-w-0 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <button type="button" onClick={() => onOpen(p)} className="min-w-0 truncate text-left font-medium text-fg outline-none hover:underline focus-visible:rounded-tiny focus-visible:ring-2 focus-visible:ring-sage">
                    {p.full_name ?? "Name unknown"}
                  </button>
                  {leads ? <Pill tone="good">In your leads</Pill> : null}
                </div>
                <p className="truncate text-meta text-fg-2">
                  {p.job_title ?? "Role unknown"}
                  <span className="md:hidden">{co?.name ? ` at ${co.name}` : ""}</span>
                </p>
                {sub ? <p className="truncate text-meta text-fg-2">{sub}</p> : null}
              </td>
              <td className="hidden min-w-0 px-3 py-2.5 md:table-cell">
                {co ? (
                  <div className="flex min-w-0 items-start gap-2">
                    <CompanyMark company={co} />
                    <div className="min-w-0">
                      <p className="truncate font-medium">{co.name ?? co.domain ?? "Unknown company"}</p>
                      <p className="truncate text-meta text-fg-2">{[co.domain, co.industry ? humanise(co.industry) : null, formatEmployees(co.employees)].filter(Boolean).join(" · ") || "No details"}</p>
                    </div>
                  </div>
                ) : (
                  dash
                )}
              </td>
              <td className="hidden px-3 py-2.5 text-fg-2 xl:table-cell">
                <span className="line-clamp-2">{placeOf(p) || dash}</span>
              </td>
              <td className="px-3 py-2.5">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-1">
                    <span className={`min-w-0 max-w-full truncate ${p.has_email ? "" : "text-fg-2"}`}>{p.has_email ? (p.email_masked ?? "Email on file") : "No email"}</span>
                    {p.has_email ? <EmailClassTag value={p.email_class} /> : null}
                    {p.has_email ? <EmailStatusTag status={p.email_status} /> : null}
                  </span>
                  <span className="flex flex-wrap gap-x-2 text-meta text-fg-2">
                    <span>{p.has_phone ? "Phone" : "No phone"}</span>
                    {p.linkedin_url ? (
                      <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-sage hover:underline">
                        LinkedIn
                      </a>
                    ) : (
                      <span>No LinkedIn</span>
                    )}
                  </span>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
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
