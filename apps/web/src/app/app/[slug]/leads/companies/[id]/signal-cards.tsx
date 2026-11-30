// The Company facts card on a company's page (the buying signals moved to ../../intent/evidence-panel.tsx).

import { companiesHouseUrl, gleifRecordUrl, secCompanyUrl, type CompanyFacts } from "@climbos/leads";
import { Card } from "@/components/ui";
import { formatDate } from "@/lib/format";


const SOURCE: Record<string, string> = { wikidata: "Wikidata", companies_house: "Companies House", sec_edgar: "SEC EDGAR", gleif: "GLEIF" };

/** "Tesco Personal Finance Group Limited, part of Tesco PLC", or just the one parent GLEIF names. */
function partOf(facts: CompanyFacts): string | null {
  const d = facts.direct_parent;
  const u = facts.ultimate_parent;
  if (d && u && d.lei !== u.lei) return `${d.value}, part of ${u.value}`;
  return (d ?? u)?.value ?? null;
}

export function FactsCard({ facts }: { facts: CompanyFacts }) {
  const rows: [string, CompanyFacts[keyof CompanyFacts] | undefined, string | null][] = [
    ["Employees", facts.employees, facts.employees ? `${facts.employees.value}${facts.employees.as_of ? ` (${facts.employees.count.toLocaleString("en")} in ${facts.employees.as_of.slice(0, 4)})` : ""}` : null],
    ["Founded", facts.founded, facts.founded ? (facts.founded.source === "companies_house" ? `Incorporated ${formatDate(facts.founded.value)}` : String(facts.founded.year)) : null],
    ["Legal name", facts.legal_name, facts.legal_name?.value ?? null],
    ["Legal form", facts.legal_form, facts.legal_form?.value ?? null],
    ["Part of", facts.direct_parent ?? facts.ultimate_parent, partOf(facts)],
    ["Industry", facts.industry, facts.industry?.value ?? null],
    ["Headquarters", facts.hq, facts.hq?.value ?? null],
    ["Registered office", facts.registered_office, facts.registered_office?.value ?? null],
    ["Status", facts.status, facts.status ? facts.status.value.replace(/-/g, " ") : null],
    [
      "Registered with",
      facts.registration_authority,
      facts.registration_authority ? `${facts.registration_authority.value}${facts.registration_authority.number ? `, number ${facts.registration_authority.number}` : ""}` : null,
    ],
  ];
  const ids = facts.registry_ids?.value ?? {};
  const links: [string, string][] = [];
  if (ids.companies_house) links.push([`Companies House ${ids.companies_house}`, companiesHouseUrl(ids.companies_house)]);
  if (ids.sec_edgar) links.push([`SEC CIK ${ids.sec_edgar}`, secCompanyUrl(ids.sec_edgar)]);
  if (ids.gleif) links.push([`LEI ${ids.gleif}`, gleifRecordUrl(ids.gleif)]);
  if (ids.wikidata && /^Q\d+$/.test(ids.wikidata)) links.push([`Wikidata ${ids.wikidata}`, `https://www.wikidata.org/wiki/${ids.wikidata}`]);
  const shown = rows.filter(([, , v]) => v);
  if (!shown.length && !links.length) return null;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <p className="text-xs font-medium text-fg-2">Company facts</p>
      {shown.map(([label, field, value]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <span className="text-[11px] text-fg-2">{label}{field && "source" in field ? ` · from ${SOURCE[field.source] ?? field.source}` : ""}</span>
          <span className="text-[13px]">{value}</span>
        </div>
      ))}
      {links.length ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11px] text-fg-2">Registry records</span>
          {links.map(([label, href]) => (
            <a key={href} href={href} target="_blank" rel="noreferrer" className="truncate text-[13px] text-sage hover:underline">{label}</a>
          ))}
        </div>
      ) : null}
      <p className="text-[11px] text-fg-2">From open registers: Wikidata (CC0), Companies House, SEC EDGAR and GLEIF (CC0).</p>
    </Card>
  );
}
