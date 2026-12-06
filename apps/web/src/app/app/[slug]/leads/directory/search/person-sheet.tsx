"use client";

// The side sheet for one person: their details (the full email, phone and
// LinkedIn link) and their company's, with "Add to my leads", Add to list and
// Add to campaign, and a shortcut to everyone else at the company. Every value
// has a copy button beside it.

import { formatJobStart, roleSinceText, tenureText } from "@climbos/leads/directory-fields";
import type { ReactNode } from "react";
import { Button, DetailsList, Pill, buttonClass } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { Tooltip } from "@/components/ui/tooltip";
import {
  contactOf,
  countryLabel,
  dataAgeText,
  departmentLabel,
  formatCompanySize,
  formatEmployees,
  formatNumber,
  formatRevenue,
  humanise,
  placeOf,
  seniorityLabel,
  type DirectoryPerson,
} from "@/lib/directory-search";
import { PendingProgress } from "@/components/progress";
import { Sheet } from "./parts";
import { CompanyMark, EmailClassTag, EmailStatusTag, sameAsDomain } from "./results-table";

const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function PersonSheet({
  person,
  onOpenChange,
  inLeads,
  canAdd,
  adding,
  onAdd,
  onCompanySearch,
  extraActions,
  addTo,
  onLinkedIn,
  decidingLinkedIn = null,
  onFindCompanyName,
  findingCompanyName = false,
}: {
  person: DirectoryPerson | null;
  onOpenChange: (open: boolean) => void;
  inLeads: boolean;
  canAdd: boolean;
  adding: boolean;
  onAdd: () => void;
  onCompanySearch: (domainOrName: { domain?: string; name?: string }) => void;
  /** More buttons for the footer (Enrich). */
  extraActions?: React.ReactNode;
  /** Add to list and Add to campaign (person-add-to.tsx), for people who can edit. */
  addTo?: React.ReactNode;
  /** Accept or Reject a Possible LinkedIn (people who can edit). */
  onLinkedIn?: (decision: "accept" | "reject") => void;
  /** The decision being saved. */
  decidingLinkedIn?: "accept" | "reject" | null;
  /** Reads the company's website for its name (people who can edit; companies known only by their domain). */
  onFindCompanyName?: () => void;
  /** The company's website is being read. */
  findingCompanyName?: boolean;
}) {
  const p = person;
  const co = p?.company ?? null;
  // Known only by its domain: the domain is shown as a domain, not as if it were the name.
  const domainOnly = !!co && sameAsDomain(co.name, co.domain);
  const shownName = co ? (domainOnly ? co.domain : co.name) : null;
  const c = p ? contactOf(p) : null;
  // A value with its copy button; empty values show the list's dash.
  // `open`: a web page the ↗ beside Copy opens in the browser (a website, LinkedIn).
  const copy = (value: string | null | undefined, label: string, shown?: ReactNode, open?: string | null) =>
    value ? (
      <CopyValue value={value} label={label} open={open}>
        {shown ?? <span className="min-w-0">{value}</span>}
      </CopyValue>
    ) : null;
  // The sheet has room: long values wrap rather than truncate.
  const link = "min-w-0 rounded-tiny text-sage outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sage";
  return (
    <Sheet
      open={!!p}
      onOpenChange={onOpenChange}
      title={p?.full_name ?? "Name unknown"}
      description={
        <>
          {[p?.job_title, shownName ? `at ${shownName}` : null].filter(Boolean).join(" ") || "Role unknown"}
          {roleSinceText(p?.job_start_date) ? <span className="tnum block text-meta text-fg-2">{roleSinceText(p?.job_start_date)}</span> : null}
        </>
      }
      footer={
        p ? (
          <>
            {p.linkedin_url ? (
              <a href={p.linkedin_url} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                Open LinkedIn
              </a>
            ) : null}
            {inLeads ? (
              <Pill tone="good">In your leads</Pill>
            ) : canAdd ? (
              <Button type="button" pending={adding} onClick={onAdd}>
                Add to my leads
              </Button>
            ) : null}
            {addTo}
            {extraActions}
          </>
        ) : null
      }
    >
      {p ? (
        <div className="flex flex-col gap-6">
          <section className="flex flex-col gap-2">
            <h3 className="text-section-title">Person</h3>
            <DetailsList
              items={[
                { label: "Name", value: copy(p.full_name, "name") },
                { label: "Job title", value: copy(p.job_title, "job title") },
                { label: "Seniority", value: p.seniority ? copy(seniorityLabel(p.seniority), "seniority") : null },
                { label: "Department", value: p.department ? copy(departmentLabel(p.department), "department") : null },
                { label: "Started in role", value: p.job_start_date ? <span className="tnum">{formatJobStart(p.job_start_date, { full: true })} ({tenureText(p.job_start_date)})</span> : null },
                { label: "Location", value: copy(placeOf(p), "location") },
                {
                  label: "Email",
                  value: c!.email ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {copy(
                        c!.email,
                        "email",
                        <a href={`mailto:${c!.email}`} className={link}>
                          {c!.email}
                        </a>,
                      )}
                      <EmailClassTag value={p.email_class} /> <EmailStatusTag status={p.email_status} checkedAt={p.email_checked_at} />
                    </span>
                  ) : p.has_email ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {c!.emailMasked ?? "On file"} <EmailClassTag value={p.email_class} /> <EmailStatusTag status={p.email_status} checkedAt={p.email_checked_at} />
                    </span>
                  ) : (
                    "No email"
                  ),
                },
                {
                  label: "Phone",
                  value: c!.phone
                    ? copy(
                        c!.phone.text,
                        "phone",
                        <a href={`tel:${c!.phone.tel}`} className={link}>
                          {c!.phone.text}
                        </a>,
                      )
                    : c!.phoneOnFile
                      ? "On file"
                      : "No phone",
                },
                ...(p.other_emails?.length
                  ? [
                      {
                        label: "Other emails",
                        value: (
                          <span className="flex min-w-0 flex-col gap-1">
                            {p.other_emails.map((e) => (
                              <span key={e} data-other-email={e} className="flex min-w-0 items-center gap-1.5">
                                {copy(
                                  e,
                                  "email",
                                  <a href={`mailto:${e}`} className={link}>
                                    {e}
                                  </a>,
                                )}
                                <EmailStatusTag status={p.other_email_statuses?.[e] ?? null} />
                              </span>
                            ))}
                          </span>
                        ),
                      },
                    ]
                  : []),
                ...(p.other_phones?.length
                  ? [
                      {
                        label: "Other phones",
                        value: (
                          <span className="flex min-w-0 flex-col gap-1">
                            {p.other_phones.map((x) => (
                              <span key={x.phone}>
                                {copy(
                                  x.display?.trim() || x.phone,
                                  "phone",
                                  <a href={`tel:${x.phone.replace(/[^\d+]/g, "") || x.phone}`} className={link}>
                                    {x.display?.trim() || x.phone}
                                  </a>,
                                )}
                              </span>
                            ))}
                          </span>
                        ),
                      },
                    ]
                  : []),
                {
                  label: "LinkedIn",
                  value: c!.linkedin
                    ? copy(
                        c!.linkedin.url,
                        "LinkedIn URL",
                        <a href={c!.linkedin.url} target="_blank" rel="noreferrer" className={link}>
                          {c!.linkedin.text}
                        </a>,
                        c!.linkedin.url,
                      )
                    : p.linkedin_candidate
                      ? (
                          <span className="flex min-w-0 flex-col gap-1.5">
                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="text-fg-2">Possible LinkedIn:</span>
                              <a href={p.linkedin_candidate.url} target="_blank" rel="noreferrer" className={link}>
                                {p.linkedin_candidate.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "")}
                              </a>
                            </span>
                            {onLinkedIn ? (
                              <span className="flex gap-2">
                                <Button type="button" size="sm" pending={decidingLinkedIn === "accept"} disabled={!!decidingLinkedIn} onClick={() => onLinkedIn("accept")}>
                                  Accept
                                </Button>
                                <Button type="button" size="sm" variant="secondary" pending={decidingLinkedIn === "reject"} disabled={!!decidingLinkedIn} onClick={() => onLinkedIn("reject")}>
                                  Reject
                                </Button>
                              </span>
                            ) : null}
                          </span>
                        )
                      : "No LinkedIn",
                },
                { label: "Sources", value: `Seen in ${formatNumber(p.sources)} ${p.sources === 1 ? "source" : "sources"}` },
                { label: "Data age", value: dataAgeText(p.data_age) },
                { label: "Updated", value: p.updated_at ? date.format(new Date(p.updated_at)) : null },
              ]}
            />
            {p.email_class === "personal" ? <p className="text-meta text-amber">This is a personal email. Outreach to personal emails is limited in the UK, EU and Canada.</p> : null}
          </section>

          {co ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <CompanyMark company={co} size={28} />
                <h3 className="flex min-w-0 flex-1 items-baseline gap-1.5 text-section-title">
                  {domainOnly && co.domain ? (
                    <CopyValue value={co.domain} label="domain" open={co.domain}>
                      <span className="min-w-0 truncate font-normal text-fg-2">{co.domain}</span>
                    </CopyValue>
                  ) : (
                    <CopyValue value={co.name} label="company name">
                      <span className="min-w-0 truncate">{co.name ?? "Company"}</span>
                    </CopyValue>
                  )}
                  {!domainOnly && co.name_source === "domain_guess" ? (
                    <Tooltip content="Guessed from the domain: the website didn't name the company" className="inline-flex shrink-0">
                      <span tabIndex={0} className="text-meta font-normal text-fg-2">
                        guess
                      </span>
                    </Tooltip>
                  ) : null}
                </h3>
              </div>
              {domainOnly && co.domain ? (
                findingCompanyName ? (
                  <PendingProgress
                    pending
                    title="Finding the company name"
                    expectedMs={6_000}
                    stages={[`Checking ${co.domain}'s robots.txt`, `Reading ${co.domain}'s home page`, "Picking the name from the page", "Saving it for the whole team"]}
                  />
                ) : co.name_checked ? (
                  <p className="text-meta text-fg-2">{checkedText(co.domain, co.name_checked)}</p>
                ) : onFindCompanyName ? (
                  <Button type="button" variant="secondary" size="sm" className="w-fit" onClick={onFindCompanyName}>
                    Find company name
                  </Button>
                ) : (
                  <p className="text-meta text-fg-2">Company name not known yet.</p>
                )
              ) : null}
              <DetailsList
                items={[
                  {
                    label: "Website",
                    value: copy(
                      co.domain,
                      "website",
                      <a href={`https://${co.domain}`} target="_blank" rel="noreferrer" className={link}>
                        {co.domain}
                      </a>,
                      co.domain,
                    ),
                  },
                  { label: "Industry", value: co.industry ? copy(humanise(co.industry), "industry", <span className="min-w-0">{humanise(co.industry)}{co.industry_source === "site" ? <span className="text-fg-2"> · from its website</span> : null}</span>) : null },
                  {
                    label: "Employees",
                    value: copy(
                      formatCompanySize(co),
                      "employees",
                      co.employees === null || co.employees === undefined ? (
                        <span className="min-w-0 text-fg-2">{formatCompanySize(co)}</span>
                      ) : (
                        <span className="min-w-0">{formatEmployees(co.employees)}{co.employees_source === "site" ? <span className="text-fg-2"> · from its website</span> : null}</span>
                      ),
                    ),
                  },
                  { label: "Revenue", value: co.revenue !== null && co.revenue !== undefined ? copy(`${formatRevenue(co.revenue)} a year`, "revenue") : null },
                  { label: "Location", value: copy([co.city, co.country ? countryLabel(co.country) : null].filter(Boolean).join(", "), "company location") },
                ]}
              />
              {co.domain || co.name ? (
                <Button type="button" variant="secondary" size="sm" className="w-fit" onClick={() => onCompanySearch(co.domain ? { domain: co.domain } : { name: co.name ?? "" })}>
                  Find everyone at {shownName}
                </Button>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** What the last read of a company's website for its name came to, in a line. */
function checkedText(domain: string, c: { outcome: string; at: string | null }): string {
  const when = c.at ? ` (${date.format(new Date(c.at))})` : "";
  switch (c.outcome) {
    case "unreachable":
      return `${domain}'s website didn't answer${when}. climbOS tries again in a week.`;
    case "robots":
      return `${domain}'s website asks bots not to read it.`;
    case "blocked":
      return `${domain} can't be read.`;
    default:
      return `${domain}'s website doesn't give a company name${when}.`;
  }
}
