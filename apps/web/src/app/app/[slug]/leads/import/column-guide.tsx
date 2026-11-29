// The sample files and the column guide on the Import page.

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
      <p className="text-xs font-medium text-fg-2">{title}</p>
      <ul className="flex flex-col gap-1.5">
        {rows.map(([col, what, required]) => (
          <li key={col} className="text-xs">
            <span className="font-medium text-fg">{col}</span>
            {required ? <span className="text-amber"> · needed</span> : null}
            <span className="block text-fg-3">{what}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ColumnGuide() {
  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px]">Columns climbOS reads</h3>
          <p className="text-xs text-fg-3">Column names don&apos;t have to match exactly; you can match them after choosing the file. The first row must be the column names.</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <a href={csvHref(SAMPLE_COMPANIES)} download="climbos-companies-sample.csv" className="inline-flex h-7 items-center rounded-md border border-line-2 bg-surface px-2.5 text-[13px] font-medium hover:border-line-3 hover:bg-surface-2">
            Sample companies CSV
          </a>
          <a href={csvHref(SAMPLE_PEOPLE)} download="climbos-people-sample.csv" className="inline-flex h-7 items-center rounded-md border border-line-2 bg-surface px-2.5 text-[13px] font-medium hover:border-line-3 hover:bg-surface-2">
            Sample people CSV
          </a>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Columns title="Companies" rows={COMPANY_COLUMNS} />
        <Columns title="People" rows={PEOPLE_COLUMNS} />
      </div>
      <p className="text-xs text-fg-3">Selling to other businesses? A list of company websites is enough: one column called Website. Then tick the companies and press Enrich selected to find people and emails.</p>
    </section>
  );
}
