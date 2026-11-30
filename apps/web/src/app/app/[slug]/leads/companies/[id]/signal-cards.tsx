// The Signals and Company facts cards on a company's page.

import { companiesHouseUrl, gleifRecordUrl, PROVIDER_LABEL, secCompanyUrl, type AtsProvider, type CompanyFacts, type HiringSummary } from "@climbos/leads";
import { markSignalsSeen } from "@/app/leads-enrich-actions";
import { Card, Pill } from "@/components/ui";
import { formatDate } from "@/lib/format";

export type SignalRow = { id: string; kind: "hiring" | "website_change" | "registry"; title: string; detail: Record<string, unknown> | null; detected_at: string; seen_at: string | null };

const KIND: Record<SignalRow["kind"], { label: string; tone: "good" | "info" | "warn" }> = {
  hiring: { label: "Hiring", tone: "good" },
  website_change: { label: "Website", tone: "info" },
  registry: { label: "Registry", tone: "warn" },
};

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const safeHref = (v: unknown) => (typeof v === "string" && /^https:\/\//i.test(v) ? v : null);

export function SignalsCard({ slug, companyId, signals, hiring, canEdit }: { slug: string; companyId: string; signals: SignalRow[]; hiring: HiringSummary | null; canEdit: boolean }) {
  const unseen = signals.filter((s) => !s.seen_at).length;
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <p className="text-xs font-medium text-fg-2">
          Signals {unseen ? <span className="tnum text-sage">{unseen} new</span> : null}
        </p>
        {canEdit && unseen ? (
          <form action={markSignalsSeen}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={companyId} />
            <button type="submit" className="text-xs text-fg-3 hover:text-fg hover:underline">Mark all seen</button>
          </form>
        ) : null}
      </div>
      {hiring ? (
        <div className="flex flex-col gap-1 border-b border-line px-4 py-2.5 text-[13px]">
          <p className="flex flex-wrap items-center gap-2">
            <Pill tone={hiring.open_roles ? "good" : "neutral"}>{hiring.open_roles ? `Hiring: ${hiring.open_roles}${hiring.more ? "+" : ""} open` : "No open roles"}</Pill>
            {safeHref(hiring.board_url) ? (
              <a href={safeHref(hiring.board_url)!} target="_blank" rel="noreferrer" className="text-xs text-fg-3 hover:text-fg hover:underline">
                {PROVIDER_LABEL[hiring.provider as AtsProvider] ?? hiring.provider} job board
              </a>
            ) : null}
            <span className="text-xs text-fg-3">· checked {formatDate(hiring.checked_at)}</span>
          </p>
          {hiring.departments.length ? <p className="text-xs text-fg-2">{hiring.departments.map((d) => `${d.name} (${d.count})`).join(", ")}</p> : null}
          {hiring.titles.length ? <p className="truncate text-xs text-fg-3">{hiring.titles.slice(0, 4).join(" · ")}</p> : null}
          {hiring.locations.length ? <p className="truncate text-xs text-fg-3">{hiring.locations.slice(0, 3).map((l) => l.name).join(" · ")}</p> : null}
        </div>
      ) : null}
      {signals.length ? (
        <ul>
          {signals.map((s) => {
            const d = s.detail ?? {};
            const before = text(d.before);
            const after = text(d.after);
            const href = safeHref(d.url) ?? safeHref(d.board_url);
            return (
              <li key={s.id} className="flex flex-col gap-1 border-b border-line px-4 py-2.5 last:border-0">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  {!s.seen_at ? <span className="size-1.5 shrink-0 rounded-full bg-sage" aria-label="New" /> : null}
                  <Pill tone={KIND[s.kind]?.tone ?? "neutral"}>{KIND[s.kind]?.label ?? s.kind}</Pill>
                  <span className="min-w-0 flex-1">{href ? <a href={href} target="_blank" rel="noreferrer" className="hover:underline">{s.title}</a> : s.title}</span>
                  <span className="text-xs text-fg-3">{formatDate(s.detected_at)}</span>
                </div>
                {before || after ? (
                  <div className="grid gap-1 text-xs sm:grid-cols-2">
                    <p className="rounded-md bg-red-soft px-2 py-1 text-fg-2"><span className="text-red">Before </span>{before ?? "–"}</p>
                    <p className="rounded-md bg-lime-soft px-2 py-1 text-fg-2"><span className="text-sage">After </span>{after ?? "–"}</p>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 py-5 text-center text-[13px] text-fg-3">
          No signals yet. Enrichment reads their public job board, and once they&apos;re on a deal or in a list climbOS checks their website each week for pricing, careers and home page changes.
        </p>
      )}
    </Card>
  );
}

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
          <span className="text-[11px] text-fg-3">{label}{field && "source" in field ? ` · from ${SOURCE[field.source] ?? field.source}` : ""}</span>
          <span className="text-[13px]">{value}</span>
        </div>
      ))}
      {links.length ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11px] text-fg-3">Registry records</span>
          {links.map(([label, href]) => (
            <a key={href} href={href} target="_blank" rel="noreferrer" className="truncate text-[13px] text-sage hover:underline">{label}</a>
          ))}
        </div>
      ) : null}
      <p className="text-[11px] text-fg-3">From open registers: Wikidata (CC0), Companies House, SEC EDGAR and GLEIF (CC0).</p>
    </Card>
  );
}
