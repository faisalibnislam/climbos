// The sample files and the column guide on the Import page.

import { Disclosure, buttonClass } from "@/components/ui";

const COMPANY_COLUMNS: [string, string, boolean][] = [
  ["Company name or Website", "One of the two. Without a name, the website stands in for it.", true],
  ["Website", "Their website, e.g. smiledental.co.uk. Needed to find people and emails.", false],
  ["Email, Phone", "The company's general contact details.", false],
  ["Address, City, Postcode, Country", "Where they are.", false],
  ["Category", "What they do, e.g. dentist or software.", false],
  ["Notes", "Anything else you know about them.", false],
];

const PEOPLE_COLUMNS: [string, string, boolean][] = [
  ["Full name (or First name and Last name)", "The person's name.", true],
  ["Email", "Their work email. A name or an email is needed.", false],
  ["Job title, Phone, LinkedIn URL", "More about them.", false],
  ["Company name, Company website", "Links them to a company, which is added if it's new.", false],
  ["Consent, Where they gave consent", "Only if they agreed to hear from you, e.g. opted in.", false],
];

const SAMPLE_COMPANIES = `Company name,Website,Email,Phone,City,Country,Category
Smile Dental,smiledental.co.uk,hello@smiledental.co.uk,0113 496 0000,Leeds,UK,Dentist
Northwind Software,northwind.example,,,Manchester,UK,Software
`;

const SAMPLE_PEOPLE = `Full name,Email,Job title,Company name,Company website,Consent,Where they gave consent
Ana Lee,ana@smiledental.co.uk,Practice manager,Smile Dental,smiledental.co.uk,,
Sam Patel,sam@northwind.example,Head of marketing,Northwind Software,northwind.example,opted in,Newsletter form
`;

const csvHref = (csv: string) => `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;

function Columns({ title, rows }: { title: string; rows: [string, string, boolean][] }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-ui font-medium">{title}</h3>
      <ul className="flex flex-col gap-1.5">
        {rows.map(([col, what, required]) => (
          <li key={col} className="text-meta">
            <span className="font-medium text-fg">{col}</span>
            {required ? <span className="text-fg-2"> (needed)</span> : null}
            <span className="block text-fg-2">{what}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "What columns can I use?": the guide and the sample files, folded away until asked for. */
export function ColumnGuide() {
  return (
    <Disclosure
      className="rounded-card border border-line bg-surface"
      summaryClassName="px-4 py-3 text-ui font-medium"
      summary="What columns can I use?"
    >
      <div className="flex flex-col gap-4 border-t border-line p-4">
        <p className="text-meta text-fg-2">Names don&apos;t have to match exactly: you match them after choosing the file. The first row must be the column names.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Columns title="Companies" rows={COMPANY_COLUMNS} />
          <Columns title="People" rows={PEOPLE_COLUMNS} />
        </div>
        <p className="text-meta text-fg-2">Selling to businesses? One Website column is enough. Then tick them on Companies and choose Enrich.</p>
        <div className="flex flex-wrap gap-2">
          <a href={csvHref(SAMPLE_COMPANIES)} download="climbos-companies-sample.csv" className={buttonClass("secondary", "sm")}>
            Sample companies CSV
          </a>
          <a href={csvHref(SAMPLE_PEOPLE)} download="climbos-people-sample.csv" className={buttonClass("secondary", "sm")}>
            Sample people CSV
          </a>
        </div>
      </div>
    </Disclosure>
  );
}
