// The Company facts card on a company's page (the buying signals moved to ../../intent/evidence-panel.tsx).

import { abnUrl, annuaireUrl, brregUrl, companiesHouseUrl, gleifRecordUrl, secCompanyUrl, ytjUrl, type CompanyFacts } from "@climbos/leads";
import { CopyValue } from "@/components/ui/copy-value";
import { DetailsList, Section } from "@/components/ui";
import { formatDate } from "@/lib/format";


const SOURCE: Record<string, string> = {
  wikidata: "Wikidata",
  companies_house: "Companies House",
  sec_edgar: "SEC EDGAR",
  gleif: "GLEIF",
  brreg: "Brønnøysund (NLOD)",
  recherche_entreprises: "Annuaire des Entreprises (Licence Ouverte)",
  prh: "PRH (CC BY 4.0)",
  abr: "ABN Lookup (CC BY 3.0 AU)",
  pdl: "People Data Labs (provider-reported)",
  directory: "the climbOS Directory",
};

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
    ["Revenue", facts.revenue, facts.revenue?.value ?? null],
    ["LinkedIn", facts.linkedin, facts.linkedin?.value ?? null],
    ["Headquarters", facts.hq, facts.hq?.value ?? null],
    ["Registered office", facts.registered_office, facts.registered_office?.value ?? null],
    ["Prospecting", facts.register_opt_out, facts.register_opt_out?.value ?? null],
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
  if (ids.brreg) links.push([`Org.nr. ${ids.brreg}`, brregUrl(ids.brreg)]);
  if (ids.recherche_entreprises) links.push([`SIREN ${ids.recherche_entreprises}`, annuaireUrl(ids.recherche_entreprises)]);
  if (ids.prh) links.push([`Business ID ${ids.prh}`, ytjUrl(ids.prh)]);
  if (ids.abr) links.push([`ABN ${ids.abr}`, abnUrl(ids.abr)]);
  if (ids.wikidata && /^Q\d+$/.test(ids.wikidata)) links.push([`Wikidata ${ids.wikidata}`, `https://www.wikidata.org/wiki/${ids.wikidata}`]);
  const shown = rows.filter(([, , v]) => v);
  if (!shown.length && !links.length) return null;
  return (
    <Section title="Company facts" description="From open registers and the climbOS Directory, each with its source." card>
      <DetailsList
        items={[
          ...shown.map(([label, field, value]) => ({
            label,
            value: (
              <span className="flex flex-col">
                <span>{value}</span>
                {field && "source" in field ? <span className="text-meta text-fg-2">From {SOURCE[field.source] ?? field.source}</span> : null}
              </span>
            ),
          })),
          ...(links.length
            ? [
                {
                  label: "Registry records",
                  value: (
                    <span className="flex min-w-0 flex-col">
                      {links.map(([label, href]) => (
                        <CopyValue key={href} value={href} label="registry record" open={href}>
                          <a href={href} target="_blank" rel="noreferrer" className="truncate text-sage hover:underline">
                            {label}
                          </a>
                        </CopyValue>
                      ))}
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Section>
  );
}
