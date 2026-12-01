"use client";

// The side sheet for one person: their details and their company's, with
// "Add to my leads" and a shortcut to everyone else at the company.

import { Button, DetailsList, Pill, buttonClass } from "@/components/ui";
import {
  countryLabel,
  departmentLabel,
  formatEmployees,
  formatNumber,
  formatRevenue,
  humanise,
  placeOf,
  seniorityLabel,
  type DirectoryPerson,
} from "@/lib/directory-search";
import { Sheet } from "./parts";
import { CompanyMark, EmailClassTag, EmailStatusTag } from "./results-table";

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
}) {
  const p = person;
  const co = p?.company ?? null;
  return (
    <Sheet
      open={!!p}
      onOpenChange={onOpenChange}
      title={p?.full_name ?? "Name unknown"}
      description={[p?.job_title, co?.name ? `at ${co.name}` : null].filter(Boolean).join(" ") || "Role unknown"}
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
                { label: "Job title", value: p.job_title },
                { label: "Seniority", value: p.seniority ? seniorityLabel(p.seniority) : null },
                { label: "Department", value: p.department ? departmentLabel(p.department) : null },
                { label: "Location", value: placeOf(p) || null },
                {
                  label: "Email",
                  value: p.has_email ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {p.email_masked ?? "On file"} <EmailClassTag value={p.email_class} /> <EmailStatusTag status={p.email_status} />
                    </span>
                  ) : (
                    "No email"
                  ),
                },
                { label: "Phone", value: p.has_phone ? "Available when you add them" : "No phone" },
                {
                  label: "LinkedIn",
                  value: p.linkedin_url ? (
                    <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-sage hover:underline">
                      Profile
                    </a>
                  ) : (
                    "None"
                  ),
                },
                { label: "Sources", value: `Seen in ${formatNumber(p.sources)} ${p.sources === 1 ? "source" : "sources"}` },
                { label: "Updated", value: p.updated_at ? date.format(new Date(p.updated_at)) : null },
              ]}
            />
            {p.email_class === "personal" ? <p className="text-meta text-amber">This is a personal email. Outreach to personal emails is limited in the UK, EU and Canada.</p> : null}
            {!inLeads ? <p className="text-meta text-fg-2">The full email and phone appear when you add them to your leads.</p> : null}
          </section>

          {co ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <CompanyMark company={co} size={28} />
                <h3 className="min-w-0 flex-1 truncate text-section-title">{co.name ?? co.domain ?? "Company"}</h3>
              </div>
              <DetailsList
                items={[
                  {
                    label: "Website",
                    value: co.domain ? (
                      <a href={`https://${co.domain}`} target="_blank" rel="noreferrer" className="text-sage hover:underline">
                        {co.domain}
                      </a>
                    ) : null,
                  },
                  { label: "Industry", value: co.industry ? humanise(co.industry) : null },
                  { label: "Employees", value: formatEmployees(co.employees) },
                  { label: "Revenue", value: co.revenue !== null && co.revenue !== undefined ? `${formatRevenue(co.revenue)} a year` : null },
                  { label: "Location", value: [co.city, co.country ? countryLabel(co.country) : null].filter(Boolean).join(", ") || null },
                ]}
              />
              {co.domain || co.name ? (
                <Button type="button" variant="secondary" size="sm" className="w-fit" onClick={() => onCompanySearch(co.domain ? { domain: co.domain } : { name: co.name ?? "" })}>
                  Find everyone at {co.name ?? co.domain}
                </Button>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
